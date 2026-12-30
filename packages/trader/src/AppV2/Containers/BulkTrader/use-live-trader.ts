import React from 'react';

import { WS } from '@deriv/shared';
import { useStore } from '@deriv/stores';

import type { TBotApi } from '../BotBuilder/Engine/types';
import { createWsBotApi } from '../BotBuilder/Engine/ws-adapter';

import { LiveBulkTrader, TLiveOrder, TLiveSnapshot, TPlaceResult } from './live-bulk-trader';

const EMPTY: TLiveSnapshot = { transactions: [], journal: [], placing: 0, open: 0, halted: false };

/** Gives the page a live bulk trader for the account that is logged in, and its latest state. */
export const useLiveTrader = () => {
    const { client } = useStore();
    const currency = client.currency || 'USD';
    const is_virtual = !!client.is_virtual;
    const loginid = client.loginid ?? '';

    const balance = React.useRef(Number(client.balance));
    balance.current = Number(client.balance);

    const trader = React.useRef<LiveBulkTrader | null>(null);
    const [snapshot, setSnapshot] = React.useState<TLiveSnapshot>(EMPTY);

    const ensure = React.useCallback(() => {
        if (!trader.current) {
            trader.current = new LiveBulkTrader({
                api: createWsBotApi(WS) as TBotApi,
                currency,
                is_virtual,
                getBalance: () => balance.current,
                onChange: setSnapshot,
            });
        }
        return trader.current;
    }, [currency, is_virtual]);

    // a different account (or account type, or currency) needs a trader of its own; contracts not yet bought are cancelled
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

    return { snapshot, place, stop, resume, reset };
};
