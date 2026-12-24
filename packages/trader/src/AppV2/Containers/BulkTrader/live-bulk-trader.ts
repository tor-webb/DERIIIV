import { localize } from '@deriv-com/translations';

import type { TBotApi, TLevel } from '../BotBuilder/Engine/types';
import { ContractExecutor, TExecutorEnd, TExecutorOptions } from '../Voltrex/voltrex-executor';
import { waitTurn } from '../Voltrex/voltrex-pacer';
import { buildProposal, digitLabel, TContractChoice } from '../Voltrex/voltrex-products';

import type { TContractType } from './bulk-utils';
import { getMode, MAX_OPEN_CONTRACTS, round2, TLiveMode, TLiveTransaction, validateLiveOrder } from './live-bulk-logic';

/**
 * Places the contracts of the live Bulk Trader and follows each one to its end. One click asks for `count` contracts of
 * the same kind. Each is its own contract with its own price quote and purchase, run by the same `ContractExecutor` the
 * Voltrex page uses, so these protections apply to every one:
 *   - the quoted price may not be above the stake (otherwise nothing is bought),
 *   - nothing is bought if the quote or the purchase confirmation does not arrive in time,
 *   - a contract that stops reporting is asked about again, then reported as possibly still open.
 *
 * The Capital FX adapter supplies a Supabase-controlled simulated executor: it uses Deriv public ticks as market data,
 * but never sends a Deriv buy request. The class spaces requests out, caps concurrent placements, and can stop rows
 * that have not started. The `is_virtual` option is retained for compatibility and represents platform authorization.
 */

export type TLiveOrder = {
    symbol: string;
    symbol_name: string;
    mode: TLiveMode;
    contract_type: TContractType;
    /** The digit prediction. Left out for Even/Odd. */
    barrier?: number;
    /** Contract length in ticks. */
    duration: number;
    /** Stake of each contract. */
    stake: number;
    /** How many contracts this click buys. */
    count: number;
    /** Decimals the market quotes, so a spot ending in 0 keeps its last digit. */
    pip_size?: number;
};

export type TJournalEntry = { time: number; level: TLevel; message: string };

export type TLiveSnapshot = {
    /** Newest first. */
    transactions: TLiveTransaction[];
    /** Oldest first. */
    journal: TJournalEntry[];
    placing: number;
    open: number;
    halted: boolean;
};

export type TExecutorLike = { start: () => void; cancel: () => boolean };

export type TLiveBulkOptions = {
    api: TBotApi;
    currency: string;
    is_virtual: boolean;
    getBalance: () => number;
    onChange: (snapshot: TLiveSnapshot) => void;
    createExecutor?: (options: TExecutorOptions) => TExecutorLike;
    /** Resolves when it is this request's turn. Defaults to the platform's request pacer. */
    waitForTurn?: () => Promise<void>;
    now?: () => number;
};

export type TPlaceResult = { ok: true; count: number } | { ok: false; reason: string };

const MAX_ROWS_KEPT = 300;
const MAX_JOURNAL_KEPT = 200;

const formatSpot = (value: string, pip_size?: number) =>
    value && pip_size !== undefined && Number.isFinite(Number(value)) ? Number(value).toFixed(pip_size) : value;

export class LiveBulkTrader {
    private transactions: TLiveTransaction[] = [];
    private journal: TJournalEntry[] = [];
    private executors = new Map<number, TExecutorLike>();
    private next_id = 1;
    private halted = false;
    private disposed = false;
    /** Bumped by every stop, so a batch that was still being placed notices and gives up. */
    private generation = 0;

    private readonly options: TLiveBulkOptions;

    constructor(options: TLiveBulkOptions) {
        this.options = options;
    }

    private now = () => (this.options.now ? this.options.now() : Date.now());

    getSnapshot = (): TLiveSnapshot => ({
        transactions: this.transactions.map(transaction => ({ ...transaction })),
        journal: [...this.journal],
        placing: this.transactions.filter(transaction => transaction.status === 'placing').length,
        open: this.transactions.filter(transaction => transaction.status === 'open').length,
        halted: this.halted,
    });

    private emit() {
        if (!this.disposed) this.options.onChange(this.getSnapshot());
    }

    private write(level: TLevel, message: string) {
        this.journal = [...this.journal.slice(-(MAX_JOURNAL_KEPT - 1)), { time: this.now(), level, message }];
    }

    private update(id: number, change: Partial<TLiveTransaction>) {
        this.transactions = this.transactions.map(transaction =>
            transaction.id === id ? { ...transaction, ...change } : transaction
        );
    }

    private find(id: number) {
        return this.transactions.find(transaction => transaction.id === id);
    }

    /** Checks the order, then starts buying its contracts one after another. Returns why it was refused, if it was. */
    place(order: TLiveOrder): TPlaceResult {
        const refuse = (reason: string): TPlaceResult => {
            this.write('error', reason);
            this.emit();
            return { ok: false, reason };
        };
        if (this.disposed) return { ok: false, reason: localize('The trader was closed.') };
        if (!this.options.is_virtual) {
            return refuse(localize('Bulk trading requires an active Capital FX account session.'));
        }
        if (this.halted) return refuse(localize('Trading is stopped. Press Resume to place trades again.'));

        const waiting = this.transactions.filter(transaction => transaction.status === 'placing');
        const running = this.transactions.filter(transaction => transaction.status === 'open');
        if (waiting.length + running.length + order.count > MAX_OPEN_CONTRACTS) {
            return refuse(
                localize('Too many contracts are open or being placed. Wait for some to finish (limit {{max}}).', {
                    max: MAX_OPEN_CONTRACTS,
                })
            );
        }
        // contracts that are bought have already left the balance; the ones still being placed have not
        const reserved = waiting.reduce((total, transaction) => total + transaction.stake, 0);
        const problem = validateLiveOrder({
            mode: order.mode,
            contract_type: order.contract_type,
            barrier: order.barrier ?? NaN,
            duration: order.duration,
            stake: order.stake,
            count: order.count,
            available: this.options.getBalance() - reserved,
        });
        if (problem) return refuse(problem);

        const side = getMode(order.mode).sides.find(item => item.contract_type === order.contract_type);
        const label = digitLabel(order.contract_type, order.barrier === undefined ? undefined : String(order.barrier));
        const rows: TLiveTransaction[] = Array.from({ length: order.count }, () => {
            const row: TLiveTransaction = {
                id: this.next_id,
                contract_type: order.contract_type,
                label: side && order.barrier === undefined ? side.label : label,
                symbol: order.symbol,
                symbol_name: order.symbol_name,
                status: 'placing',
                opened_at: this.now(),
                stake: order.stake,
            };
            this.next_id += 1;
            return row;
        });
        // the rows count against the limits from now, before the first network call, so two quick clicks cannot both pass
        this.transactions = [...[...rows].reverse(), ...this.transactions].slice(0, MAX_ROWS_KEPT);
        this.write(
            'info',
            localize('Placing {{count}} x {{label}} on {{market}}, stake {{stake}} each ({{ticks}} ticks).', {
                count: order.count,
                label: rows[0].label,
                market: order.symbol_name,
                stake: order.stake,
                ticks: order.duration,
            })
        );
        this.emit();
        this.launch(rows, order, this.generation);
        return { ok: true, count: order.count };
    }

    /** Buys the rows one at a time, a short gap apart. A stop while this runs cancels the ones not yet started. */
    private async launch(rows: TLiveTransaction[], order: TLiveOrder, generation: number) {
        const waitForTurn = this.options.waitForTurn ?? waitTurn;
        for (let index = 0; index < rows.length; index += 1) {
            const row = rows[index];
            try {
                // eslint-disable-next-line no-await-in-loop
                await waitForTurn();
            } catch {
                // a failed wait only means no spacing; the purchase itself still has its own checks
            }
            if (this.disposed) return;
            if (generation !== this.generation) {
                this.cancelRows(rows.slice(index));
                return;
            }
            this.startOne(row, order);
        }
    }

    private cancelRows(rows: TLiveTransaction[]) {
        rows.forEach(row => {
            if (this.find(row.id)?.status === 'placing' && !this.executors.has(row.id)) {
                this.update(row.id, { status: 'failed' });
            }
        });
        this.emit();
    }

    private startOne(row: TLiveTransaction, order: TLiveOrder) {
        const { api, currency, createExecutor } = this.options;
        const choice: TContractChoice = {
            product: order.mode,
            contract_type: row.contract_type,
            label: row.label,
            duration: order.duration,
            duration_unit: 't',
            ...(order.barrier !== undefined && { barrier: String(order.barrier) }),
        };
        const executor_options: TExecutorOptions = {
            api,
            request: buildProposal(choice, { symbol: order.symbol, stake: order.stake, currency }),
            // a quote above the stake is refused, so a contract can never cost more than the stake chosen
            max_price: order.stake,
            onLog: (level, message) => {
                this.write(level, `${row.label}: ${message}`);
                this.emit();
            },
            onBought: info => this.onBought(row.id, info),
            onEnd: end => this.onEnd(row.id, end, order.pip_size),
            onProgress: info => this.onProgress(row.id, info.entry_spot, order.pip_size),
        };
        const executor = createExecutor ? createExecutor(executor_options) : new ContractExecutor(executor_options);
        this.executors.set(row.id, executor);
        executor.start();
    }

    private onBought(id: number, info: { contract_id: number; buy_price: number; payout: number; is_simulated?: boolean }) {
        const row = this.find(id);
        if (!row) return;
        // a purchase that is confirmed after the row was given up on is still a real contract
        if (row.status === 'failed')
            this.write('warn', localize('{{label}}: the purchase went through after all.', { label: row.label }));
        this.update(id, {
            status: 'open',
            contract_id: info.contract_id,
            is_simulated: info.is_simulated,
            buy_price: info.buy_price,
            payout: info.payout || undefined,
        });
        this.emit();
    }

    /** Shows the entry spot as soon as the contract has one, without waiting for it to end. */
    private onProgress(id: number, entry_spot: string, pip_size?: number) {
        const formatted = formatSpot(entry_spot, pip_size);
        if (!formatted || this.find(id)?.entry_spot === formatted) return;
        this.update(id, { entry_spot: formatted });
        this.emit();
    }

    private onEnd(id: number, end: TExecutorEnd, pip_size?: number) {
        this.executors.delete(id);
        const row = this.find(id);
        if (!row) return;
        if (end.kind === 'closed') {
            const profit = round2(end.profit);
            this.update(id, {
                status: profit > 0 ? 'won' : 'lost',
                profit,
                // a closing reply without an entry spot must not wipe the one already shown
                entry_spot: formatSpot(end.entry_spot, pip_size) || row.entry_spot,
                exit_spot: formatSpot(end.exit_spot, pip_size),
                contract_id: end.contract_id,
            });
            this.write(
                profit > 0 ? 'success' : 'warn',
                localize('{{label}}: {{result}}, {{profit}}.', {
                    label: row.label,
                    result: profit > 0 ? localize('won') : localize('lost'),
                    profit: `${profit > 0 ? '+' : ''}${profit.toFixed(2)}`,
                })
            );
        } else if (end.kind === 'lost_contact') {
            // the contract may still be open on the server, so it keeps counting as open
            this.update(id, { status: 'open', contract_id: end.contract_id });
            this.write('error', `${row.label}: ${end.reason}`);
        } else {
            this.update(id, { status: 'failed' });
            this.write('error', `${row.label}: ${end.reason}`);
        }
        this.emit();
    }

    /** Stops placing: contracts not yet bought are cancelled, bought ones are followed to their end. */
    stop() {
        if (this.disposed) return;
        this.halted = true;
        this.generation += 1;
        this.write('warn', localize('STOP: no more contracts will be bought. Open contracts keep running.'));
        this.executors.forEach(executor => executor.cancel());
        this.emit();
    }

    resume() {
        if (this.disposed || !this.halted) return;
        this.halted = false;
        this.write('info', localize('Trading is allowed again.'));
        this.emit();
    }

    /** Clears the finished contracts from the list and totals. Contracts that are still running stay. */
    reset() {
        this.transactions = this.transactions.filter(
            transaction => transaction.status === 'placing' || transaction.status === 'open'
        );
        this.emit();
    }

    /** Called when the page closes or the account changes: nothing new is placed and unbought contracts are cancelled. */
    dispose() {
        this.disposed = true;
        this.generation += 1;
        this.executors.forEach(executor => executor.cancel());
    }
}
