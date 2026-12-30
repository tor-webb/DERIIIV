import React from 'react';

import { fetchQuote, TQuote } from './bulk-api';
import type { TContractType } from './bulk-utils';

const QUOTE_DELAY_MS = 400;

export type TSideQuoteRequest = {
    contract_type: TContractType;
    /** Left out for contracts without a digit. */
    barrier?: number;
    /** `false` when this side cannot be bought with the current settings. */
    is_valid: boolean;
};

type TSettings = { symbol: string; duration: number; stake: number; currency: string };

/**
 * What the server would pay for one contract on each side. `undefined` while it is being asked, `null` when the server
 * gave no price. It is information only: every purchase gets its own fresh quote.
 */
export const useSideQuotes = (sides: TSideQuoteRequest[], { symbol, duration, stake, currency }: TSettings) => {
    const key = JSON.stringify([sides, symbol, duration, stake, currency]);
    const [result, setResult] = React.useState<{ key: string; quotes: (TQuote | null | undefined)[] }>({
        key: '',
        quotes: [],
    });

    React.useEffect(() => {
        let is_current = true;
        const timer = setTimeout(() => {
            sides.forEach((side, index) => {
                if (!side.is_valid) return;
                const settle = (quote: TQuote | null) => {
                    if (!is_current) return;
                    setResult(previous => {
                        const quotes = previous.key === key ? [...previous.quotes] : [];
                        quotes[index] = quote;
                        return { key, quotes };
                    });
                };
                fetchQuote({
                    contract_type: side.contract_type,
                    barrier: side.barrier,
                    symbol,
                    duration,
                    stake,
                    currency,
                }).then(settle, () => settle(null));
            });
        }, QUOTE_DELAY_MS);
        return () => {
            is_current = false;
            clearTimeout(timer);
        };
        // `key` covers every input
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return result.key === key ? result.quotes : [];
};
