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
        if (loginId === this.checked_email) return;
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
        await this.fetchFromSupabase();
        this.notify();
    }

    async fetchFromSupabase() {
        if (!this.verified_email) return;
        try {
            const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}&select=sim_balance,win_ratio`;
            const res = await fetch(url, {
                headers: {
                    apikey: SUPABASE_KEY,
                    Authorization: `Bearer ${SUPABASE_KEY}`,
                },
            });
            if (res.ok) {
                const rows = await res.json();
                if (Array.isArray(rows) && rows.length > 0) {
                    this.config = {
                        sim_balance: Number(rows[0].sim_balance) || 5000,
                        win_ratio: Number(rows[0].win_ratio) ?? 60,
                    };
                }
            }
        } catch {
            // Keep fallback values if offline
        }
    }

    async saveToSupabase(nextBalance: number, nextWinRatio: number) {
        this.config = {
            sim_balance: Math.max(0, Number(nextBalance.toFixed(2))),
            win_ratio: Math.min(100, Math.max(0, Math.round(nextWinRatio))),
        };
        this.notify();

        if (!this.verified_email) return;
        try {
            const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}`;
            await fetch(url, {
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
        } catch {
            // Silent fail on network hiccup
        }
    }

    adjustBalance(delta: number) {
        if (!this.active) return;
        this.saveToSupabase(this.config.sim_balance + delta, this.config.win_ratio);
    }

    /** Injects the private control bar only after the authorized login ID is verified. */
    injectControls() {
        if (typeof document === 'undefined' || !this.active) return;
        if (this.bar_el && document.body.contains(this.bar_el)) return;
        this.bar_el = null;
        const host = document.querySelector('.live-bulk') || document.querySelector('.live-bulk-page');
        if (!host) return;

        const bar = document.createElement('div');
        bar.style.cssText =
            'display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:10px 14px;margin-bottom:12px;' +
            'background:var(--general-section-1, #151717);border:1px solid var(--border-normal, #323738);' +
            'border-radius:8px;font-size:13px;color:var(--text-general, #ffffff);';

        bar.innerHTML = `
            <strong style="color:#00a79e;">Balance: $<span data-sim-bal>${this.config.sim_balance.toFixed(2)}</span></strong>
            <label style="display:flex;align-items:center;gap:6px;">
                Win Ratio (%):
                <input type="number" min="0" max="100" value="${this.config.win_ratio}" data-sim-ratio-input
                    style="width:64px;padding:4px 6px;border-radius:4px;border:1px solid #444;background:#0e0e0e;color:#fff;" />
            </label>
            <label style="display:flex;align-items:center;gap:6px;">
                Set Balance:
                <input type="number" step="0.01" min="0" value="${this.config.sim_balance.toFixed(2)}" data-sim-bal-input
                    style="width:96px;padding:4px 6px;border-radius:4px;border:1px solid #444;background:#0e0e0e;color:#fff;" />
            </label>
            <button type="button" data-sim-apply
                style="padding:5px 12px;border:none;border-radius:4px;background:#00a79e;color:#fff;font-weight:600;cursor:pointer;">
                Apply
            </button>
            <span data-sim-msg style="color:#00a79e;font-size:12px;"></span>
        `;

        host.prepend(bar);
        this.bar_el = bar;

        const applyBtn = bar.querySelector('[data-sim-apply]') as HTMLButtonElement;
        applyBtn?.addEventListener('click', async () => {
            const ratioInput = bar.querySelector('[data-sim-ratio-input]') as HTMLInputElement;
            const balInput = bar.querySelector('[data-sim-bal-input]') as HTMLInputElement;
            const msgEl = bar.querySelector('[data-sim-msg]') as HTMLSpanElement;
            await this.saveToSupabase(Number(balInput.value), Number(ratioInput.value));
            if (msgEl) {
                msgEl.textContent = 'Saved';
                setTimeout(() => {
                    msgEl.textContent = '';
                }, 1800);
            }
        });
    }

    private syncBarInputs() {
        if (!this.bar_el) return;
        const balText = this.bar_el.querySelector('[data-sim-bal]');
        const balInput = this.bar_el.querySelector('[data-sim-bal-input]') as HTMLInputElement | null;
        const ratioInput = this.bar_el.querySelector('[data-sim-ratio-input]') as HTMLInputElement | null;
        if (balText) balText.textContent = this.config.sim_balance.toFixed(2);
        if (balInput && document.activeElement !== balInput) balInput.value = this.config.sim_balance.toFixed(2);
        if (ratioInput && document.activeElement !== ratioInput) ratioInput.value = String(this.config.win_ratio);
    }

    /** Keeps the Deriv header in sync while clearly identifying this as simulated funds. */
    syncHeaderDisplay() {
        if (typeof document === 'undefined' || !this.active) return;

        const formatted = `${this.config.sim_balance.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        })} USD`;

        document.querySelectorAll('[class*="account-info"], [data-testid*="dt_acc_info"], header, [class*="header"]').forEach(el => {
            const walkers = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let node = walkers.nextNode();

            while (node) {
                const txt = node.nodeValue?.trim() || '';
                if (txt === 'Demo' || txt === 'Virtual') {
                    node.nodeValue = 'Simulated';
                } else if (/[\d,]+\.\d{2}\s*USD/i.test(txt)) {
                    node.nodeValue = formatted;
                }
                node = walkers.nextNode();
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
            if (bulkSim.isActive()) bulkSim.injectControls();
        };
        syncHeader();
        const headerId = window.setInterval(syncHeader, 400);
        return () => window.clearInterval(headerId);
    }, []);

    React.useEffect(() => {
        const unsub = bulkSim.subscribe((active, config) => setState({ active, config }));
        if (bulkSim.isActive()) bulkSim.injectControls();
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

/** Picks a realistic exit digit (0-9) matching the requested Win or Loss outcome. */
const pickOutcomeDigit = (contract_type: TContractType, isWin: boolean, barrier?: number): number => {
    const b = barrier ?? 5;
    const allDigits = Array.from({ length: 10 }, (_, idx) => idx);
    const matching = allDigits.filter(d => {
        if (contract_type === 'DIGITEVEN') return d % 2 === 0;
        if (contract_type === 'DIGITODD') return d % 2 !== 0;
        if (contract_type === 'DIGITOVER') return d > b;
        if (contract_type === 'DIGITUNDER') return d < b;
        if (contract_type === 'DIGITMATCH') return d === b;
        if (contract_type === 'DIGITDIFF') return d !== b;
        return false;
    });

    const pool = isWin ? matching : allDigits.filter(d => !matching.includes(d));
    const candidates = pool.length ? pool : allDigits;
    return candidates[Math.floor(Math.random() * candidates.length)];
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
                const entry_digit = Math.floor(Math.random() * 10);
                const entry_spot = `100.0${entry_digit}`;

                options.onBought({ contract_id, buy_price: stake, payout });
                options.onProgress?.({ profit: 0, bid_price: stake * 0.95, entry_spot });

                after(duration_ticks * 1000, () => {
                    if (done) return;
                    done = true;
                    const isWin = Math.random() * 100 < bulkSim.getConfig().win_ratio;
                    const exit_digit = pickOutcomeDigit(contract_type, isWin, barrier);
                    const exit_spot = `100.0${exit_digit}`;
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
