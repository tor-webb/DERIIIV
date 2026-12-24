-- Capital FX: idempotent controlled trade opening and digit payout boundaries
-- This RPC returns whether it created a trade or found an existing reference.
-- It is callable only by the trusted service role.

begin;

create or replace function public.open_controlled_simulated_trade(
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
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
    v_trade_id uuid;
    v_trade public.simulated_trades%rowtype;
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
        'CALL', 'PUT',
        'DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER',
        'DIGITMATCH', 'DIGITDIFF'
    ) then
        raise exception 'Unsupported simulated contract type';
    end if;

    if p_contract_type in ('CALL', 'PUT') then
        if p_barrier is not null then
            raise exception 'Rise/Fall contracts must not have a digit barrier';
        end if;
    elsif p_contract_type in ('DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF') then
        if p_barrier is null or p_barrier < 0 or p_barrier > 9
           or p_barrier <> trunc(p_barrier) then
            raise exception 'A digit barrier from 0 to 9 is required';
        end if;
    elsif p_barrier is not null then
        raise exception 'This digit contract does not use a barrier';
    end if;

    -- Serialize all requests using the same external reference, including
    -- requests racing from different user sessions.
    perform pg_advisory_xact_lock(hashtextextended(p_external_reference, 0));

    select *
    into v_trade
    from public.simulated_trades
    where external_reference = p_external_reference
    for update;

    if found then
        if v_trade.user_id <> p_user_id then
            raise exception 'Trade reference already belongs to another account';
        end if;

        return jsonb_build_object(
            'created', false,
            'trade_id', v_trade.id,
            'result', v_trade.result,
            'stake', v_trade.stake,
            'payout', v_trade.payout,
            'entry_price', v_trade.entry_price,
            'exit_price', v_trade.exit_price,
            'duration_ticks', v_trade.duration_ticks,
            'metadata', v_trade.metadata
        );
    end if;

    select trading_enabled
    into v_enabled
    from public.user_sim_settings
    where user_id = p_user_id
    for share;

    if not found or v_enabled is not true then
        raise exception 'Simulated trading is disabled for this account';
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
        'Controlled simulated trade stake reserved'
    );

    return jsonb_build_object(
        'created', true,
        'trade_id', v_trade_id,
        'result', 'pending'
    );
end;
$function$;

revoke all on function public.open_controlled_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) from public, anon, authenticated;

grant execute on function public.open_controlled_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) to service_role;

notify pgrst, 'reload schema';

commit;
