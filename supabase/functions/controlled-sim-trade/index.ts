// Controlled-probability simulated trading endpoint.
// Deriv supplies real entry/exit quotes. A secure server-side random draw,
// using the user's configured win_ratio, determines win/loss independently.
// The client must explicitly accept the controlled-simulation disclosure.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Keep the existing Deriv App ID from main/brand.config.json as the default.
// A deployment secret may override it without changing the frontend configuration.
const DERIV_APP_ID = Deno.env.get("DERIV_APP_ID") ?? "16929";

const DISCLOSURE_VERSION = "controlled-sim-v1";
const ALLOWED_CONTRACTS = new Set([
  "CALL", "PUT", "DIGITEVEN", "DIGITODD", "DIGITOVER", "DIGITUNDER", "DIGITMATCH", "DIGITDIFF",
]);
const MAX_STAKE = 100000;
const MAX_DURATION_TICKS = 100;

// Restrict browser callers to the deployed frontend origins. Set APP_ORIGINS
// as a comma-separated list when deploying a custom domain or preview environment.
const allowedOrigins = (Deno.env.get("APP_ORIGINS") ??
  "https://capitalfx.trade,https://www.capitalfx.trade,https://tor-webb.github.io,https://staging.dtrader-template.pages.dev")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);

function corsHeadersFor(request: Request) {
  const requestOrigin = request.headers.get("Origin") ?? "";
  const allowedOrigin = allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

function reply(request: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeadersFor(request) });
}

function randomPercent(): number {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0] / 0x100000000 * 100;
}

function payoutFor(contract: string, stake: number, barrier: number | null): number {
  let multiplier = 1.95;
  if (contract === "DIGITMATCH") multiplier = 9;
  else if (contract === "DIGITDIFF") multiplier = 1.1;
  else if (contract === "DIGITOVER" && barrier !== null) {
    const winningDigits = 9 - barrier;
    if (winningDigits <= 0) throw new Error("DIGITOVER barrier 9 has no possible winning digit.");
    multiplier = Number((9.5 / winningDigits).toFixed(2));
  } else if (contract === "DIGITUNDER" && barrier !== null) {
    const winningDigits = barrier;
    if (winningDigits <= 0) throw new Error("DIGITUNDER barrier 0 has no possible winning digit.");
    multiplier = Number((9.5 / winningDigits).toFixed(2));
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

// One continuous subscription: reserve the stake after the first live quote,
// then count subsequent quote updates as the contract duration.
async function readLiveTicks(
  symbol: string,
  durationTicks: number,
  onEntry: (entry: number) => Promise<void>,
): Promise<{ entry: number; exit: number; ticksSeen: number }> {
  if (!DERIV_APP_ID) throw new Error("DERIV_APP_ID secret is not configured.");

  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(DERIV_APP_ID)}`);
    let entry: number | null = null;
    let exit: number | null = null;
    let updates = 0;
    let opening = false;
    let finished = false;
    let deferredStreamError: Error | null = null;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      try { socket.close(); } catch { /* no-op */ }
      if (error) reject(error);
      else if (entry === null || exit === null) reject(new Error("No valid Deriv tick received."));
      else resolve({ entry, exit, ticksSeen: updates + 1 });
    };

    const failOrDefer = (error: Error) => {
      // Do not return from the handler while the stake-reservation RPC is in flight.
      // If it succeeds after a stream failure, the caller must know the trade ID so it can refund it.
      if (opening) deferredStreamError = error;
      else finish(error);
    };
    const timeout = setTimeout(() => failOrDefer(new Error("Timed out waiting for live market ticks.")), 90000);
    socket.onopen = () => socket.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
    socket.onerror = () => failOrDefer(new Error("Could not connect to the Deriv public tick stream."));
    socket.onclose = () => {
      if (!finished) failOrDefer(new Error("Deriv tick stream closed before the trade completed."));
    };
    socket.onmessage = event => {
      let message: any;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.error) {
        // The reservation RPC may still be in flight. Defer failure until it
        // returns so a successful debit can be refunded by the outer handler.
        failOrDefer(new Error(message.error.message ?? "Deriv rejected the market subscription."));
        return;
      }
      const quote = Number(message.tick?.quote);
      if (!Number.isFinite(quote) || quote <= 0) return;

      if (entry === null) {
        entry = quote;
        exit = quote;
        opening = true;
        void onEntry(quote).then(
          () => {
            opening = false;
            if (deferredStreamError) finish(deferredStreamError);
          },
          error => {
            opening = false;
            finish(error instanceof Error ? error : new Error("Could not reserve the trade stake."));
          },
        );
        return;
      }
      if (opening) return;
      exit = quote;
      updates += 1;
      if (updates >= durationTicks) finish();
    };
  });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") {
    const origin = request.headers.get("Origin") ?? "";
    if (origin && !allowedOrigins.includes(origin)) {
      return new Response("Origin not allowed.", { status: 403, headers: corsHeadersFor(request) });
    }
    return new Response("ok", { headers: corsHeadersFor(request) });
  }
  if (request.method !== "POST") return reply(request, 405, { error: "Method not allowed." });

  let openedTradeId: string | null = null;
  let duplicateTrade: any = null;
  let authenticatedUserId: string | null = null;
  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      return reply(request, 500, { error: "Supabase function secrets are incomplete." });
    }

    const authMatch = (request.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i);
    if (!authMatch) return reply(request, 401, { error: "Sign in is required." });
    const user = await supabaseRequest("/auth/v1/user", SUPABASE_ANON_KEY, {
      headers: { Authorization: `Bearer ${authMatch[1]}` },
    });
    if (!user?.id) return reply(request, 401, { error: "Your session is invalid. Please sign in again." });
    authenticatedUserId = String(user.id);

    const body = await request.json();
    const {
      market_symbol, contract_type, stake, duration_ticks, barrier,
      external_reference, disclosure_accepted, disclosure_version,
    } = body ?? {};

    if (disclosure_accepted !== true || disclosure_version !== DISCLOSURE_VERSION) {
      return reply(request, 400, {
        error: "Accept the current controlled-simulation disclosure before placing a trade.",
        disclosure_version: DISCLOSURE_VERSION,
      });
    }
    if (typeof market_symbol !== "string" || !/^[A-Za-z0-9_]{2,32}$/.test(market_symbol)) {
      return reply(request, 400, { error: "Invalid market symbol." });
    }
    if (typeof contract_type !== "string" || !ALLOWED_CONTRACTS.has(contract_type)) {
      return reply(request, 400, { error: "Unsupported simulated contract type." });
    }

    const stakeValue = Number(stake);
    const duration = Number(duration_ticks);
    const barrierValue = barrier === null || barrier === undefined || barrier === "" ? null : Number(barrier);
    if (!Number.isFinite(stakeValue) || stakeValue <= 0 || stakeValue > MAX_STAKE) {
      return reply(request, 400, { error: `Stake must be greater than zero and no more than ${MAX_STAKE}.` });
    }
    if (!Number.isInteger(duration) || duration < 1 || duration > MAX_DURATION_TICKS) {
      return reply(request, 400, { error: `Duration must be between 1 and ${MAX_DURATION_TICKS} ticks.` });
    }
    if (["DIGITOVER", "DIGITUNDER", "DIGITMATCH", "DIGITDIFF"].includes(contract_type) &&
        (!Number.isInteger(barrierValue) || barrierValue! < 0 || barrierValue! > 9)) {
      return reply(request, 400, { error: "This contract requires a whole-number digit barrier from 0 to 9." });
    }
    if (["CALL", "PUT"].includes(contract_type) && barrierValue !== null) {
      return reply(request, 400, { error: "Rise/Fall contracts do not use a digit barrier." });
    }
    if (["DIGITEVEN", "DIGITODD"].includes(contract_type) && barrierValue !== null) {
      return reply(request, 400, { error: "Even/Odd contracts do not use a digit barrier." });
    }
    if (typeof external_reference !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(external_reference)) {
      return reply(request, 400, { error: "A valid unique trade reference is required." });
    }

    const settingsRows = await supabaseRequest(
      `/rest/v1/user_sim_settings?user_id=eq.${encodeURIComponent(user.id)}&select=win_ratio,trading_enabled&limit=1`,
      SUPABASE_SERVICE_ROLE_KEY,
    );
    const settings = Array.isArray(settingsRows) ? settingsRows[0] : null;
    if (!settings || settings.trading_enabled !== true) {
      return reply(request, 403, { error: "Simulated trading is disabled for this account." });
    }
    const winRatio = Number(settings.win_ratio);
    if (!Number.isFinite(winRatio) || winRatio < 0 || winRatio > 100) {
      return reply(request, 500, { error: "The account's simulation settings are invalid." });
    }

    const stakeRounded = Number(stakeValue.toFixed(2));
    const potentialPayout = payoutFor(contract_type, stakeRounded, barrierValue);
    const tradeTicks = await readLiveTicks(market_symbol, duration, async entryPrice => {
      const opened = await supabaseRequest("/rest/v1/rpc/open_controlled_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
        method: "POST",
        body: JSON.stringify({
          p_user_id: user.id,
          p_external_reference: external_reference,
          p_market_symbol: market_symbol,
          p_contract_type: contract_type,
          p_stake: stakeRounded,
          p_entry_price: entryPrice,
          p_duration_ticks: duration,
          p_barrier: barrierValue,
          p_metadata: {
            simulation_mode: "controlled_probability",
            disclosure_version: DISCLOSURE_VERSION,
            configured_win_ratio: winRatio,
            outcome_probability_snapshot: winRatio,
            outcome_source: "server_secure_random",
            payout_multiplier: Number((potentialPayout / stakeRounded).toFixed(4)),
          },
        }),
      });
      if (!opened || typeof opened.trade_id !== "string" || typeof opened.created !== "boolean") {
        throw new Error("Could not create or identify the simulated trade.");
      }
      if (!opened.created) {
        duplicateTrade = opened;
        throw new Error("This trade reference has already been used.");
      }
      openedTradeId = opened.trade_id;
    });

    const isWin = randomPercent() < winRatio;
    const result = isWin ? "won" : "lost";
    const payout = isWin ? potentialPayout : 0;
    const balance = await supabaseRequest("/rest/v1/rpc/settle_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
      method: "POST",
      body: JSON.stringify({
        p_trade_id: openedTradeId,
        p_exit_price: tradeTicks.exit,
        p_result: result,
        p_payout: payout,
        p_metadata: {
          simulation_mode: "controlled_probability",
          configured_win_ratio: winRatio,
          actual_outcome: result,
          outcome_source: "server_secure_random",
          live_ticks_observed: tradeTicks.ticksSeen,
          disclosure_version: DISCLOSURE_VERSION,
        },
      }),
    });

    return reply(request, 200, {
      trade_id: openedTradeId,
      result,
      stake: stakeRounded,
      payout,
      profit: Number((payout - stakeRounded).toFixed(2)),
      entry_price: tradeTicks.entry,
      exit_price: tradeTicks.exit,
      duration_ticks: duration,
      configured_win_ratio: winRatio,
      options_wallet_balance: Number(balance),
      simulation_mode: "controlled_probability",
      disclosure_version: DISCLOSURE_VERSION,
      notice: "This outcome was determined by the configured simulation probability, not solely by market movement.",
    });
  } catch (error) {
    // A repeated reference must never be treated as a new trade. Return the
    // original settled result, or tell the caller the original is still pending.
    if (duplicateTrade) {
      const originalResult = String(duplicateTrade.result ?? "");
      if (originalResult === "pending" || originalResult === "open") {
        return reply(request, 409, {
          error: "A trade with this reference is already in progress.",
          trade_id: duplicateTrade.trade_id,
          result: originalResult,
          idempotent_replay: true,
        });
      }
      if (["won", "lost", "cancelled"].includes(originalResult)) {
        const walletRows = await supabaseRequest(
          `/rest/v1/user_wallets?user_id=eq.${encodeURIComponent(authenticatedUserId ?? "")}&wallet_type=eq.options&select=balance&limit=1`,
          SUPABASE_SERVICE_ROLE_KEY,
        );
        const currentBalance = Array.isArray(walletRows) && walletRows.length
          ? Number(walletRows[0].balance)
          : null;
        const originalPayout = Number(duplicateTrade.payout ?? 0);
        const originalStake = Number(duplicateTrade.stake ?? 0);
        return reply(request, 200, {
          trade_id: duplicateTrade.trade_id,
          result: originalResult,
          stake: originalStake,
          payout: originalPayout,
          profit: originalResult === "cancelled" ? 0 : Number((originalPayout - originalStake).toFixed(2)),
          entry_price: duplicateTrade.entry_price === null ? null : Number(duplicateTrade.entry_price),
          exit_price: duplicateTrade.exit_price === null ? null : Number(duplicateTrade.exit_price),
          duration_ticks: Number(duplicateTrade.duration_ticks),
          configured_win_ratio: duplicateTrade.metadata?.configured_win_ratio ?? null,
          options_wallet_balance: currentBalance,
          simulation_mode: "controlled_probability",
          disclosure_version: duplicateTrade.metadata?.disclosure_version ?? DISCLOSURE_VERSION,
          idempotent_replay: true,
          notice: "This is the original trade result. No new trade or wallet debit was created.",
        });
      }
    }
    if (openedTradeId) {
      try {
        await supabaseRequest("/rest/v1/rpc/settle_simulated_trade", SUPABASE_SERVICE_ROLE_KEY, {
          method: "POST",
          body: JSON.stringify({
            p_trade_id: openedTradeId,
            p_exit_price: null,
            p_result: "cancelled",
            p_payout: 0,
            p_metadata: { cancellation_reason: "trade_execution_failed" },
          }),
        });
      } catch (refundError) {
        console.error("Could not refund failed simulated trade:", refundError);
      }
    }
    console.error("controlled-sim-trade:", error);
    return reply(request, 400, { error: error instanceof Error ? error.message : "Unable to process simulated trade." });
  }
});
