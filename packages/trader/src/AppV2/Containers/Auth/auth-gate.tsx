import React from 'react';

import {
    getSession,
    loadAccount,
    refreshSession,
    signIn,
    signOut,
    signUp,
    TAuthSession,
} from 'AppV2/Services/auth-service';

import AdminDashboard from './admin-dashboard';
import WalletActions from './wallet-actions';

import './auth-gate.scss';

type TAccount = Awaited<ReturnType<typeof loadAccount>>;

const AuthGate = ({ children }: React.PropsWithChildren) => {
    const [session, setSession] = React.useState<TAuthSession | null>(null);
    const [account, setAccount] = React.useState<TAccount | null>(null);
    const [mode, setMode] = React.useState<'signin' | 'signup'>('signin');
    const [email, setEmail] = React.useState('');
    const [password, setPassword] = React.useState('');
    const [fullName, setFullName] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [notice, setNotice] = React.useState('');

    const hydrate = React.useCallback(async (activeSession: TAuthSession) => {
        const data = await loadAccount(activeSession);
        setSession(activeSession);
        setAccount(data);
    }, []);

    React.useEffect(() => {
        let alive = true;
        const initialize = async () => {
            let active = getSession();
            if (active?.expires_at && active.expires_at * 1000 < Date.now() + 30000) {
                active = await refreshSession();
            }
            if (!active) return;
            try {
                const data = await loadAccount(active);
                if (alive) {
                    setSession(active);
                    setAccount(data);
                }
            } catch {
                await signOut();
            }
        };
        void initialize();
        return () => {
            alive = false;
        };
    }, []);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        setNotice('');
        try {
            if (mode === 'signup') {
                const result = await signUp(email, password, fullName);
                if (!result.access_token) {
                    setNotice('Account created. Check your email to confirm your address, then sign in.');
                } else {
                    await hydrate(result);
                }
            } else {
                const active = await signIn(email, password);
                await hydrate(active);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to complete authentication.');
        } finally {
            setBusy(false);
        }
    };

    const refreshAccount = React.useCallback(async () => {
        if (!session) return;
        setAccount(await loadAccount(session));
    }, [session]);

    const logout = async () => {
        await signOut();
        setSession(null);
        setAccount(null);
    };

    if (session && account) {
        return (
            <>
                <div className='capital-account-strip'>
                    <div className='capital-account-strip__identity'>
                        <span className='capital-account-strip__brand'>CAPITAL FX</span>
                        <span>{session.user.email}</span>
                        {account.isAdmin && <span className='capital-account-strip__admin'>ADMIN</span>}
                    </div>
                    <div className='capital-account-strip__wallets'>
                        {account.wallets.map(wallet => (
                            <span key={wallet.wallet_type}>
                                {wallet.wallet_type === 'main' ? 'Main Wallet' : 'Options Wallet'}:
                                <strong>{Number(wallet.balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                            </span>
                        ))}
                        <button type='button' onClick={() => void logout()}>Sign out</button>
                    </div>
                </div>
                <div className='capital-simulation-global-notice' role='note'>
                    <strong>Controlled simulation rollout:</strong> Live Bulk Trader now uses the Supabase Options Wallet and administrator-configured win probability with live Deriv quotes. Other trading modules have not yet been migrated and still use their existing Deriv execution path; do not place trades in those modules until their migration is complete.
                </div>
                <WalletActions session={session} onRefresh={refreshAccount} />
                {account.isAdmin && <AdminDashboard session={session} />}
                {children}
            </>
        );
    }

    return (
        <main className='capital-auth'>
            <section className='capital-auth__panel'>
                <div className='capital-auth__eyebrow'>CAPITAL FX · TRADING PLATFORM</div>
                <h1>{mode === 'signin' ? 'Welcome back' : 'Create your account'}</h1>
                <p>Sign in to access your wallets and simulated trading workspace.</p>
                <form onSubmit={event => void submit(event)}>
                    {mode === 'signup' && (
                        <label>
                            Full name
                            <input autoComplete='name' value={fullName} onChange={event => setFullName(event.target.value)} required />
                        </label>
                    )}
                    <label>
                        Email address
                        <input type='email' autoComplete='email' value={email} onChange={event => setEmail(event.target.value)} required />
                    </label>
                    <label>
                        Password
                        <input type='password' autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={8} value={password} onChange={event => setPassword(event.target.value)} required />
                    </label>
                    {error && <div className='capital-auth__message capital-auth__message--error'>{error}</div>}
                    {notice && <div className='capital-auth__message'>{notice}</div>}
                    <button type='submit' disabled={busy}>
                        {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
                    </button>
                </form>
                <button className='capital-auth__switch' type='button' onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(''); setNotice(''); }}>
                    {mode === 'signin' ? 'New here? Create an account' : 'Already registered? Sign in'}
                </button>
                <small>Trading simulation uses a separate Options Wallet. Deposits and withdrawals are subject to review.</small>
            </section>
        </main>
    );
};

export default AuthGate;
