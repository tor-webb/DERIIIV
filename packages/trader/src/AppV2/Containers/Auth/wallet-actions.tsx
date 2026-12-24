import React from 'react';

import {
    createWalletRequest,
    loadAccount,
    TAuthSession,
    transferBetweenWallets,
} from 'AppV2/Services/auth-service';

const WalletActions = ({ session, onRefresh }: { session: TAuthSession; onRefresh: () => Promise<void> }) => {
    const [action, setAction] = React.useState<'transfer' | 'deposit' | 'withdrawal'>('transfer');
    const [from, setFrom] = React.useState<'main' | 'options'>('main');
    const [to, setTo] = React.useState<'main' | 'options'>('options');
    const [amount, setAmount] = React.useState('');
    const [method, setMethod] = React.useState('M-Pesa');
    const [reference, setReference] = React.useState('');
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        const value = Number(amount);
        if (!Number.isFinite(value) || value <= 0) {
            setMessage('Enter a valid amount greater than zero.');
            return;
        }
        setBusy(true);
        setMessage('');
        try {
            if (action === 'transfer') {
                await transferBetweenWallets(session, from, to, value);
                setMessage('Wallet transfer completed.');
            } else {
                await createWalletRequest(session, action, value, method, reference);
                setMessage(action === 'deposit'
                    ? 'Deposit request submitted. It will be credited after administrator verification.'
                    : 'Withdrawal request submitted. The amount is reserved pending review.');
            }
            setAmount('');
            setReference('');
            await onRefresh();
        } catch (err) {
            setMessage(err instanceof Error ? err.message : 'Unable to submit wallet action.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className='capital-wallet-actions'>
            <form onSubmit={event => void submit(event)}>
                <label>Wallet action
                    <select value={action} onChange={e => setAction(e.target.value as typeof action)}>
                        <option value='transfer'>Transfer between wallets</option>
                        <option value='deposit'>Request deposit</option>
                        <option value='withdrawal'>Request withdrawal</option>
                    </select>
                </label>
                {action === 'transfer' ? (
                    <div className='capital-wallet-actions__pair'>
                        <label>From<select value={from} onChange={e => { const value = e.target.value as typeof from; setFrom(value); setTo(value === 'main' ? 'options' : 'main'); }}>
                            <option value='main'>Main Wallet</option><option value='options'>Options Wallet</option>
                        </select></label>
                        <label>To<select value={to} onChange={e => setTo(e.target.value as typeof to)}>
                            <option value='main'>Main Wallet</option><option value='options'>Options Wallet</option>
                        </select></label>
                    </div>
                ) : (
                    <>
                        <label>Payment method<select value={method} onChange={e => setMethod(e.target.value)}>
                            <option>M-Pesa</option><option>USDT</option><option>Bank transfer</option>
                        </select></label>
                        <label>Payment reference / transaction ID
                            <input value={reference} onChange={e => setReference(e.target.value)} placeholder='Optional reference' />
                        </label>
                    </>
                )}
                <label>Amount<input type='number' min='0.01' step='0.01' value={amount} onChange={e => setAmount(e.target.value)} required /></label>
                <button type='submit' disabled={busy}>{busy ? 'Submitting…' : 'Submit wallet action'}</button>
            </form>
            {message && <p role='status'>{message}</p>}
        </section>
    );
};

export default WalletActions;
