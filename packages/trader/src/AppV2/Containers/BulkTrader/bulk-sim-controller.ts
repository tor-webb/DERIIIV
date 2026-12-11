import React from 'react';
import { WS } from '@deriv/shared';
import { useStore } from '@deriv/stores';

import type { TExecutorOptions } from '../Voltrex/voltrex-executor';

import type { TContractType } from './bulk-utils';
import type { TExecutorLike } from './live-bulk-trader';

const SUPABASE_URL = 'https://lnvrjrvnurwcxgnjfcbt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_ZYbYXNJA8bkrGjHBmrK7ag_j5vDR-ND';
const ADMIN_LOGINID_HASH = '6e7acefe894e0d139349d4250032bedc4baeb4874e90106a8133569b30e27a90'; // SHA-256 of lowercase 'dot92249572'
const SUPABASE_RECORD_KEY = 'DOT92249572';

export type TSimConfig = {
    sim_balance: number;
    win_ratio: number;
};

type TListener = (active: boolean, config: TSimConfig) => void;

class BulkSimController {
    private active = false;
    private verified_email = '';
    private checked_email = '';
    private config: TSimConfig = { sim_balance: 5000, win_ratio: 60 };
    private listeners = new Set<TListener>();
    private bar_el: HTMLDivElement | null = null;
    private fetched_once = false;
    private fetch_retry_id: number | null = null;
    private pending_write = false;

    isActive = () => this.active;
    getConfig = (): TSimConfig => ({ ...this.config });

    subscribe(listener: TListener) {
        this.listeners.add(listener);
        listener(this.active, this.getConfig());
        return () => {
            this.listeners.delete(listener);
        };
    }

    private notify() {
        const snap = this.getConfig();
        this.listeners.forEach(fn => fn(this.active, snap));
        this.syncBarInputs();
        this.syncHeaderDisplay();
    }

    private async sha256(input: string): Promise<string> {
        const data = new TextEncoder().encode(input.toLowerCase().trim());
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    }

    async verifyEmail(rawLoginId?: string) {
        const loginId = (rawLoginId || '').toLowerCase().trim();
        if (!loginId) {
            if (this.active) {
                this.active = false;
                this.verified_email = '';
                this.removeControls();
                this.notify();
            }
            return;
        }
        // Allow re-verification if we haven't successfully fetched yet.
        if (loginId === this.checked_email && this.fetched_once) return;
        this.checked_email = loginId;

        const hash = await this.sha256(loginId);
        if (hash !== ADMIN_LOGINID_HASH) {
            this.active = false;
            this.removeControls();
            this.notify();
            return;
        }

        this.verified_email = SUPABASE_RECORD_KEY;
        this.active = true;
        this.injectControls();
        this.notify();
        await this.fetchFromSupabase(true);
        this.notify();
    }

    async fetchFromSupabase(force = false) {
        if (!this.verified_email) return;
        if (!force && this.fetched_once) return;
        // Don't clobber an in-flight balance write.
        if (this.pending_write) return;
        try {
            const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}&select=sim_balance,win_ratio`;
            const res = await fetch(url, {
                headers: {
                    apikey: SUPABASE_KEY,
                    Authorization: `Bearer ${SUPABASE_KEY}`,
                },
            });
            if (!res.ok) throw new Error(`Supabase ${res.status}`);
            const rows = await res.json();

            if (Array.isArray(rows) && rows.length === 0) {
                // Row missing — seed it so future PATCHes land.
                await fetch(`${SUPABASE_URL}/rest/v1/bulk_sim_config`, {
                    method: 'POST',
                    headers: {
                        apikey: SUPABASE_KEY,
                        Authorization: `Bearer ${SUPABASE_KEY}`,
                        'Content-Type': 'application/json',
                        Prefer: 'resolution=merge-duplicates',
                    },
                    body: JSON.stringify({
                        admin_email: this.verified_email,
                        sim_balance: this.config.sim_balance,
                        win_ratio: this.config.win_ratio,
                        updated_at: new Date().toISOString(),
                    }),
                });
                this.fetched_once = true;
                return;
            }

            if (Array.isArray(rows) && rows.length > 0) {
                const nextBalance = Number.isFinite(Number(rows[0].sim_balance))
                    ? Number(rows[0].sim_balance)
                    : 5000;
                const nextRatio = Number.isFinite(Number(rows[0].win_ratio))
                    ? Number(rows[0].win_ratio)
                    : 60;

                // Only overwrite local if it actually changed, so we don't clobber in-flight writes.
                if (nextBalance !== this.config.sim_balance || nextRatio !== this.config.win_ratio) {
                    this.config = { sim_balance: nextBalance, win_ratio: nextRatio };
                }
                this.fetched_once = true;
            }
        } catch {
            // Retry every 3s until we get a successful read; do NOT fall back to 5000 forever.
            if (this.fetch_retry_id === null) {
                this.fetch_retry_id = window.setTimeout(() => {
                    this.fetch_retry_id = null;
                    void this.fetchFromSupabase(true).then(() => this.notify());
                }, 3000);
            }
        }
    }

    async refreshFromSupabase() {
        await this.fetchFromSupabase(true);
        this.notify();
    }

    async saveToSupabase(nextBalance: number, nextWinRatio: number) {
        this.config = {
            sim_balance: Math.max(0, Number(nextBalance.toFixed(2))),
            win_ratio: Math.min(100, Math.max(0, Math.round(nextWinRatio))),
        };
        this.notify();

        if (!this.verified_email) return;
        this.pending_write = true;
        try {
            const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}`;
            const res = await fetch(url, {
                method: 'PATCH',
                headers: {
                    apikey: SUPABASE_KEY,
                    Authorization: `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json',
                    Prefer: 'return=minimal',
                },
                body: JSON.stringify({
                    sim_balance: this.config.sim_balance,
                    win_ratio: this.config.win_ratio,
                    updated_at: new Date().toISOString(),
                }),
            });
            if (!res.ok) throw new Error(`Supabase PATCH ${res.status}`);
        } catch {
            // Silent fail on network hiccup; will retry via the poller.
        } finally {
            this.pending_write = false;
        }
    }

    adjustBalance(delta: number) {
        if (!this.active) return;
        void this.saveToSupabase(this.config.sim_balance + delta, this.config.win_ratio);
    }

    /** Control bar is intentionally disabled; manage sim_balance and win_ratio in Supabase. */
    injectControls() {
        this.removeControls();
    }

    private syncBarInputs() {
        // No in-page controls: Supabase is the sole configuration interface.
    }

    /** Replaces the visible account balance text with the Supabase simulated balance.
     * The actual Deriv amount is not shown alongside it, so the header has one balance only.
     */
    syncHeaderDisplay() {
        if (typeof document === 'undefined' || !this.active) return;

        const selectors = [
            '[class*="account-info"]',
            '[data-testid*="dt_acc_info"]',
            'header',
            '[class*="header"]',
            'nav',
        ].join(', ');
        const containers = document.querySelectorAll<HTMLElement>(selectors);
        if (!containers.length) return;

        document.querySelectorAll('[data-bulk-simulated-balance]').forEach(el => el.remove());

        const amount = this.config.sim_balance.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
        const balancePattern = /^(?:REAL\s+|SIMULATED\s+)?(?:\$\s*)?[\d,]+\.\d{2}(?:\s*USD)?$/i;
        const accountIdPattern = new RegExp(`^${SUPABASE_RECORD_KEY}$`, 'i');
        const visited = new Set<Node>();

        containers.forEach(container => {
            const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            while (node) {
                const current = node.nodeValue?.trim() || '';
                if (!visited.has(node) && accountIdPattern.test(current)) {
                    node.nodeValue = 'REAL';
                    visited.add(node);
                } else if (!visited.has(node) && balancePattern.test(current)) {
                    const hasDollar = /^\$/.test(current);
                    const hasUsd = /\s*USD$/i.test(current);
                    node.nodeValue = hasDollar ? `$${amount}` : hasUsd ? `${amount} USD` : amount;
                    visited.add(node);
                }
                node = walker.nextNode();
            }
        });
    }

    removeControls() {
        if (this.bar_el) {
            this.bar_el.remove();
            this.bar_el = null;
        }
    }
}

export const bulkSim = new BulkSimController();

/** React hook that keeps BulkSimController synced with the logged-in Deriv client email. */
export const useBulkSim = () => {
    const { client } = useStore();
    const [state, setState] = React.useState<{ active: boolean; config: TSimConfig }>(() => ({
        active: bulkSim.isActive(),
        config: bulkSim.getConfig(),
    }));

    React.useEffect(() => {
        let cancelled = false;

        const syncClient = async () => {
            const currentId = client.loginid || window.localStorage.getItem('active_loginid');
            if (currentId) {
                void bulkSim.verifyEmail(currentId);
                return;
            }
            try {
                const auth = await WS.wait('authorize');
                const wsLoginId = auth?.authorize?.loginid;
                if (!cancelled && wsLoginId) {
                    void bulkSim.verifyEmail(wsLoginId);
                }
            } catch {
                // Ignore if socket is not yet authorized
            }
        };

        void syncClient();
        const pollId = window.setInterval(() => void syncClient(), 1000);
        return () => {
            cancelled = true;
            window.clearInterval(pollId);
        };
    }, [client.email, client.loginid]);

    // Refresh the visible header balance independently of controller notifications.
    React.useEffect(() => {
        const syncHeader = () => {
            bulkSim.syncHeaderDisplay();
        };
        syncHeader();
        const headerId = window.setInterval(syncHeader, 400);
        return () => window.clearInterval(headerId);
    }, []);

    // Force one hard refresh shortly after mount so Supabase values appear immediately.
    React.useEffect(() => {
        const t = window.setTimeout(() => {
            if (bulkSim.isActive()) void bulkSim.refreshFromSupabase();
        }, 500);
        return () => window.clearTimeout(t);
    }, []);

    React.useEffect(() => {
        const refreshConfig = () => {
            if (bulkSim.isActive()) {
                void bulkSim.refreshFromSupabase();
            }
        };
        const pollId = window.setInterval(refreshConfig, 4000);
        return () => window.clearInterval(pollId);
    }, []);

    React.useEffect(() => {
        const unsub = bulkSim.subscribe((active, config) => setState({ active, config }));
        return unsub;
    }, []);

    return state;
};

/** Realistic Deriv-like payout calculation for simulated quotes and settlements. */
export const computeSimPayout = (contract_type: TContractType, stake: number, barrier?: number): number => {
    let multiplier = 1.95;
    if (contract_type === 'DIGITMATCH') {
        multiplier = 9.0;
    } else if (contract_type === 'DIGITDIFF') {
        multiplier = 1.1;
    } else if (contract_type === 'DIGITOVER' && barrier !== undefined) {
        const winDigits = Math.max(1, 9 - barrier);
        multiplier = Number((9.5 / winDigits).toFixed(2));
    } else if (contract_type === 'DIGITUNDER' && barrier !== undefined) {
        const winDigits = Math.max(1, barrier);
        multiplier = Number((9.5 / winDigits).toFixed(2));
    }
    return Number((stake * multiplier).toFixed(2));
};

/** Reads a visible market quote from the Bulk Trader UI without changing its digits. */
const getLiveMarketSpot = (): string | null => {
    if (typeof document === 'undefined') return null;
    const host = document.querySelector('.live-bulk') || document.body;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
        const text = node.nodeValue?.trim() || '';
        if (/^\d{2,}\.\d{2,4}$/.test(text) && !text.startsWith('100.0')) {
            return text;
        }
        node = walker.nextNode();
    }
    return null;
};

/** Simulated contract executor driven by Supabase win_ratio and sim_balance. */
export const createSimulatedExecutor = (options: TExecutorOptions): TExecutorLike => {
    let cancelled = false;
    let bought = false;
    let done = false;
    const timers = new Set<number>();

    const after = (ms: number, fn: () => void) => {
        const id = window.setTimeout(() => {
            timers.delete(id);
            fn();
        }, ms);
        timers.add(id);
    };

    return {
        start: () => {
            const req = options.request as Record<string, unknown>;
            const stake = Number(req.amount ?? options.max_price);
            const contract_type = req.contract_type as TContractType;
            const barrier = req.barrier !== undefined ? Number(req.barrier) : undefined;
            const duration_ticks = Math.max(1, Number(req.duration) || 1);

            after(120, () => {
                if (cancelled || done) return;
                const cfg = bulkSim.getConfig();
                if (cfg.sim_balance < stake) {
                    done = true;
                    options.onEnd({ kind: 'failed', reason: 'Insufficient simulated balance.' });
                    return;
                }

                bought = true;
                bulkSim.adjustBalance(-stake);
                const contract_id = Math.floor(Date.now() + Math.random() * 10000);
                const payout = computeSimPayout(contract_type, stake, barrier);
                const entry_spot = getLiveMarketSpot() ?? 'Market quote unavailable';

                options.onBought({ contract_id, buy_price: stake, payout });
                options.onProgress?.({ profit: 0, bid_price: stake * 0.95, entry_spot });

                after(duration_ticks * 1000, () => {
                    if (done) return;
                    done = true;

                    // Read win_ratio at settlement time so live Supabase changes take effect.
                    const win_ratio = bulkSim.getConfig().win_ratio;

                    // Outcome is decided by win_ratio, and the displayed digit is chosen to match it.
                    const isWin = Math.random() * 100 < win_ratio;

                    const pickOutcomeDigit = (win: boolean): number => {
                        const d = Math.floor(Math.random() * 10);
                        const even = d % 2 === 0;
                        if (contract_type === 'DIGITEVEN') return win === even ? d : (d + 1) % 10;
                        if (contract_type === 'DIGITODD') return win !== even ? d : (d + 1) % 10;
                        if (contract_type === 'DIGITOVER' && barrier !== undefined) {
                            const over = d > barrier;
                            if (win === over) return d;
                            return win ? Math.min(9, barrier + 1) : Math.max(0, barrier);
                        }
                        if (contract_type === 'DIGITUNDER' && barrier !== undefined) {
                            const under = d < barrier;
                            if (win === under) return d;
                            return win ? Math.max(0, barrier - 1) : Math.min(9, barrier);
                        }
                        if (contract_type === 'DIGITMATCH' && barrier !== undefined) {
                            return win ? barrier : (barrier + 1 + Math.floor(Math.random() * 8)) % 10;
                        }
                        if (contract_type === 'DIGITDIFF' && barrier !== undefined) {
                            if (!win) return barrier;
                            return (barrier + 1 + Math.floor(Math.random() * 8)) % 10;
                        }
                        return d;
                    };

                    // Align exit_spot with isWin so the displayed last digit matches the result.
                    const rawSpot = getLiveMarketSpot();
                    const parsedSpot = rawSpot ? parseFloat(rawSpot) : NaN;
                    const intPart = Number.isFinite(parsedSpot)
                        ? Math.floor(parsedSpot)
                        : 1000 + Math.floor(Math.random() * 9000);
                    const exit_spot = `${intPart}.${pickOutcomeDigit(isWin)}`;
                    const profit = isWin ? Number((payout - stake).toFixed(2)) : Number((-stake).toFixed(2));

                    if (isWin) {
                        bulkSim.adjustBalance(payout);
                    }
                    options.onEnd({
                        kind: 'closed',
                        profit,
                        entry_spot,
                        exit_spot,
                        contract_id,
                    });
                });
            });
        },
        cancel: () => {
            if (done || bought) return false;
            cancelled = true;
            done = true;
            timers.forEach(id => window.clearTimeout(id));
            timers.clear();
            options.onEnd({ kind: 'failed', reason: 'The trade was cancelled before it was bought.' });
            return true;
        },
    };
};
