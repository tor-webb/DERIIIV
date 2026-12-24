-- Extend the controlled simulation ledger to Rise/Fall contracts.
-- Outcomes remain server-randomized according to the configured simulation ratio;
-- live Deriv ticks are retained as market-data observations only.

begin;

create or replace function public.open_simulated_trade(
    p_user_id uuid,
    p_external_reference text,
    p_market_symbol text,
    p_contract_type text,
    p_stake numeric,
    p_entry_price numeric,
    p_duration_ticks integer,
    p_barrier numeric default null,
    p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
    v_trade_id uuid;
    v_balance numeric(20,8);
    v_enabled boolean;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'Trusted trading service required';
    end if;

    if p_user_id is null
       or nullif(trim(p_external_reference), '') is null
       or nullif(trim(p_market_symbol), '') is null then
        raise exception 'Missing trade identity or market';
    end if;

    if p_stake is null or p_stake <= 0
       or p_entry_price is null or p_entry_price <= 0
       or p_duration_ticks is null or p_duration_ticks not between 1 and 10000 then
        raise exception 'Invalid stake, entry price or duration';
    end if;

    if p_contract_type is null or p_contract_type not in (
        'CALL', 'PUT', 'DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER',
        'DIGITMATCH', 'DIGITDIFF'
    ) then
        raise exception 'Unsupported simulated contract type';
    end if;

    if p_contract_type in ('DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF')
       and (p_barrier is null or p_barrier < 0 or p_barrier > 9
            or p_barrier <> trunc(p_barrier)) then
        raise exception 'A digit barrier from 0 to 9 is required';
    end if;

    if p_contract_type in ('CALL', 'PUT') and p_barrier is not null then
        raise exception 'Rise/Fall contracts do not use a digit barrier';
    end if;

    select trading_enabled into v_enabled
    from public.user_sim_settings
    where user_id = p_user_id
    for share;

    if not found or v_enabled is not true then
        raise exception 'Simulated trading is disabled for this account';
    end if;

    select id into v_trade_id
    from public.simulated_trades
    where external_reference = p_external_reference;

    if found then
        if (select user_id from public.simulated_trades where id = v_trade_id) <> p_user_id then
            raise exception 'Trade reference already belongs to another account';
        end if;
        return v_trade_id;
    end if;

    update public.user_wallets
    set balance = balance - p_stake,
        updated_at = now()
    where user_id = p_user_id
      and wallet_type = 'options'
      and balance >= p_stake
    returning balance into v_balance;

    if not found then
        raise exception 'Insufficient Options Wallet balance';
    end if;

    insert into public.simulated_trades (
        user_id, market_symbol, contract_type, stake, payout,
        entry_price, result, external_reference, duration_ticks,
        barrier, opened_at, metadata
    )
    values (
        p_user_id, trim(p_market_symbol), p_contract_type, p_stake, 0,
        p_entry_price, 'pending', p_external_reference, p_duration_ticks,
        p_barrier, now(), coalesce(p_metadata, '{}'::jsonb)
    )
    returning id into v_trade_id;

    insert into public.wallet_transactions (
        user_id, wallet_type, transaction_type, amount,
        balance_after, reference_id, description
    )
    values (
        p_user_id, 'options', 'trade_stake',
        -p_stake, v_balance, v_trade_id,
        'Simulated trade stake reserved'
    );

    return v_trade_id;
end;
$function$;

revoke all on function public.open_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) from public, anon, authenticated;
grant execute on function public.open_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) to service_role;

notify pgrst, 'reload schema';

commit;
