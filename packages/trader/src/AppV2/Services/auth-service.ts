const SUPABASE_URL = 'https://lnvrjrvnurwcxgnjfcbt.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZYbYXNJA8bkrGjHBmrK7ag_j5vDR-ND';
const SESSION_KEY = 'capitalfx.auth.session';

export type TAuthSession = {
    access_token: string;
    refresh_token: string;
    expires_at?: number;
    user: { id: string; email?: string };
};

export type TWallet = {
    wallet_type: 'main' | 'options';
    balance: number;
};

const request = async <T>(path: string, init: RequestInit = {}, token?: string): Promise<T> => {
    const response = await fetch(`${SUPABASE_URL}${path}`, {
        ...init,
        headers: {
            apikey: SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...init.headers,
        },
    });
    const body = await response.text();
    const data = body ? JSON.parse(body) : null;
    if (!response.ok) {
        throw new Error(data?.msg || data?.message || data?.error_description || data?.hint || 'Request failed');
    }
    return data as T;
};

export const getSession = (): TAuthSession | null => {
    try {
        const raw = window.localStorage.getItem(SESSION_KEY);
        return raw ? (JSON.parse(raw) as TAuthSession) : null;
    } catch {
        return null;
    }
};

const saveSession = (session: TAuthSession | null) => {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
};

export const signIn = async (email: string, password: string) => {
    const session = await request<TAuthSession>('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    });
    saveSession(session);
    return session;
};

export const signUp = async (email: string, password: string, fullName: string) => {
    const result = await request<TAuthSession & { user: TAuthSession['user'] }>('/auth/v1/signup', {
        method: 'POST',
        body: JSON.stringify({
            email: email.trim().toLowerCase(),
            password,
            data: { full_name: fullName.trim() },
        }),
    });
    if (result.access_token) saveSession(result);
    return result;
};

export const signOut = async () => {
    const session = getSession();
    try {
        if (session?.access_token) {
            await request('/auth/v1/logout', { method: 'POST' }, session.access_token);
        }
    } finally {
        saveSession(null);
    }
};

export const refreshSession = async () => {
    const session = getSession();
    if (!session?.refresh_token) return null;
    try {
        const refreshed = await request<TAuthSession>('/auth/v1/token?grant_type=refresh_token', {
            method: 'POST',
            body: JSON.stringify({ refresh_token: session.refresh_token }),
        });
        saveSession(refreshed);
        return refreshed;
    } catch {
        saveSession(null);
        return null;
    }
};

export const loadAccount = async (session: TAuthSession) => {
    const [wallets, settings, admin] = await Promise.all([
        request<TWallet[]>('/rest/v1/user_wallets?select=wallet_type,balance&order=wallet_type', {}, session.access_token),
        request<Array<{ win_ratio: number; trading_enabled: boolean }>>(
            '/rest/v1/user_sim_settings?select=win_ratio,trading_enabled',
            {},
            session.access_token
        ),
        request<boolean>('/rest/v1/rpc/is_app_admin', { method: 'POST', body: '{}' }, session.access_token),
    ]);
    return {
        wallets: wallets || [],
        winRatio: Number(settings?.[0]?.win_ratio ?? 80),
        tradingEnabled: settings?.[0]?.trading_enabled ?? true,
        isAdmin: admin === true,
    };
};
