import { localize } from '@deriv-com/translations';

import { getContractRule, MAX_DURATION_TICKS, TContractType } from './bulk-utils';

/**
 * The maths and rules behind the live Bulk Trader. Pure functions, no network.
 *
 * Everything shown about the digits is how often something happened in ticks that already passed. The synthetic indices
 * draw each last digit at random, so none of it says what the next tick will be.
 */

export type TLiveMode = 'even_odd' | 'over_under' | 'match_differ';

/** The first side is drawn in teal, the second in red. The colour says which side it is, not which one is better. */
export type TSideKind = 'first' | 'second' | 'neutral';

export const MAX_LIVE_TRADES = 20;
/** Contracts that may be open or being placed at once, so repeated clicks cannot pile up. */
export const MAX_OPEN_CONTRACTS = 40;

export type TSideConfig = {
    contract_type: TContractType;
    label: string;
    /** One letter for the strip of latest results. */
    letter: string;
};

export type TModeConfig = {
    mode: TLiveMode;
    label: string;
    needs_barrier: boolean;
    default_barrier: string;
    sides: [TSideConfig, TSideConfig];
};

export const getModes = (): TModeConfig[] => [
    {
        mode: 'even_odd',
        label: localize('Even/Odd'),
        needs_barrier: false,
        default_barrier: '',
        sides: [
            { contract_type: 'DIGITEVEN', label: localize('Even'), letter: 'E' },
            { contract_type: 'DIGITODD', label: localize('Odd'), letter: 'O' },
        ],
    },
    {
        mode: 'over_under',
        label: localize('Over/Under'),
        needs_barrier: true,
        default_barrier: '4',
        sides: [
            { contract_type: 'DIGITOVER', label: localize('Over'), letter: 'O' },
            { contract_type: 'DIGITUNDER', label: localize('Under'), letter: 'U' },
        ],
    },
    {
        mode: 'match_differ',
        label: localize('Matches/Differs'),
        needs_barrier: true,
        default_barrier: '5',
        sides: [
            { contract_type: 'DIGITDIFF', label: localize('Differs'), letter: 'D' },
            { contract_type: 'DIGITMATCH', label: localize('Matches'), letter: 'M' },
        ],
    },
];

export const getMode = (mode: TLiveMode): TModeConfig => getModes().find(item => item.mode === mode) as TModeConfig;

/** Whether a last digit settles this contract as a win. */
export const sideWins = (contract_type: TContractType, digit: number, barrier: number): boolean => {
    switch (contract_type) {
        case 'DIGITEVEN':
            return digit % 2 === 0;
        case 'DIGITODD':
            return digit % 2 === 1;
        case 'DIGITOVER':
            return digit > barrier;
        case 'DIGITUNDER':
            return digit < barrier;
        case 'DIGITMATCH':
            return digit === barrier;
        case 'DIGITDIFF':
            return digit !== barrier;
        default:
            return false;
    }
};

/**
 * The odds a contract has before any tick is seen, as a percentage. The last digit is equally likely to be any of 0 to 9,
 * so each digit that wins is worth 10 points: Even or Odd 50, Matches 10, Differs 90, Over 7 is 20 (8 or 9), Under 3 is 30
 * (0, 1 or 2). This is the true chance of winning, and the payout is set from it.
 */
export const baselineChance = (contract_type: TContractType, barrier: number): number =>
    Array.from({ length: 10 }, (_, digit) => digit).filter(digit => sideWins(contract_type, digit, barrier)).length *
    10;

/** The last digits that settle this contract as a win, for example Over 5 gives 6, 7, 8, 9. */
export const winningDigits = (contract_type: TContractType, barrier: number): number[] =>
    Array.from({ length: 10 }, (_, digit) => digit).filter(digit => sideWins(contract_type, digit, barrier));

/** What is wrong with the chosen digit for this contract, or `null` when it is accepted (or none is needed). */
export const digitProblem = (contract_type: TContractType, barrier: number): string | null => {
    const rule = getContractRule(contract_type);
    if (!rule.needs_barrier) return null;
    const [low, high] = rule.barrier_range;
    if (Number.isInteger(barrier) && barrier >= low && barrier <= high) return null;
    const side = getModes()
        .flatMap(item => item.sides)
        .find(item => item.contract_type === contract_type);
    return localize('{{contract}} works with the digits {{low}} to {{high}}. Choose another digit.', {
        contract: side?.label ?? '',
        low,
        high,
    });
};

/** Share (0 to 100) of each digit 0 to 9 among the digits. All zeros when there are none. */
export const digitPercentages = (digits: number[]): number[] => {
    const counts = Array.from({ length: 10 }, () => 0);
    digits.forEach(digit => {
        if (digit >= 0 && digit <= 9) counts[digit] += 1;
    });
    return counts.map(count => (digits.length ? (count / digits.length) * 100 : 0));
};

export type TRing = 'most' | 'second' | 'least' | null;

/** Which digits get a coloured ring: the most common, the next most common and the rarest. Ties go to the lower digit. */
export const digitRings = (percentages: number[]): TRing[] => {
    const rings: TRing[] = Array.from({ length: 10 }, () => null);
    if (percentages.every(value => value === 0)) return rings;
    const order = percentages
        .map((value, digit) => ({ value, digit }))
        .sort((a, b) => b.value - a.value || a.digit - b.digit);
    rings[order[0].digit] = 'most';
    rings[order[1].digit] = 'second';
    rings[order[order.length - 1].digit] = 'least';
    return rings;
};

/** How often each side of the mode came up among the digits, as a share (0 to 100) of all of them. */
export const sideShares = (mode: TLiveMode, digits: number[], barrier: number): [number, number] => {
    if (!digits.length) return [0, 0];
    const [first, second] = getMode(mode).sides;
    const share = (side: TSideConfig) =>
        (digits.filter(digit => sideWins(side.contract_type, digit, barrier)).length / digits.length) * 100;
    return [share(first), share(second)];
};

export type TStripItem = { letter: string; kind: TSideKind };

/** The latest `size` digits as letters, oldest first. A digit equal to the prediction on Over/Under is neither side. */
export const patternStrip = (mode: TLiveMode, digits: number[], barrier: number, size = 8): TStripItem[] => {
    const [first, second] = getMode(mode).sides;
    return digits.slice(-size).map(digit => {
        if (sideWins(first.contract_type, digit, barrier)) return { letter: first.letter, kind: 'first' as const };
        if (sideWins(second.contract_type, digit, barrier)) return { letter: second.letter, kind: 'second' as const };
        return { letter: '=', kind: 'neutral' as const };
    });
};

export type TLiveInput = {
    mode: TLiveMode;
    contract_type: TContractType;
    barrier: number;
    duration: number;
    stake: number;
    count: number;
    /** Balance left after what is already open. NaN when it is not known. */
    available: number;
};

export const round2 = (value: number) => Math.round(value * 100) / 100;

/** The first thing wrong with an order, or `null` when it can be sent. */
export const validateLiveOrder = (input: TLiveInput): string | null => {
    const config = getMode(input.mode);
    if (!config.sides.some(side => side.contract_type === input.contract_type)) return localize('Choose a contract.');
    const rule = getContractRule(input.contract_type);

    if (!Number.isInteger(input.duration) || input.duration < rule.min_ticks || input.duration > MAX_DURATION_TICKS) {
        return localize('Ticks must be a whole number from {{min}} to {{max}}.', {
            min: rule.min_ticks,
            max: MAX_DURATION_TICKS,
        });
    }
    if (!(input.stake > 0)) return localize('Enter a stake above zero.');
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_LIVE_TRADES) {
        return localize('The number of trades must be a whole number from 1 to {{max}}.', { max: MAX_LIVE_TRADES });
    }
    if (rule.needs_barrier) {
        const [low, high] = rule.barrier_range;
        if (!Number.isInteger(input.barrier) || input.barrier < low || input.barrier > high) {
            return localize('The prediction for {{contract}} must be a digit from {{low}} to {{high}}.', {
                contract: config.sides.find(side => side.contract_type === input.contract_type)?.label ?? '',
                low,
                high,
            });
        }
    }
    const total = round2(input.stake * input.count);
    if (Number.isFinite(input.available) && total > input.available) {
        return localize('The total stake of {{total}} is more than the balance you have free.', { total });
    }
    return null;
};

/* ------------------------------ transactions ------------------------------ */

export type TLiveStatus = 'placing' | 'open' | 'won' | 'lost' | 'failed';

export type TLiveTransaction = {
    /** Local number, so the list keeps its order. */
    id: number;
    contract_id?: number;
    is_simulated?: boolean;
    contract_type: TContractType;
    /** Short text such as "Differs 5". */
    label: string;
    symbol: string;
    symbol_name: string;
    status: TLiveStatus;
    opened_at: number;
    /** The stake asked for. The price actually paid is `buy_price`, known once the contract is bought. */
    stake: number;
    buy_price?: number;
    /** What the contract pays if it wins. Known once it is bought. */
    payout?: number;
    profit?: number;
    entry_spot?: string;
    exit_spot?: string;
};

export type TLiveSummary = {
    runs: number;
    won: number;
    lost: number;
    total_stake: number;
    total_payout: number;
    profit: number;
    /** Contracts bought and still running. They are not in the totals above. */
    open: number;
};

/** Totals over the contracts that have finished. What a contract paid is its price plus its profit, so 0 on a loss. */
export const summariseLive = (transactions: TLiveTransaction[]): TLiveSummary => {
    const summary: TLiveSummary = { runs: 0, won: 0, lost: 0, total_stake: 0, total_payout: 0, profit: 0, open: 0 };
    transactions.forEach(transaction => {
        if (transaction.status === 'open' || transaction.status === 'placing') {
            if (transaction.status === 'open') summary.open += 1;
            return;
        }
        if (transaction.status === 'failed') return;
        const price = transaction.buy_price ?? 0;
        const profit = transaction.profit ?? 0;
        summary.runs += 1;
        summary.total_stake += price;
        summary.total_payout += Math.max(0, price + profit);
        summary.profit += profit;
        if (transaction.status === 'won') summary.won += 1;
        else summary.lost += 1;
    });
    return {
        ...summary,
        total_stake: round2(summary.total_stake),
        total_payout: round2(summary.total_payout),
        profit: round2(summary.profit),
    };
};

const csvCell = (value: string | number | undefined) => {
    const text = value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The transactions as CSV text, oldest first, with a header row. */
export const transactionsToCsv = (transactions: TLiveTransaction[]): string => {
    const header = [
        'time',
        'contract_id',
        'market',
        'contract',
        'status',
        'buy_price',
        'payout',
        'profit',
        'entry_spot',
        'exit_spot',
    ];
    const rows = [...transactions]
        .sort((a, b) => a.id - b.id)
        .map(transaction =>
            [
                new Date(transaction.opened_at).toISOString(),
                transaction.contract_id,
                transaction.symbol_name,
                transaction.label,
                transaction.status,
                transaction.buy_price,
                transaction.status === 'won' || transaction.status === 'lost'
                    ? round2(Math.max(0, (transaction.buy_price ?? 0) + (transaction.profit ?? 0)))
                    : transaction.payout,
                transaction.profit,
                transaction.entry_spot,
                transaction.exit_spot,
            ]
                .map(csvCell)
                .join(',')
        );
    return [header.join(','), ...rows].join('\n');
};
