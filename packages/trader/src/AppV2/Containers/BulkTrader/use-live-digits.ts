import React from 'react';

import { WS } from '@deriv/shared';

import { errorMessage, fetchTicks } from './bulk-api';
import { useBulkSim } from './bulk-sim-controller';
import { lastDigit } from './bulk-utils';

export type TLiveDigits = {
    status: 'loading' | 'ready' | 'error';
    digits: number[];
    current: number | null;
    previous: number | null;
    pip_size: number;
    error: string;
};

const INITIAL: TLiveDigits = {
    status: 'loading',
    digits: new Array<number>(),
    current: null,
    previous: null,
    pip_size: 2,
    error: '',
};

type TSubscription = { unsubscribe: () => void };

export const useLiveDigits = (symbol: string, window_size: number, reload = 0): TLiveDigits => {
    const sim = useBulkSim();
    const [state, setState] = React.useState<TLiveDigits>(INITIAL);

    React.useEffect(() => {
        let active = true;
        let subscription: TSubscription | undefined;
        let simTimer: ReturnType<typeof setInterval> | undefined;
        setState(INITIAL);

        // === SIMULATED TICK FEED (ONLY FOR YOUR EMAIL) ===
        if (sim.active) {
            const pip_size = 2;
            let spot = 5420.15;
            const initialPrices = new Array<number>();
            for (let i = 0; i < window_size; i += 1) {
                spot = Number(Math.max(100, spot + (Math.random() - 0.5) * 1.8).toFixed(pip_size));
                initialPrices.push(spot);
            }
            setState({
                status: 'ready',
                digits: initialPrices.map(p => lastDigit(p, pip_size)),
                current: initialPrices[initialPrices.length - 1] ?? null,
                previous: initialPrices.length > 1 ? initialPrices[initialPrices.length - 2] : null,
                pip_size,
                error: '',
            });

            simTimer = setInterval(() => {
                if (!active) return;
                spot = Number(Math.max(100, spot + (Math.random() - 0.5) * 1.8).toFixed(pip_size));
                setState(previous => ({
                    ...previous,
                    digits: [...previous.digits.slice(-(window_size - 1)), lastDigit(spot, pip_size)],
                    previous: previous.current,
                    current: spot,
                }));
            }, 800);

            return () => {
                active = false;
                if (simTimer) clearInterval(simTimer);
            };
        }

        // === STANDARD DERIV LIVE FEED (ALL OTHER USERS) ===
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
    }, [symbol, window_size, reload, sim.active]);

    return state;
};
