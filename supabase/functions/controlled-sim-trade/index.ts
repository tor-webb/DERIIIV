// Controlled-probability simulated trading endpoint.
// Deriv provides the displayed entry/exit ticks. The win/loss result is drawn
// server-side from the user's configured win_ratio and is NOT derived from ticks.
// Users must explicitly accept the controlled-simulation disclosure per trade.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DERIV_APP_ID = Deno.env.get("DERIV_APP_ID");

const DISCLOSURE_VERSION = "controlled-sim-v1";
const ALLOWED_CONTRACTS = new Set([
  "DIGITEVEN", "DIGITODD", "DIGITOVER", "DIGITUNDER", "DIGITMATCH", "DIGITDIFF",
]);
const MAX_STAKE = 100000;
const MAX_DURATION_TICKS = 100;

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("APP_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function randomPercent(): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return (bytes[0] / 0x100000000) * 100;
}

function payoutFor(contract: string, stake: number, barrier: number | null): number {
  let multiplier = 1.95;
  if (contract === "DIGITMATCH") multiplier = 9;
  else if (contract === "DIGITDIFF") multiplier = 1.1;
  else if (contract === "DIGITOVER" && barrier !== null) {
    multiplier = 9.5 / Math.max(1, 9 - barrier);
  } else if (contract === "DIGITUNDER" && barrier !== null) {
    multiplier = 9.5 / Math.max(1, barrier);
  }
  return Number((stake * multiplier).toFixed(2));
}

async function supabaseRequest(path: string, token: string, init: RequestInit = {}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: token,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) {
    throw new Error(data?.message ?? data?.hint ?? data?.details ?? `Supabase request failed (${response.status})`);
  }
  return data;
}

async function readLiveTicks(symbol: string, durationTicks: number): Promise<{
  entry: number; exit: number; ticksSeen: number;
}> {
  if (!DERIV_APP_ID) throw new Error("DERIV_APP_ID secret is not configured.");

  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(DERIV_APP_ID)}`);
    let firstPrice: number | null = null;
    let lastPrice: number | null = null;
    let updates = 0;
    let finished = false;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      try { socket.close(); } catch { /* no-op */ }
      if (error) reject(error);
      else if (firstPrice === null || lastPrice === null) reject(new Error("No valid Deriv tick received."));
      else resolve({ entry: firstPrice, exit: lastPrice, ticksSeen: updates + 1 });
    };

    const timeout = setTimeout(() => finish(new Error("Timed out waiting for live market ticks.")), 90000);

    socket.onopen = () => {
      socket.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
    };
    socket.onerror = () => finish(new Error("Could not connect to the Deriv public tick stream."));
    socket.onclose = () => {
      if (!finished) finish(new Error("Deriv tick stream closed before the trade completed."));
    };
    socket.onmessage = event => {
      let message: any;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.error) {
        finish(new Error(message.error.message ?? "Deriv rejected the market subscription."));
        return;
      }
      const quote = Number(message.tick?.quote);
      if (!Number.isFinite(quote) || quote <= 0) return;

      if (firstPrice === null) {
        firstPrice = quote;
        lastPrice = quote;
        if (durationTicks === 0) finish();
        return;
      }

      lastPrice = quote;
      updates += 1;
      if (updates >= durationTicks) finish();
    };
  });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      return reply(500, { error: "Supabase function secrets are incomplete." });
    }

    const authHeader = request.headers.get("Authorization") ?? "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return reply(401, { error: "Sign in is required." });
    const userToken = match[1];

    const user = await supabaseRequest("/auth/v1/user", SUPABASE_ANON_KEY, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    if (!user?.id) return reply(401, { error: "Your session is invalid. Please sign in again." });

    const body = await request.json();
    const {
      market_symbol, contract_type, stake, duration_ticks, barrier,
      external_reference, disclosure_accepted, disclosure_version,
    } = body ?? {};

    if (disclosure_accepted !== true || disclosure_version !== DISCLOSURE_VERSION) {
      return reply(400, {
        error: "You must accept the current controlled-simulation disclosure before placing a trade.",
        disclosure_version: DISCLOSURE_VERSION,
      });
    }
    if (typeof market_symbol !== "string" || !/^[A-Za-z0-9_]{2,32}$/.test(market_symbol)) {
      return reply(400, { error: "Invalid market symbol." });
    }
    if (typeof contract_type !== "string" || !ALLOWED_CONTRACTS.has(contract_type)) {
      return reply(400, { error: "Unsupported simulated contract type." });
    }

    const stakeValue = Number(stake);
    const duration = Number(duration_ticks);
    const barrierValue = barrier === null || barrier === undefined || barrier === "" ? null : Number(barrier);
    if (!Number.isFinite(stakeValue) || stakeValue <= 0 || stakeValue > MAX_STAKE) {
      return reply(400, { error: `Stake must be greater than zero and no more than ${MAX_STAKE}.` });
    }
    if (!Number.isInteger(duration) || duration < 1 || duration > MAX_DURATION_TICKS) {
      return reply(400, { error: `Duration must be between 1 and ${MAX_DURATION_TICKS} ticks.` });
    }
    if (["DIGITOVER", "DIGITUNDER", "DIGITMATCH", "DIGITDIFF"].includes(contract_type) &&
        (!Number.isInteger(barrierValue) || barrierValue! < 0 || barrierValue! > 9)) {
      return reply(400, { error: "This contract requires a whole-number digit barrier from 0 to 9." });
    }
    if (typeof external_reference !== "string" ||
        !/^[A-Za-z0-9_-]{12,80}$/.test(external_reference)) {
      return reply(400, { error: "A valid unique trade reference is required." });
    }

    const settingsRows = await supabaseRequest(
      `/rest/v1/user_sim_settings?user_id=eq.${encodeURIComponent(user.id)}&select=win_ratio,trading_enabled&limit=1`,
      SUPABASE_SERVICE_ROLE_KEY,
    );
    const settings = Array.isArray(settingsRows) ? settingsRows[0] : null;
    if (!settings || settings.trading_enabled !== true) {
      return reply(403, { error: "Simulated trading is disabled for this account." });
    }
    const winRatio = Number(settings.win_ratio);
    if (!Number.isFinite(winRatio) || winRatio < 0 || winRatio > 100) {
      return reply(500, { error: "The account's simulation settings are invalid." });
    }

    // The outcome is determined by the configured probability, independently
    // of the live tick direction/digit. The ratio is snapshotted for this trade.
    const isWin = randomPercent() < winRatio;
    const potentialPayout = payoutFor(contract_type, Number(stakeValue.toFixed(2)), barrierValue);
    const tradeTicks = await readLiveTicks(market_symbol, 0);

    const opened = await supabaseRequest("/rest/v1/rpc/open_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
      method: "POST",
      body: JSON.stringify({
        p_user_id: user.id,
        p_external_reference: external_reference,
        p_market_symbol: market_symbol,
        p_contract_type: contract_type,
        p_stake: Number(stakeValue.toFixed(2)),
        p_entry_price: tradeTicks.entry,
        p_duration_ticks: duration,
        p_barrier: barrierValue,
        p_metadata: {
          simulation_mode: "controlled_probability",
          disclosure_version: DISCLOSURE_VERSION,
          configured_win_ratio: winRatio,
          outcome_probability_snapshot: winRatio,
          outcome_source: "server_secure_random",
          payout_multiplier: Number((potentialPayout / Number(stakeValue.toFixed(2))).toFixed(4)),
        },
      }),
    });

    const tradeId = opened;
    if (typeof tradeId !== "string") throw new Error("Could not create the simulated trade.");

    let marketTicks: { entry: number; exit: number; ticksSeen: number };
    try {
      marketTicks = await readLiveTicks(market_symbol, duration);
    } catch (tickError) {
      await supabaseRequest("/rest/v1/rpc/settle_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
        method: "POST",
        body: JSON.stringify({
          p_trade_id: tradeId,
          p_exit_price: null,
          p_result: "cancelled",
          p_payout: 0,
          p_metadata: { cancellation_reason: "market_tick_stream_unavailable" },
        }),
      });
      throw tickError;
    }

    const result = isWin ? "won" : "lost";
    const payout = isWin ? potentialPayout : 0;
    const balance = await supabaseRequest("/rest/v1/rpc/settle_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
      method: "POST",
      body: JSON.stringify({
        p_trade_id: tradeId,
        p_exit_price: marketTicks.exit,
        p_result: result,
        p_payout: payout,
        p_metadata: {
          simulation_mode: "controlled_probability",
          configured_win_ratio: winRatio,
          actual_outcome: result,
          outcome_source: "server_secure_random",
          live_ticks_observed: marketTicks.ticksSeen,
          disclosure_version: DISCLOSURE_VERSION,
        },
      }),
    });

    return reply(200, {
      trade_id: tradeId,
      result,
      stake: Number(stakeValue.toFixed(2)),
      payout,
      profit: Number((payout - stakeValue).toFixed(2)),
      entry_price: marketTicks.entry,
      exit_price: marketTicks.exit,
      duration_ticks: duration,
      configured_win_ratio: winRatio,
      options_wallet_balance: Number(balance),
      simulation_mode: "controlled_probability",
      disclosure_version: DISCLOSURE_VERSION,
      notice: "This outcome was determined by the configured simulation probability, not solely by market movement.",
    });
  } catch (error) {
    console.error("controlled-sim-trade:", error);
    return reply(400, { error: error instanceof Error ? error.message : "Unable to process simulated trade." });
  }
});
