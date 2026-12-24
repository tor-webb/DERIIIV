import { getSession } from './auth-service';

export const CONTROLLED_SIMULATION_DISCLOSURE_VERSION = 'controlled-sim-v1';

export type TControlledTradeRequest = {
    market_symbol: string;
    contract_type: 'CALL' | 'PUT' | 'DIGITEVEN' | 'DIGITODD' | 'DIGITOVER' | 'DIGITUNDER' | 'DIGITMATCH' | 'DIGITDIFF';
    stake: number;
    duration_ticks: number;
    barrier?: number | null;
};

export type TControlledTradeResult = {
    trade_id: string;
    result: 'won' | 'lost' | 'cancelled';
    stake: number;
    payout: number;
    profit: number;
    entry_price: number;
    exit_price: number | null;
    duration_ticks: number;
    configured_win_ratio: number;
    options_wallet_balance: number;
    simulation_mode: 'controlled_probability';
    disclosure_version: string;
    notice: string;
};

export const placeControlledSimulatedTrade = async (
    trade: TControlledTradeRequest,
    disclosureAccepted: boolean
): Promise<TControlledTradeResult> => {
    if (!disclosureAccepted) {
        throw new Error('Please acknowledge the controlled-simulation disclosure before trading.');
    }
    const session = getSession();
    if (!session?.access_token) throw new Error('Sign in to your Capital FX account before trading.');

    const response = await fetch('https://lnvrjrvnurwcxgnjfcbt.supabase.co/functions/v1/controlled-sim-trade', {
        method: 'POST',
        headers: {
            apikey: 'sb_publishable_ZYbYXNJA8bkrGjHBmrK7ag_j5vDR-ND',
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            ...trade,
            external_reference: `cfx_${crypto.randomUUID().replace(/-/g, '')}`,
            disclosure_accepted: true,
            disclosure_version: CONTROLLED_SIMULATION_DISCLOSURE_VERSION,
        }),
    });
    const raw = await response.text();
    let data: any = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    if (!response.ok) throw new Error(data?.error || data?.message || 'The simulated trade could not be completed.');
    return data as TControlledTradeResult;
};

/** Display-only payout estimate. The Edge Function repeats this calculation authoritatively. */
export const getControlledSimulatedPayout = (
    contractType: TControlledTradeRequest['contract_type'],
    stake: number,
    barrier?: number | null
): number => {
    let multiplier = 1.95;
    if (contractType === 'DIGITMATCH') multiplier = 9;
    else if (contractType === 'DIGITDIFF') multiplier = 1.1;
    else if (contractType === 'DIGITOVER' && barrier !== undefined && barrier !== null) {
        const winningDigits = 9 - barrier;
        if (!Number.isInteger(barrier) || barrier < 0 || barrier > 8 || winningDigits <= 0) {
            throw new Error('DIGITOVER requires a digit barrier from 0 to 8.');
        }
        multiplier = Number((9.5 / winningDigits).toFixed(2));
    } else if (contractType === 'DIGITUNDER' && barrier !== undefined && barrier !== null) {
        const winningDigits = barrier;
        if (!Number.isInteger(barrier) || barrier < 1 || barrier > 9 || winningDigits <= 0) {
            throw new Error('DIGITUNDER requires a digit barrier from 1 to 9.');
        }
        multiplier = Number((9.5 / winningDigits).toFixed(2));
    }
    return Number((stake * multiplier).toFixed(2));
};
