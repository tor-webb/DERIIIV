import React from 'react';

import { useStore } from '@deriv/stores';

import { getSession, loadAccount } from 'AppV2/Services/auth-service';
import { placeControlledSimulatedTrade } from 'AppV2/Services/simulated-trading-service';

import type { TBotApi } from '../BotBuilder/Engine/types';
import type { TExecutorOptions } from '../Voltrex/voltrex-executor';

import { LiveBulkTrader, TLiveOrder, TLiveSnapshot, TPlaceResult } from './live-bulk-trader';

const EMPTY: TLiveSnapshot = {
    transactions: [],
    journal: [],
    placing: 0,
    open: 0,
    halted: false,
};

let nextSimulatedContractId = 1;

/**
 * Bulk Trader adapter for the Supabase-controlled simulation.
 * The browser never sends a Deriv buy request: Deriv is used only by the
 * server-side function to observe live public ticks and Supabase settles
 * the Options Wallet ledger.
 */
const createControlledExecutor = (
    options: TExecutorOptions,
    disclosureAccepted: boolean,
    onBalance: (balance: number) => void
) => {
    let started = false;
    let cancelled = false;
    let finished = false;

    return {
        start: () => {
            if (started || cancelled) return;
            started = true;
            const request = options.request;
            const marketSymbol = String(request.underlying_symbol ?? '');
            const contractType = String(request.contract_type ?? '');
            const stake = Number(request.amount);
            const duration = Number(request.duration);
            const barrier = request.barrier === undefined ? undefined : Number(request.barrier);

            void placeControlledSimulatedTrade(
                {
                    market_symbol: marketSymbol,
                    contract_type: contractType as
                        | 'DIGITEVEN'
                        | 'DIGITODD'
                        | 'DIGITOVER'
                        | 'DIGITUNDER'
                        | 'DIGITMATCH'
                        | 'DIGITDIFF',
                    stake,
                    duration_ticks: duration,
                    barrier,
                },
                disclosureAccepted
            )
                .then(result => {
                    if (finished) return;
                    finished = true;
                    onBalance(result.options_wallet_balance);
                    const contractId = nextSimulatedContractId++;
                    options.onBought({
                        contract_id: contractId,
                        buy_price: result.stake,
                        payout: result.payout,
                        is_simulated: true,
                    });
                    options.onProgress?.({
                        profit: result.profit,
                        bid_price: result.payout,
                        entry_spot: String(result.entry_price),
                    });
                    options.onEnd({
                        kind: 'closed',
                        profit: result.profit,
                        entry_spot: String(result.entry_price),
                        exit_spot: String(result.exit_price),
                        contract_id: contractId,
                    });
                    options.onLog(
                        result.result === 'won' ? 'success' : 'warn',
                        `Controlled simulation settled ${result.result.toUpperCase()} · configured probability ${result.configured_win_ratio}%.`
                    );
                })
                .catch(error => {
                    if (finished) return;
                    finished = true;
                    options.onEnd({
                        kind: 'failed',
                        reason: error instanceof Error ? error.message : 'Unable to complete the simulated trade.',
                    });
                });
        },
        cancel: () => {
            if (started || finished) return false;
            cancelled = true;
            return true;
        },
    };
};

/** Gives the page a Supabase-backed simulated trader for the signed-in Capital FX account. */
export const useLiveTrader = (disclosureAccepted: boolean) => {
    const { client } = useStore();
    const loginid = getSession()?.user.id ?? '';
    const currency = client.currency || 'USD';
    const is_virtual = !!loginid;

    const [optionsBalance, setOptionsBalance] = React.useState(0);
    const [winRatio, setWinRatio] = React.useState(80);
    const [tradingEnabled, setTradingEnabled] = React.useState(false);
    const balance = React.useRef(optionsBalance);
    balance.current = optionsBalance;
    const disclosureAcceptedRef = React.useRef(disclosureAccepted);
    disclosureAcceptedRef.current = disclosureAccepted;

    React.useEffect(() => {
        let alive = true;
        const refreshBalance = async () => {
            const activeSession = getSession();
            if (!activeSession || activeSession.user.id !== loginid) {
                if (alive) {
                    setOptionsBalance(0);
                    setTradingEnabled(false);
                }
                return;
            }
            try {
                const account = await loadAccount(activeSession);
                const optionsWallet = account.wallets.find(wallet => wallet.wallet_type === 'options');
                if (alive) {
                    setOptionsBalance(Number(optionsWallet?.balance ?? 0));
                    setWinRatio(Number(account.winRatio ?? 80));
                    setTradingEnabled(account.tradingEnabled === true);
                }
            } catch {
                if (alive) {
                    setOptionsBalance(0);
                    setTradingEnabled(false);
                }
            }
        };
        void refreshBalance();
        return () => {
            alive = false;
        };
    }, [loginid]);

    const trader = React.useRef<LiveBulkTrader | null>(null);
    const [snapshot, setSnapshot] = React.useState<TLiveSnapshot>(EMPTY);

    const ensure = React.useCallback(() => {
        if (!trader.current) {
            trader.current = new LiveBulkTrader({
                api: {} as TBotApi,
                currency,
                is_virtual,
                getBalance: () => balance.current,
                onChange: setSnapshot,
                createExecutor: opts =>
                    createControlledExecutor(opts, disclosureAcceptedRef.current, setOptionsBalance),
            });
        }
        return trader.current;
    }, [currency, is_virtual]);

    React.useEffect(
        () => () => {
            trader.current?.dispose();
            trader.current = null;
            setSnapshot(EMPTY);
        },
        [loginid, is_virtual, currency]
    );

    const place = React.useCallback((order: TLiveOrder): TPlaceResult => ensure().place(order), [ensure]);
    const stop = React.useCallback(() => trader.current?.stop(), []);
    const resume = React.useCallback(() => trader.current?.resume(), []);
    const reset = React.useCallback(() => trader.current?.reset(), []);

    return { snapshot, place, stop, resume, reset, winRatio, tradingEnabled };
};
