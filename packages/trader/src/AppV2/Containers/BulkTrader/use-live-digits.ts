import React from 'react';

import { WS } from '@deriv/shared';

import { errorMessage, fetchTicks } from './bulk-api';
import { lastDigit } from './bulk-utils';

export type TLiveDigits = {
    status: 'loading' | 'ready' | 'error';
    /** The last digit of each tick, oldest first. At most `window_size` of them. */
    digits: number[];
    current: number | null;
    previous: number | null;
    /** Decimals the market quotes. */
    pip_size: number;
    error: string;
};

const INITIAL: TLiveDigits = { status: 'loading', digits: [], current: null, previous: null, pip_size: 2, error: '' };

type TSubscription = { unsubscribe: () => void };

/**
 * The latest `window_size` ticks of a market, then every new tick as it arrives. A tick whose time is not later than the
 * newest one already held (the stream can repeat the last history tick) is ignored.
 */
export const useLiveDigits = (symbol: string, window_size: number, reload = 0): TLiveDigits => {
    const [state, setState] = React.useState<TLiveDigits>(INITIAL);

    React.useEffect(() => {
        let active = true;
        let subscription: TSubscription | undefined;
        setState(INITIAL);

        const start = async () => {
            try {
                const ticks = await fetchTicks(symbol, window_size);
                if (!active) return;
                const { pip_size, prices, times } = ticks;
                let newest_epoch = times[times.length - 1];
                setState({
                    status: 'ready',
                    digits: prices.map(price => lastDigit(price, pip_size)),
                    current: prices[prices.length - 1] ?? null,
                    previous: prices.length > 1 ? prices[prices.length - 2] : null,
                    pip_size,
                    error: '',
                });
                subscription = WS.subscribeTicks(symbol, (response: Record<string, unknown>) => {
                    const tick = response?.tick as { quote?: unknown; epoch?: unknown; pip_size?: unknown } | undefined;
                    if (!active || !tick) return;
                    const quote = Number(tick.quote);
                    const epoch = Number(tick.epoch);
                    if (!Number.isFinite(quote) || !(epoch > newest_epoch)) return;
                    newest_epoch = epoch;
                    const decimals = Number.isInteger(Number(tick.pip_size)) ? Number(tick.pip_size) : pip_size;
                    setState(previous => ({
                        ...previous,
                        digits: [...previous.digits.slice(-(window_size - 1)), lastDigit(quote, decimals)],
                        previous: previous.current,
                        current: quote,
                        pip_size: decimals,
                    }));
                });
            } catch (error) {
                if (active) setState({ ...INITIAL, status: 'error', error: errorMessage(error) });
            }
        };
        start();

        return () => {
            active = false;
            try {
                subscription?.unsubscribe();
            } catch {
                // the connection may already be closed
            }
        };
        // `reload` is a counter the page raises to try again after an error
    }, [symbol, window_size, reload]);

    return state;
};
