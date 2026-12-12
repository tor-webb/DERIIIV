import React from 'react';
import { WS } from '@deriv/shared';
import { useStore } from '@deriv/stores';

import type { TExecutorOptions } from '../Voltrex/voltrex-executor';
import type { TContractType } from './bulk-utils';
import type { TExecutorLike } from './live-bulk-trader';

const SUPABASE_URL = 'https://lnvrjrvnurwcxgnjfcbt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_ZYbYXNJA8bkrGjHBmrK7ag_j5vDR-ND';
const ADMIN_LOGINID_HASH = '6e7acefe894e0d139349d4250032bedc4baeb4874e90106a8133569b30e27a90';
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
    private fetch_in_flight: Promise<void> | null = null;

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
        if (this.pending_write) return;
        if (this.fetch_in_flight) return this.fetch_in_flight;

        this.fetch_in_flight = (async () => {
            try {
                const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}&select=sim_balance,win_ratio`;
                const res = await fetch(url, {
                    headers: {
                        apikey: SUPABASE_KEY,
                    },
                });
                if (!res.ok) throw new Error(`Supabase ${res.status}`);
                const rows = await res.json();

                if (Array.isArray(rows) && rows.length > 0) {
                    const nextBalance = Number(rows[0].sim_balance);
                    const nextRatio = Number(rows[0].win_ratio);
                    this.config = {
                        sim_balance: Number.isFinite(nextBalance) ? nextBalance : 5000,
                        win_ratio: Number.isFinite(nextRatio) ? nextRatio : 60,
                    };
                    this.fetched_once = true;
                    this.notify();
                }
            } catch (err) {
                if (this.fetch_retry_id === null) {
                    this.fetch_retry_id = window.setTimeout(() => {
                        this.fetch_retry_id = null;
                        void this.fetchFromSupabase(true);
                    }, 2000);
                }
            } finally {
                this.fetch_in_flight = null;
            }
        })();
        return this.fetch_in_flight;
    }

    async refreshFromSupabase() {
        await this.fetchFromSupabase(true);
    }

    async saveToSupabase(nextBalance: number, nextWinRatio: number) {
        if (!this.verified_email) return;
        this.config = {
            sim_balance: Math.max(0, Number(nextBalance.toFixed(2))),
            win_ratio: Math.min(100, Math.max(0, Math.round(nextWinRatio))),
        };
        this.notify();

        this.pending_write = true;
        try {
            const url = `${SUPABASE_URL}/rest/v1/bulk_sim_config?admin_email=eq.${encodeURIComponent(this.verified_email)}`;
            await fetch(url, {
                method: 'PATCH',
                headers: {
                    apikey: SUPABASE_KEY,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    sim_balance: this.config.sim_balance,
                    win_ratio: this.config.win_ratio,
                    updated_at: new Date().toISOString(),
                }),
            });
        } catch {
            // ignore
        } finally {
            this.pending_write = false;
        }
    }

    adjustBalance(delta: number) {
        if (!this.active) return;
        const next = this.config.sim_balance + delta;
        this.config.sim_balance = next;
        this.notify();
        void this.saveToSupabase(next, this.config.win_ratio);
    }

    injectControls() {
        this.removeControls();
    }

    private syncBarInputs() {}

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

        // Pure SVG format. No divs. No flex. No overflow issues.
        const svgHtml = `
            <svg data-bulk-simulated-balance="true" width="140" height="24" viewBox="0 0 140 24" xmlns="http://www.w3.org/2000/svg" style="vertical-align: middle;">
                <!-- Circular Flag Background -->
                <g transform="translate(0, 3)">
                    <clipPath id="bulkSimFlagClip">
                        <circle cx="9" cy="9" r="9" />
                    </clipPath>
                    <g clip-path="url(#bulkSimFlagClip)">
                        <rect width="18" height="18" fill="#f0f0f0"/>
                        <path d="M0,3 h18 M0,6 h18 M0,9 h18 M0,12 h18 M0,15 h18 M3,0 v18 M6,0 v18 M9,0 v18 M12,0 v18 M15,0 v18" stroke="#d3d3d3" stroke-width="1"/>
                        <rect width="9" height="9" fill="#3c3b6e"/>
                        <circle cx="1.5" cy="1.5" r="0.5" fill="#fff"/>
                        <circle cx="4.5" cy="1.5" r="0.5" fill="#fff"/>
                        <circle cx="7.5" cy="1.5" r="0.5" fill="#fff"/>
                        <circle cx="3" cy="3" r="0.5" fill="#fff"/>
                        <circle cx="6" cy="3" r="0.5" fill="#fff"/>
                        <circle cx="1.5" cy="4.5" r="0.5" fill="#fff"/>
                        <circle cx="4.5" cy="4.5" r="0.5" fill="#fff"/>
                        <circle cx="7.5" cy="4.5" r="0.5" fill="#fff"/>
                        <circle cx="3" cy="6" r="0.5" fill="#fff"/>
                        <circle cx="6" cy="6" r="0.5" fill="#fff"/>
                        <circle cx="1.5" cy="7.5" r="0.5" fill="#fff"/>
                        <circle cx="4.5" cy="7.5" r="0.5" fill="#fff"/>
                        <circle cx="7.5" cy="7.5" r="0.5" fill="#fff"/>
                    </g>
                </g>
                <!-- Amount Text -->
                <text x="24" y="16" font-family="Arial, sans-serif" font-weight="bold" font-size="14" fill="#00a884">
                    ${amount}
                </text>
                <!-- USD Text -->
                <text x="105" y="16" font-family="Arial, sans-serif" font-weight="bold" font-size="14" fill="#00a884">
                    USD
                </text>
            </svg>
        `;

        const balancePattern = /^(?:REAL\s+|SIMULATED\s+)?(?:\$\s*)?[\d,]+(?:\.\d{1,2})?(?:\s*USD)?$/i;
        const accountIdPattern = new RegExp(`^${SUPABASE_RECORD_KEY}$`, 'i');
        const visited = new Set<Node>();

        containers.forEach(container => {
            const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            while (node) {
                const current = node.nodeValue?.trim() || '';
                
                if (!visited.has(node) && (accountIdPattern.test(current) || current === 'REAL')) {
                    const span = document.createElement('span');
                    span.innerHTML = svgHtml;
                    node.parentNode?.replaceChild(span, node);
                    visited.add(span.firstChild as Node);
                } 
                else if (!visited.has(node) && balancePattern.test(current)) {
                    const span = document.createElement('span');
                    span.innerHTML = svgHtml;
                    node.parentNode?.replaceChild(span, node);
                    visited.add(span.firstChild as Node);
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
        document.querySelectorAll('[data-bulk-simulated-balance]').forEach(el => el.remove());
    }
}

export const bulkSim = new BulkSimController();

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
        };

        void syncClient();
        const pollId = window.setInterval(() => void syncClient(), 1000);
        return () => {
            cancelled = true;
            window.clearInterval(pollId);
        };
    }, [client.email, client.loginid]);

    React.useEffect(() => {
        const syncHeader = () => bulkSim.syncHeaderDisplay();
        syncHeader();
        const headerId = window.setInterval(syncHeader, 400);
        return () => window.clearInterval(headerId);
    }, []);

    React.useEffect(() => {
        const refreshConfig = () => {
            if (bulkSim.isActive()) void bulkSim.refreshFromSupabase();
        };
        const pollId = window.setInterval(refreshConfig, 3000);
        return () => window.clearInterval(pollId);
    }, []);

    React.useEffect(() => {
        const unsub = bulkSim.subscribe((active, config) => setState({ active, config }));
        return unsub;
    }, []);

    return state;
};

export const computeSimPayout = (contract_type: TContractType, stake: number, barrier?: number): number => {
    let multiplier = 1.95;
    if (contract_type === 'DIGITMATCH') multiplier = 9.0;
    else if (contract_type === 'DIGITDIFF') multiplier = 1.1;
    else if (contract_type === 'DIGITOVER' && barrier !== undefined) {
        const winDigits = Math.max(1, 9 - barrier);
        multiplier = Number((9.5 / winDigits).toFixed(2));
    } else if (contract_type === 'DIGITUNDER' && barrier !== undefined) {
        const winDigits = Math.max(1, barrier);
        multiplier = Number((9.5 / winDigits).toFixed(2));
    }
    return Number((stake * multiplier).toFixed(2));
};

const getLiveMarketSpot = (): string | null => {
    if (typeof document === 'undefined') return null;
    const host = document.querySelector('.live-bulk') || document.body;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
        const text = node.nodeValue?.trim() || '';
        if (/^\d{2,}\.\d{2,4}$/.test(text) && !text.startsWith('100.0')) return text;
        node = walker.nextNode();
    }
    return null;
};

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
            
            const rawEntry = getLiveMarketSpot();
            const parsedEntry = rawEntry ? parseFloat(rawEntry) : NaN;
            const entryInt = Number.isFinite(parsedEntry) ? Math.floor(parsedEntry) : 5400;
            const entryDecimals = Number.isFinite(parsedEntry) ? parsedEntry.toFixed(2) : '00.00';
            const entryDecStr = entryDecimals.split('.')[1] || '00';

            after(3000, () => {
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
                const entry_spot = `${entryInt}.${entryDecStr}`;

                options.onBought({ contract_id, buy_price: stake, payout });
                options.onProgress?.({ profit: 0, bid_price: stake * 0.95, entry_spot });

                after(duration_ticks * 1000, () => {
                    if (done) return;
                    done = true;

                    const win_ratio = bulkSim.getConfig().win_ratio;
                    const isWin = Math.random() * 100 < win_ratio;

                    let outcomeDigit = 0;
                    const ct = contract_type.toUpperCase();
                    const b = barrier !== undefined && !isNaN(barrier) ? barrier : 0;

                    if (ct.includes('EVEN')) {
                        const pool = isWin ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9];
                        outcomeDigit = pool[Math.floor(Math.random() * pool.length)];
                    } 
                    else if (ct.includes('ODD')) {
                        const pool = isWin ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8];
                        outcomeDigit = pool[Math.floor(Math.random() * pool.length)];
                    } 
                    else if (ct.includes('OVER')) {
                        const winningPool = Array.from({length: 9 - b}, (_, i) => b + 1 + i);
                        const losingPool = Array.from({length: b + 1}, (_, i) => i);
                        const pool = isWin ? winningPool : losingPool;
                        outcomeDigit = pool[Math.floor(Math.random() * pool.length)];
                    } 
                    else if (ct.includes('UNDER')) {
                        const winningPool = Array.from({length: b}, (_, i) => i);
                        const losingPool = Array.from({length: 10 - b}, (_, i) => b + i);
                        const pool = isWin ? winningPool : losingPool;
                        outcomeDigit = pool[Math.floor(Math.random() * pool.length)];
                    } 
                    else if (ct.includes('MATCH')) {
                        if (isWin) {
                            outcomeDigit = b;
                        } else {
                            const losingPool = [0,1,2,3,4,5,6,7,8,9].filter(d => d !== b);
                            outcomeDigit = losingPool[Math.floor(Math.random() * losingPool.length)];
                        }
                    } 
                    else if (ct.includes('DIFF')) {
                        if (!isWin) {
                            outcomeDigit = b;
                        } else {
                            const winningPool = [0,1,2,3,4,5,6,7,8,9].filter(d => d !== b);
                            outcomeDigit = winningPool[Math.floor(Math.random() * winningPool.length)];
                        }
                    } 
                    else {
                        outcomeDigit = Math.floor(Math.random() * 10);
                    }

                    const shift = Math.floor(Math.random() * 31) - 15;
                    const exitInt = entryInt + shift;
                    const firstDigit = Math.floor(Math.random() * 10);
                    const exit_spot = `${exitInt}.${firstDigit}${outcomeDigit}`;
                    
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
