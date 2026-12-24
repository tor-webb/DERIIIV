import React from 'react';

import { observer, useStore } from '@deriv/stores';
import { localize } from '@deriv-com/translations';

import { getSession } from 'AppV2/Services/auth-service';

import { Field, money, SelectField, toNumber } from '../StakeTools/stake-tools-ui';

import { MAX_TICKS } from './bulk-api';
import { MARKETS } from './bulk-markets';
import ControlledSimulationDisclosure from '../Auth/controlled-simulation-disclosure';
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
    const currency = client.currency || 'USD';
    const can_trade = !!getSession();
    const [disclosureAccepted, setDisclosureAccepted] = React.useState(false);

    const [symbol, setSymbol] = React.useState('R_100');
    const [mode, setMode] = React.useState<TLiveMode>('even_odd');
    const [tick_window, setTickWindow] = React.useState('1000');
    const [barrier, setBarrier] = React.useState('');
    const [duration, setDuration] = React.useState('1');
    const [stake, setStake] = React.useState('0.5');
    const [count, setCount] = React.useState('1');
    const [message, setMessage] = React.useState<TMessage | null>(null);
    const [reload, setReload] = React.useState(0);

    const { snapshot, place, stop, resume, reset } = useLiveTrader(disclosureAccepted);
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
        if (!disclosureAccepted) {
            setMessage({ kind: 'error', text: localize('Please read and accept the controlled-simulation disclosure before trading.') });
            return;
        }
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
                    {localize('Sign in to your Capital FX account to use your Options Wallet for simulated trades. You can still watch live market ticks below.')}
                </p>
            )}

            <ControlledSimulationDisclosure accepted={disclosureAccepted} onChange={setDisclosureAccepted} />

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
                            onChange={setTickWindow}
                        />
                    </div>

                    {config.needs_barrier && (
                        <DigitPicker
                            prefix='live'
                            label={
                                mode === 'match_differ'
                                    ? localize('Choose your digit')
                                    : localize('Choose your barrier digit')
                            }
                            value={barrier_value}
                            onPick={digit => {
                                setBarrier(String(digit));
                                setMessage(null);
                            }}
                            hint={
                                mode === 'match_differ'
                                    ? localize('Any digit from 0 to 9.')
                                    : localize('Over takes digits 0 to 8. Under takes digits 1 to 9.')
                            }
                        />
                    )}

                    <div className='live-bulk__tick' aria-live='off'>
                        <span className='live-bulk__caption'>{localize('Current tick')}</span>
                        {ticks.status === 'error' ? (
                            <p className='stake-tool__error' role='alert' data-testid='dt_live_error'>
                                {ticks.error}{' '}
                                <button
                                    type='button'
                                    className='live-bulk__link'
                                    data-testid='dt_live_retry'
                                    onClick={() => setReload(previous => previous + 1)}
                                >
                                    {localize('Try again')}
                                </button>
                            </p>
                        ) : (
                            <strong
                                className={`live-bulk__tick-value live-bulk__tick-value--${direction}`}
                                data-testid='dt_live_tick'
                            >
                                {ticks.current === null ? '...' : ticks.current.toFixed(ticks.pip_size)}
                            </strong>
                        )}
                    </div>

                    <ol className='live-bulk__digits' data-testid='dt_live_digits'>
                        {percentages.map((value, digit) => {
                            const ring = rings[digit];
                            const is_current = current_digit === digit;
                            return (
                                <li
                                    key={digit}
                                    data-testid={`dt_live_digit_${digit}`}
                                    className={[
                                        'live-bulk__digit',
                                        ring ? `live-bulk__digit--${ring}` : '',
                                        is_current ? 'live-bulk__digit--current' : '',
                                    ]
                                        .filter(Boolean)
                                        .join(' ')}
                                    aria-label={localize('Digit {{digit}}: {{share}}% of the last {{count}} ticks', {
                                        digit,
                                        share: value.toFixed(1),
                                        count: ticks.digits.length,
                                    })}
                                    aria-current={is_current || undefined}
                                >
                                    <span className='live-bulk__digit-number'>{digit}</span>
                                    <span className='live-bulk__digit-share'>{value.toFixed(1)}%</span>
                                    {is_current && <span className='live-bulk__marker' aria-hidden='true' />}
                                </li>
                            );
                        })}
                    </ol>
                    <p className='live-bulk__note'>
                        {localize(
                            'Each digit shows its share of the last {{count}} ticks. That describes ticks that already happened. It does not say what the next tick will be.',
                            { count: ticks.digits.length }
                        )}
                    </p>

                    <ol
                        className='live-bulk__strip'
                        data-testid='dt_live_strip'
                        aria-label={localize('Latest results')}
                    >
                        {strip.map((item, index) => (
                            // the strip scrolls left as ticks arrive, so a tick's place in it is its identity
                            // eslint-disable-next-line react/no-array-index-key
                            <li key={index} className={`live-bulk__chip live-bulk__chip--${item.kind}`}>
                                {item.letter}
                            </li>
                        ))}
                    </ol>

                    <div className='live-bulk__row'>
                        <Field
                            id='live_duration'
                            testid='dt_live_duration'
                            label={localize('Ticks')}
                            value={duration}
                            onChange={setDuration}
                            step='1'
                            min='1'
                            hint={localize('1 to {{max}} ticks.', { max: MAX_DURATION_TICKS })}
                        />
                        <Field
                            id='live_stake'
                            testid='dt_live_stake'
                            label={localize('Stake')}
                            value={stake}
                            onChange={setStake}
                            suffix={currency}
                        />
                        <Field
                            id='live_count'
                            testid='dt_live_count'
                            label={localize('No of trades')}
                            value={count}
                            onChange={setCount}
                            step='1'
                            min='1'
                            hint={localize('Up to {{max}} at a time.', { max: MAX_LIVE_TRADES })}
                        />
                    </div>

                    <div className='live-bulk__total'>
                        <span className='live-bulk__caption'>{localize('Total stake')}</span>
                        <strong className='live-bulk__total-value' data-testid='dt_live_total'>
                            {money(currency, total_stake)}
                        </strong>
                    </div>

                    <div className='live-bulk__actions'>
                        {config.sides.map((side, index) => (
                            <button
                                key={side.contract_type}
                                type='button'
                                className={`live-bulk__action live-bulk__action--${index === 0 ? 'first' : 'second'}`}
                                data-testid={`dt_live_buy_${index}`}
                                disabled={
                                    !can_trade ||
                                    is_busy ||
                                    snapshot.halted ||
                                    ticks.status !== 'ready' ||
                                    side_problems[index] !== null
                                }
                                onClick={() => buy(index as 0 | 1)}
                            >
                                <span className='live-bulk__action-label'>
                                    {config.needs_barrier ? `${side.label} ${barrier_value}` : side.label}
                                </span>
                                <span className='live-bulk__action-odds' data-testid={`dt_live_wins_${index}`}>
                                    {side_problems[index]
                                        ? localize('Not offered for this digit')
                                        : localize('Wins on {{digits}}', {
                                              digits: winningDigits(side.contract_type, barrier_value).join(' '),
                                          })}
                                </span>
                                <span className='live-bulk__action-odds' data-testid={`dt_live_payout_${index}`}>
                                    {side_problems[index] ? '-' : payoutText(index)}
                                </span>
                                <span className='live-bulk__action-odds' data-testid={`dt_live_odds_${index}`}>
                                    {localize('Chance to win {{odds}}%', {
                                        odds: baselineChance(side.contract_type, barrier_value),
                                    })}
                                </span>
                                <span className='live-bulk__action-share' data-testid={`dt_live_share_${index}`}>
                                    {shares[index].toFixed(2)}%
                                </span>
                            </button>
                        ))}
                    </div>
                    {digit_problem && (
                        <p className='stake-tool__error' role='alert' data-testid='dt_live_digit_problem'>
                            {digit_problem}
                        </p>
                    )}
                    {blocked_reason && (
                        <p className='live-bulk__message' role='status' data-testid='dt_live_reason'>
                            {blocked_reason}
                        </p>
                    )}
                    {last_failure && (
                        <p className='stake-tool__error' role='alert' data-testid='dt_live_failure'>
                            {localize('The last contract was not placed: {{reason}}', { reason: last_failure })}
                        </p>
                    )}
                    <p className='live-bulk__note'>
                        {localize(
                            'The percentage under each button is how often that side would have won in the last {{count}} ticks. The payout already allows for the odds, and past ticks do not change the next one.',
                            { count: ticks.digits.length }
                        )}
                    </p>

                    {message && (
                        <p
                            className={message.kind === 'error' ? 'stake-tool__error' : 'live-bulk__message'}
                            role={message.kind === 'error' ? 'alert' : 'status'}
                            data-testid='dt_live_message'
                        >
                            {message.text}
                        </p>
                    )}

                    <p className='live-bulk__risk'>
                        {localize(
                            'Risk: this is a controlled simulation. Outcomes are influenced by your administrator-configured probability, not solely by market movements. The full stake may be lost on each simulated trade.'
                        )}
                    </p>
                </section>

                <LiveBulkPanel
                    snapshot={snapshot}
                    currency={currency}
                    onStop={stop}
                    onResume={resume}
                    onReset={reset}
                />
            </div>
        </div>
    );
});

export default LiveBulkView;
