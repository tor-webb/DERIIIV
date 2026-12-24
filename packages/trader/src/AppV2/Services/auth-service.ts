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

export type TAdminUser = {
    user_id: string;
    full_name: string | null;
    email: string | null;
    created_at: string;
};

export const adminListUsers = async (session: TAuthSession) =>
    request<TAdminUser[]>(
        '/rest/v1/user_profiles?select=user_id,full_name,email,created_at&order=created_at.desc',
        {},
        session.access_token
    );

export const adminSetUserSimulation = async (
    session: TAuthSession,
    userId: string,
    winRatio: number,
    tradingEnabled: boolean
) =>
    request('/rest/v1/rpc/admin_set_sim_settings', {
        method: 'POST',
        body: JSON.stringify({
            p_user_id: userId,
            p_win_ratio: winRatio,
            p_trading_enabled: tradingEnabled,
        }),
    }, session.access_token);

export const adminAdjustUserWallet = async (
    session: TAuthSession,
    userId: string,
    walletType: 'main' | 'options',
    amount: number,
    description: string
) =>
    request<number>('/rest/v1/rpc/admin_adjust_wallet', {
        method: 'POST',
        body: JSON.stringify({
            p_user_id: userId,
            p_wallet_type: walletType,
            p_amount: amount,
            p_description: description,
        }),
    }, session.access_token);

export type TWalletRequest = {
    id: string;
    user_id: string;
    request_type: 'deposit' | 'withdrawal';
    amount: number;
    payment_method: string | null;
    payment_reference: string | null;
    status: 'pending' | 'approved' | 'rejected';
    created_at: string;
};

export const adminListWalletRequests = async (session: TAuthSession) =>
    request<TWalletRequest[]>(
        '/rest/v1/wallet_requests?select=*&order=created_at.desc&limit=100',
        {},
        session.access_token
    );

export const adminReviewWalletRequest = async (
    session: TAuthSession,
    requestId: string,
    approve: boolean,
    note: string
) =>
    request('/rest/v1/rpc/admin_review_wallet_request', {
        method: 'POST',
        body: JSON.stringify({
            p_request_id: requestId,
            p_approve: approve,
            p_admin_note: note,
        }),
    }, session.access_token);

export const transferBetweenWallets = async (
    session: TAuthSession,
    from: 'main' | 'options',
    to: 'main' | 'options',
    amount: number
) =>
    request('/rest/v1/rpc/transfer_wallet', {
        method: 'POST',
        body: JSON.stringify({ p_from: from, p_to: to, p_amount: amount }),
    }, session.access_token);

export const createWalletRequest = async (
    session: TAuthSession,
    type: 'deposit' | 'withdrawal',
    amount: number,
    paymentMethod: string,
    paymentReference: string,
    paymentDetails: Record<string, unknown> = {}
) =>
    request<string>('/rest/v1/rpc/request_wallet_action', {
        method: 'POST',
        body: JSON.stringify({
            p_request_type: type,
            p_amount: amount,
            p_payment_method: paymentMethod || null,
            p_payment_reference: paymentReference || null,
            p_payment_details: paymentDetails,
        }),
    }, session.access_token);
