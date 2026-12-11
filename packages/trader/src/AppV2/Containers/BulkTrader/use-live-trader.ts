import React from 'react';

import { WS } from '@deriv/shared';
import { useStore } from '@deriv/stores';

import type { TBotApi } from '../BotBuilder/Engine/types';
import { createWsBotApi } from '../BotBuilder/Engine/ws-adapter';
import { ContractExecutor } from '../Voltrex/voltrex-executor';

import { bulkSim, createSimulatedExecutor, useBulkSim } from './bulk-sim-controller';
import { LiveBulkTrader, TLiveOrder, TLiveSnapshot, TPlaceResult } from './live-bulk-trader';

const EMPTY: TLiveSnapshot = {
    transactions: new Array<TLiveSnapshot['transactions'][number]>(),
    journal: new Array<TLiveSnapshot['journal'][number]>(),
    placing: 0,
    open: 0,
    halted: false,
};

/** Gives the page a live bulk trader for the account that is logged in, and its latest state. */
export const useLiveTrader = () => {
    const { client } = useStore();
    const sim = useBulkSim();

    const currency = client.currency || 'USD';
    const is_virtual = sim.active || bulkSim.isActive() ? true : !!client.is_virtual;
    const loginid = client.loginid ?? '';

    const activeBalance = sim.active || bulkSim.isActive() ? bulkSim.getConfig().sim_balance : Number(client.balance);
    const balance = React.useRef(activeBalance);
    balance.current = activeBalance;

    const trader = React.useRef<LiveBulkTrader | null>(null);
    const [snapshot, setSnapshot] = React.useState<TLiveSnapshot>(EMPTY);

    const ensure = React.useCallback(() => {
        if (!trader.current) {
            trader.current = new LiveBulkTrader({
                api: createWsBotApi(WS) as TBotApi,
                currency,
                is_virtual,
                getBalance: () =>
                    bulkSim.isActive() ? bulkSim.getConfig().sim_balance : balance.current,
                onChange: setSnapshot,
                createExecutor: opts =>
                    bulkSim.isActive() ? createSimulatedExecutor(opts) : new ContractExecutor(opts),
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
        [loginid, is_virtual, currency, sim.active]
    );

    const place = React.useCallback((order: TLiveOrder): TPlaceResult => ensure().place(order), [ensure]);
    const stop = React.useCallback(() => trader.current?.stop(), new Array<unknown>());
    const resume = React.useCallback(() => trader.current?.resume(), new Array<unknown>());
    const reset = React.useCallback(() => trader.current?.reset(), new Array<unknown>());

    return { snapshot, place, stop, resume, reset };
};
