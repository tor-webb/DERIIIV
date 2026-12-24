import React from 'react';

import { localize } from '@deriv-com/translations';

import { money } from '../StakeTools/stake-tools-ui';

import { summariseLive, TLiveStatus, TLiveTransaction, transactionsToCsv } from './live-bulk-logic';
import type { TLiveSnapshot } from './live-bulk-trader';

type TTab = 'summary' | 'transactions' | 'journal';

type TLiveBulkPanelProps = {
    snapshot: TLiveSnapshot;
    currency: string;
    onStop: () => void;
    onResume: () => void;
    onReset: () => void;
};

const statusText = (status: TLiveStatus) => {
    switch (status) {
        case 'placing':
            return localize('Placing');
        case 'open':
            return localize('Open');
        case 'won':
            return localize('Won');
        case 'lost':
            return localize('Lost');
        default:
            return localize('Not placed');
    }
};

const signed = (currency: string, value: number) => `${value > 0 ? '+' : ''}${money(currency, value)}`;

const profitClass = (value: number | undefined) => {
    if (value === undefined) return '';
    return value > 0 ? 'live-bulk__profit--up' : 'live-bulk__profit--down';
};

const downloadCsv = (transactions: TLiveTransaction[]) => {
    const blob = new Blob([transactionsToCsv(transactions)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bulk-trader-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
};

const Totals = ({ snapshot, currency }: Pick<TLiveBulkPanelProps, 'snapshot' | 'currency'>) => {
    const summary = summariseLive(snapshot.transactions);
    const items: [string, string, string, string?][] = [
        [localize('Total stake'), money(currency, summary.total_stake), 'dt_live_total_stake'],
        [localize('Total payout'), money(currency, summary.total_payout), 'dt_live_total_payout'],
        [localize('No. of runs'), String(summary.runs), 'dt_live_runs'],
        [localize('Contracts lost'), String(summary.lost), 'dt_live_lost'],
        [localize('Contracts won'), String(summary.won), 'dt_live_won'],
        [
            localize('Total profit/loss'),
            signed(currency, summary.profit),
            'dt_live_profit',
            summary.profit === 0 ? '' : profitClass(summary.profit),
        ],
    ];
    return (
        <React.Fragment>
            <dl className='live-bulk__totals'>
                {items.map(([label, value, testid, tone]) => (
                    <div key={testid} className='live-bulk__total-item'>
                        <dt>{label}</dt>
                        <dd className={tone} data-testid={testid}>
                            {value}
                        </dd>
                    </div>
                ))}
            </dl>
            {summary.open > 0 && (
                <p className='live-bulk__note' data-testid='dt_live_open_note'>
                    {localize('{{count}} contract(s) still running. They are added to the totals when they end.', {
                        count: summary.open,
                    })}
                </p>
            )}
        </React.Fragment>
    );
};

const LiveBulkPanel = ({ snapshot, currency, onStop, onResume, onReset }: TLiveBulkPanelProps) => {
    const [tab, setTab] = React.useState<TTab>('transactions');
    const [is_detailed, setIsDetailed] = React.useState(false);

    const tabs: [TTab, string][] = [
        ['summary', localize('Summary')],
        ['transactions', localize('Transactions')],
        ['journal', localize('Journal')],
    ];
    const has_rows = snapshot.transactions.length > 0;
    const has_finished = snapshot.transactions.some(row => row.status !== 'placing' && row.status !== 'open');

    return (
        <aside className='live-bulk__panel' data-testid='dt_live_panel' aria-label={localize('Trades')}>
            <div className='live-bulk__tabs' role='tablist'>
                {tabs.map(([id, label]) => (
                    <button
                        key={id}
                        type='button'
                        role='tab'
                        id={`live_tab_${id}`}
                        aria-selected={tab === id}
                        aria-controls='live_tab_body'
                        className={`live-bulk__tab${tab === id ? ' live-bulk__tab--active' : ''}`}
                        data-testid={`dt_live_tab_${id}`}
                        onClick={() => setTab(id)}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div id='live_tab_body' role='tabpanel' className='live-bulk__panel-body'>
                {tab === 'summary' && (
                    <React.Fragment>
                        <Totals snapshot={snapshot} currency={currency} />
                        <p className='live-bulk__note'>
                            {localize('Totals cover contracts that have ended. Placing {{placing}}, open {{open}}.', {
                                placing: snapshot.placing,
                                open: snapshot.open,
                            })}
                        </p>
                    </React.Fragment>
                )}

                {tab === 'transactions' && (
                    <React.Fragment>
                        <div className='live-bulk__toolbar'>
                            <button
                                type='button'
                                className='live-bulk__button'
                                data-testid='dt_live_download'
                                disabled={!has_rows}
                                onClick={() => downloadCsv(snapshot.transactions)}
                            >
                                {localize('Download')}
                            </button>
                            <button
                                type='button'
                                className='live-bulk__button'
                                data-testid='dt_live_detail'
                                aria-pressed={is_detailed}
                                onClick={() => setIsDetailed(previous => !previous)}
                            >
                                {localize('View Detail')}
                            </button>
                        </div>

                        <div className='live-bulk__table-wrap'>
                            <table className='live-bulk__table' data-testid='dt_live_table'>
                                <thead>
                                    <tr>
                                        <th scope='col'>{localize('Type')}</th>
                                        <th scope='col'>{localize('Entry/Exit spot')}</th>
                                        <th scope='col'>{localize('Buy price and P/L')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {snapshot.transactions.map(row => (
                                        <tr key={row.id} data-testid='dt_live_row'>
                                            <td>
                                                <span className='live-bulk__row-label'>{row.label}</span>
                                                <span className={`live-bulk__pill live-bulk__pill--${row.status}`}>
                                                    {statusText(row.status)}
                                                </span>
                                                {is_detailed && (
                                                    <span
                                                        className='live-bulk__detail'
                                                        data-testid='dt_live_detail_text'
                                                    >
                                                        {row.symbol_name}
                                                        {row.contract_id !== undefined && ` ${row.is_simulated ? 'SIM' : ''}#${row.contract_id}`}
                                                        {` ${new Date(row.opened_at).toLocaleTimeString()}`}
                                                    </span>
                                                )}
                                            </td>
                                            <td>
                                                <span className='live-bulk__spot'>
                                                    <i
                                                        className='live-bulk__dot live-bulk__dot--entry'
                                                        aria-hidden='true'
                                                    />
                                                    {row.entry_spot || '-'}
                                                </span>
                                                <span className='live-bulk__spot'>
                                                    <i
                                                        className='live-bulk__dot live-bulk__dot--exit'
                                                        aria-hidden='true'
                                                    />
                                                    {row.exit_spot || '-'}
                                                </span>
                                            </td>
                                            <td>
                                                <span className='live-bulk__price'>
                                                    {money(currency, row.buy_price ?? row.stake)}
                                                </span>
                                                {row.profit !== undefined && (
                                                    <span className={`live-bulk__profit ${profitClass(row.profit)}`}>
                                                        {signed(currency, row.profit)}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {!has_rows && (
                                <p className='live-bulk__empty' data-testid='dt_live_empty'>
                                    {localize('No trades yet. Contracts you place show up here.')}
                                </p>
                            )}
                        </div>

                        <Totals snapshot={snapshot} currency={currency} />

                        <div className='live-bulk__toolbar'>
                            {snapshot.halted ? (
                                <button
                                    type='button'
                                    className='live-bulk__button live-bulk__button--primary'
                                    data-testid='dt_live_resume'
                                    onClick={onResume}
                                >
                                    {localize('Resume trading')}
                                </button>
                            ) : (
                                <button
                                    type='button'
                                    className='live-bulk__button live-bulk__button--danger'
                                    data-testid='dt_live_stop'
                                    disabled={snapshot.placing === 0}
                                    onClick={onStop}
                                    title={localize(
                                        'Cancels contracts that are not bought yet. Open contracts keep running.'
                                    )}
                                >
                                    {localize('Stop')}
                                </button>
                            )}
                            <button
                                type='button'
                                className='live-bulk__button'
                                data-testid='dt_live_reset'
                                disabled={!has_finished}
                                onClick={onReset}
                            >
                                {localize('Reset')}
                            </button>
                        </div>
                    </React.Fragment>
                )}

                {tab === 'journal' && (
                    <ol className='live-bulk__log' data-testid='dt_live_journal'>
                        {snapshot.journal.length === 0 && (
                            <li className='live-bulk__empty'>{localize('Nothing has happened yet.')}</li>
                        )}
                        {[...snapshot.journal].reverse().map((entry, index) => (
                            // eslint-disable-next-line react/no-array-index-key
                            <li
                                key={`${entry.time}-${index}`}
                                className={`live-bulk__log-item live-bulk__log-item--${entry.level}`}
                            >
                                <time>{new Date(entry.time).toLocaleTimeString()}</time> {entry.message}
                            </li>
                        ))}
                    </ol>
                )}
            </div>
        </aside>
    );
};

export default LiveBulkPanel;
