import React from 'react';

import { observer, useStore } from '@deriv/stores';
import { localize } from '@deriv-com/translations';

import { Field, money, SelectField, toNumber } from '../StakeTools/stake-tools-ui';

import { MAX_TICKS } from './bulk-api';
import { MARKETS } from './bulk-markets';
import { useBulkSim } from './bulk-sim-controller';
import { MAX_DURATION_TICKS } from './bulk-utils';
import DigitPicker from './digit-picker';
import {
    baselineChance,
    digitPercentages,
    digitProblem,
    digitRings,
    getMode,
    getModes,
    MAX_LIVE_TRADES,
    patternStrip,
    round2,
    sideShares,
    TLiveMode,
    winningDigits,
} from './live-bulk-logic';
import LiveBulkPanel from './live-bulk-panel';
import { useLiveDigits } from './use-live-digits';
import { useLiveTrader } from './use-live-trader';
import { useSideQuotes } from './use-side-quotes';

import './live-bulk.scss';

const TICK_WINDOWS = ['100', '300', '500', '1000', '2500', String(MAX_TICKS)];

type TMessage = { kind: 'info' | 'error'; text: string };

/** Whether the latest tick is above, below or level with the one before. */
const tickDirection = (current: number | null, previous: number | null): 'up' | 'down' | 'flat' => {
    if (current === null || previous === null || current === previous) return 'flat';
    return current > previous ? 'up' : 'down';
};

const LiveBulkView = observer(() => {
    const { client } = useStore();
    const sim = useBulkSim();
    const currency = client.currency || 'USD';
    const can_trade = sim.active || (!!client.is_logged_in && !!client.is_virtual);

    const [symbol, setSymbol] = React.useState('R_100');
    const [mode, setMode] = React.useState<TLiveMode>('even_odd');
    const [tick_window, setTickWindow] = React.useState('1000');
    const [barrier, setBarrier] = React.useState('');
    const [duration, setDuration] = React.useState('1');
    const [stake, setStake] = React.useState('0.5');
    const [count, setCount] = React.useState('1');
    const [message, setMessage] = React.useState<TMessage | null>(null);
    const [reload, setReload] = React.useState(0);

    const { snapshot, place, stop, resume, reset } = useLiveTrader();
    const ticks = useLiveDigits(symbol, Number(tick_window), reload);

    const config = getMode(mode);
    const barrier_value = toNumber(barrier);
    const symbol_name = MARKETS.find(([, value]) => value === symbol)?.[0] ?? symbol;

    const percentages = React.useMemo(() => digitPercentages(ticks.digits), [ticks.digits]);
    const rings = React.useMemo(() => digitRings(percentages), [percentages]);
    const shares = React.useMemo(
        () => sideShares(mode, ticks.digits, barrier_value),
        [mode, ticks.digits, barrier_value]
    );
    const strip = React.useMemo(
        () => patternStrip(mode, ticks.digits, barrier_value),
        [mode, ticks.digits, barrier_value]
    );
    const current_digit = ticks.digits.length ? ticks.digits[ticks.digits.length - 1] : null;
    const direction = tickDirection(ticks.current, ticks.previous);

    const stake_value = toNumber(stake);
    const count_value = toNumber(count);
    const total_stake =
        Number.isFinite(stake_value) && Number.isFinite(count_value) ? round2(stake_value * count_value) : 0;
    const is_busy = snapshot.placing > 0;

    // Over takes the digits 0 to 8 and Under 1 to 9, so one digit can suit one side and not the other
    const side_problems = config.sides.map(side =>
        config.needs_barrier ? digitProblem(side.contract_type, barrier_value) : null
    );
    const digit_problem = side_problems.filter(Boolean).join(' ');

    const duration_value = toNumber(duration);
    const quotes = useSideQuotes(
        config.sides.map((side, index) => ({
            contract_type: side.contract_type,
            barrier: config.needs_barrier ? barrier_value : undefined,
            is_valid:
                !side_problems[index] &&
                stake_value > 0 &&
                Number.isInteger(duration_value) &&
                duration_value >= 1 &&
                duration_value <= MAX_DURATION_TICKS,
        })),
        { symbol, duration: duration_value, stake: stake_value, currency }
    );

    const payoutText = (index: number) => {
        const quote = quotes[index];
        if (!quote) return quote === null ? localize('Payout not available') : localize('Payout: ...');
        return localize('Pays {{payout}} (profit {{profit}})', {
            payout: money(currency, quote.payout),
            profit: money(currency, round2(quote.payout - quote.ask_price)),
        });
    };

    /** The rules of the chosen contract, in the words of the digit that is picked. */
    const modeRule = () => {
        if (mode === 'even_odd') {
            return localize(
                'Even wins if the last digit of the final tick is 0, 2, 4, 6 or 8. Odd wins on 1, 3, 5, 7 or 9.'
            );
        }
        if (mode === 'over_under') {
            return localize(
                'Over wins if the last digit of the final tick is higher than your digit, Under if it is lower. Your digit itself wins for neither side.'
            );
        }
        return localize(
            'Matches wins if the last digit of the final tick is your digit. Differs wins if it is any other digit.'
        );
    };

    /** Why the buttons are off for a reason the user can fix or wait out (a demo-account problem has its own banner). */
    const blockedReason = (): string | null => {
        if (!can_trade) return null;
        if (ticks.status === 'loading') return localize('Waiting for the first ticks of this market...');
        if (snapshot.halted) return localize('Trading is stopped. Press "Resume trading" in the Transactions tab.');
        if (is_busy) return localize('Placing your contracts. You can trade again once they are placed.');
        return null;
    };
    const blocked_reason = blockedReason();

    // when the newest contract could not be placed, say why here, not only in the Journal tab
    const last_failure =
        snapshot.transactions[0]?.status === 'failed'
            ? [...snapshot.journal].reverse().find(entry => entry.level === 'error')?.message
            : undefined;

    const changeMode = (next: string) => {
        setMode(next as TLiveMode);
        setBarrier(getMode(next as TLiveMode).default_barrier);
        setMessage(null);
    };

    // the prediction field starts with the mode's own default
    React.useEffect(() => {
        setBarrier(previous => (previous === '' ? config.default_barrier : previous));
    }, [config.default_barrier]);

    const buy = (side_index: 0 | 1) => {
        const side = config.sides[side_index];
        const result = place({
            symbol,
            symbol_name,
            mode,
            contract_type: side.contract_type,
            barrier: config.needs_barrier ? barrier_value : undefined,
            duration: toNumber(duration),
            stake: stake_value,
            count: count_value,
            pip_size: ticks.pip_size,
        });
        setMessage(
            result.ok
                ? {
                      kind: 'info',
                      text: localize('Placing {{count}} x {{label}}.', {
                          count: result.count,
                          label: config.needs_barrier ? `${side.label} ${barrier_value}` : side.label,
                      }),
                  }
                : { kind: 'error', text: result.reason }
        );
    };

    return (
        <div className='live-bulk' data-testid='dt_live_bulk'>
            {!can_trade && (
                <p className='live-bulk__banner' role='status' data-testid='dt_live_bulk_banner'>
                    {client.is_logged_in
                        ? localize(
                              'Bulk trading places real contracts and works on demo accounts only. Switch to your demo account to trade.'
                          )
                        : localize('Log in with a demo account to place trades. You can still watch the digits below.')}
                </p>
            )}

            <div className='live-bulk__layout'>
                <section className='live-bulk__trade' aria-label={localize('Bulk Trader')}>
                    <div className='live-bulk__types' role='group' aria-label={localize('Trade type')}>
                        {getModes().map(item => (
                            <button
                                key={item.mode}
                                type='button'
                                className={`live-bulk__type${mode === item.mode ? ' live-bulk__type--active' : ''}`}
                                aria-pressed={mode === item.mode}
                                data-testid={`dt_live_mode_${item.mode}`}
                                onClick={() => changeMode(item.mode)}
                            >
                                {item.label}
                            </button>
                        ))}
                    </div>
                    <p className='live-bulk__rule' data-testid='dt_live_rule'>
                        {modeRule()}
                    </p>

                    <div className='live-bulk__grid'>
                        <SelectField
                            id='live_symbol'
                            testid='dt_live_symbol'
                            label={localize('Market')}
                            value={symbol}
                            options={MARKETS.map(([label, value]) => [localize(label), value])}
                            onChange={setSymbol}
                        />
                        <SelectField
                            id='live_window'
                            testid='dt_live_window'
                            label={localize('Number of ticks')}
                            value={tick_window}
                            options={TICK_WINDOWS.map(item => [item, item])}
