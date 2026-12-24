import React from 'react';

import {
    adminAdjustUserWallet,
    adminListUsers,
    adminListWalletRequests,
    adminReviewWalletRequest,
    adminSetUserSimulation,
    TAuthSession,
    TAdminUser,
    TWalletRequest,
} from 'AppV2/Services/auth-service';

const AdminDashboard = ({ session }: { session: TAuthSession }) => {
    const [users, setUsers] = React.useState<TAdminUser[]>([]);
    const [requests, setRequests] = React.useState<TWalletRequest[]>([]);
    const [selected, setSelected] = React.useState('');
    const [ratio, setRatio] = React.useState('80');
    const [enabled, setEnabled] = React.useState(true);
    const [wallet, setWallet] = React.useState<'main' | 'options'>('options');
    const [amount, setAmount] = React.useState('');
    const [note, setNote] = React.useState('');
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);

    const refresh = React.useCallback(async () => {
        const [nextUsers, nextRequests] = await Promise.all([
            adminListUsers(session),
            adminListWalletRequests(session),
        ]);
        setUsers(nextUsers);
        setRequests(nextRequests);
        if (!selected && nextUsers.length) setSelected(nextUsers[0].user_id);
    }, [session, selected]);

    React.useEffect(() => {
        void refresh().catch(err => setMessage(err instanceof Error ? err.message : 'Unable to load admin data.'));
    }, [refresh]);

    const run = async (action: () => Promise<unknown>, success: string) => {
        setBusy(true);
        setMessage('');
        try {
            await action();
            setMessage(success);
            await refresh();
        } catch (err) {
            setMessage(err instanceof Error ? err.message : 'Action failed.');
        } finally {
            setBusy(false);
        }
    };

    const saveSettings = () => run(
        () => adminSetUserSimulation(session, selected, Number(ratio), enabled),
        'User trading settings saved.'
    );

    const adjust = () => {
        const value = Number(amount);
        if (!Number.isFinite(value) || value === 0) {
            setMessage('Enter a non-zero amount. Use a negative value for a debit.');
            return;
        }
        return run(
            () => adminAdjustUserWallet(session, selected, wallet, value, note || 'Admin wallet adjustment'),
            'Wallet adjustment completed.'
        );
    };

    return (
        <section className='capital-admin'>
            <div className='capital-admin__heading'>
                <div><span>CONTROL CENTRE</span><h2>Administrator dashboard</h2></div>
                <button type='button' onClick={() => void refresh()} disabled={busy}>Refresh</button>
            </div>
            {message && <p className='capital-admin__message'>{message}</p>}
            <div className='capital-admin__grid'>
                <article>
                    <h3>User controls</h3>
                    <label>Registered user
                        <select value={selected} onChange={e => setSelected(e.target.value)}>
                            {users.map(user => <option key={user.user_id} value={user.user_id}>{user.email || user.user_id}</option>)}
                        </select>
                    </label>
                    <label>Win ratio (%)
                        <input type='number' min='0' max='100' step='0.01' value={ratio} onChange={e => setRatio(e.target.value)} />
                    </label>
                    <label className='capital-admin__toggle'>
                        <input type='checkbox' checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                        Trading enabled
                    </label>
                    <button type='button' disabled={busy || !selected} onClick={() => void saveSettings()}>Save trading settings</button>
                </article>
                <article>
                    <h3>Adjust wallet</h3>
                    <label>Wallet
                        <select value={wallet} onChange={e => setWallet(e.target.value as 'main' | 'options')}>
                            <option value='main'>Main Wallet</option>
                            <option value='options'>Options Wallet</option>
                        </select>
                    </label>
                    <label>Amount (+ credit / - debit)
                        <input type='number' step='0.01' value={amount} onChange={e => setAmount(e.target.value)} />
                    </label>
                    <label>Reason
                        <input value={note} onChange={e => setNote(e.target.value)} placeholder='Admin adjustment' />
                    </label>
                    <button type='button' disabled={busy || !selected} onClick={() => void adjust()}>Apply adjustment</button>
                </article>
            </div>
            <article className='capital-admin__requests'>
                <h3>Deposit and withdrawal requests</h3>
                {requests.length === 0 && <p>No payment requests yet.</p>}
                {requests.map(item => (
                    <div className='capital-admin__request' key={item.id}>
                        <div>
                            <strong>{item.request_type.toUpperCase()} · {Number(item.amount).toLocaleString()}</strong>
                            <span>{item.payment_method || 'Payment method not specified'} · {item.status}</span>
                            <small>{item.user_id}</small>
                        </div>
                        {item.status === 'pending' && (
                            <div>
                                <button type='button' disabled={busy} onClick={() => void run(() => adminReviewWalletRequest(session, item.id, true, 'Approved by administrator'), 'Request approved.')}>Approve</button>
                                <button type='button' disabled={busy} onClick={() => void run(() => adminReviewWalletRequest(session, item.id, false, 'Rejected by administrator'), 'Request rejected.')}>Reject</button>
                            </div>
                        )}
                    </div>
                ))}
            </article>
        </section>
    );
};

export default AdminDashboard;
