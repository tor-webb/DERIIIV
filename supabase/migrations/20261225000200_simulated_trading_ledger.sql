-- Capital FX: shared simulated trading ledger core
-- Deriv is a market-data source only. Trade opening and settlement must be
-- called by a trusted server-side Edge Function using the service-role key.
-- Never expose the service-role key or call these RPCs from the browser.

begin;

alter table public.simulated_trades
    add column if not exists duration_ticks integer,
    add column if not exists barrier numeric,
    add column if not exists opened_at timestamptz,
    add column if not exists metadata jsonb not null default '{}'::jsonb;

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'simulated_trades_duration_ticks_check'
          and conrelid = 'public.simulated_trades'::regclass
    ) then
        alter table public.simulated_trades
            add constraint simulated_trades_duration_ticks_check
            check (duration_ticks is null or duration_ticks between 1 and 10000);
    end if;
end;
$$;

create index if not exists simulated_trades_user_created_idx
    on public.simulated_trades (user_id, created_at desc);

create index if not exists simulated_trades_pending_idx
    on public.simulated_trades (created_at)
    where result = 'pending';

-- A trusted server opens the trade only after obtaining and validating the
-- entry tick. The stake is reserved atomically from the shared Options Wallet.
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
        'DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER',
        'DIGITMATCH', 'DIGITDIFF'
    ) then
        raise exception 'Unsupported simulated contract type';
    end if;

    if p_contract_type in ('DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF')
       and (p_barrier is null or p_barrier < 0 or p_barrier > 9
            or p_barrier <> trunc(p_barrier)) then
        raise exception 'A digit barrier from 0 to 9 is required';
    end if;

    select trading_enabled into v_enabled
    from public.user_sim_settings
    where user_id = p_user_id
    for share;

    if not found or v_enabled is not true then
        raise exception 'Simulated trading is disabled for this account';
    end if;

    -- Repeated client/server requests with the same reference cannot reserve
    -- the stake twice. Return the original trade instead.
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

-- The trusted server settles a trade once. A win credits p_payout (the total
-- amount returned to the wallet); a loss credits zero; cancellation refunds
-- the original stake. The row lock makes settlement atomic and idempotent.
create or replace function public.settle_simulated_trade(
    p_trade_id uuid,
    p_exit_price numeric,
    p_result text,
    p_payout numeric default 0,
    p_metadata jsonb default '{}'::jsonb
)
returns numeric
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
    v_trade public.simulated_trades%rowtype;
    v_credit numeric(20,8);
    v_balance numeric(20,8);
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'Trusted trading service required';
    end if;

    if p_result not in ('won', 'lost', 'cancelled') then
        raise exception 'Invalid settlement result';
    end if;

    if p_result <> 'cancelled' and (p_exit_price is null or p_exit_price <= 0) then
        raise exception 'A valid exit price is required';
    end if;

    if p_payout is null or p_payout < 0 then
        raise exception 'Payout cannot be negative';
    end if;

    select * into v_trade
    from public.simulated_trades
    where id = p_trade_id
    for update;

    if not found then
        raise exception 'Trade not found';
    end if;

    if v_trade.result <> 'pending' then
        return 0;
    end if;

    if p_result = 'won' then
        if p_payout <= 0 then
            raise exception 'Winning trade must have a positive payout';
        end if;
        v_credit := p_payout;
    elsif p_result = 'cancelled' then
        v_credit := v_trade.stake;
    else
        v_credit := 0;
    end if;

    if v_credit > 0 then
        update public.user_wallets
        set balance = balance + v_credit,
            updated_at = now()
        where user_id = v_trade.user_id
          and wallet_type = 'options'
        returning balance into v_balance;

        if not found then
            raise exception 'Options Wallet not found during settlement';
        end if;

        insert into public.wallet_transactions (
            user_id, wallet_type, transaction_type, amount,
            balance_after, reference_id, description
        )
        values (
            v_trade.user_id, 'options',
            case when p_result = 'cancelled' then 'trade_refund' else 'trade_payout' end,
            v_credit, v_balance, v_trade.id,
            case when p_result = 'cancelled'
                then 'Cancelled simulated trade stake refunded'
                else 'Simulated trade payout'
            end
        );
    end if;

    update public.simulated_trades
    set exit_price = p_exit_price,
        result = p_result,
        payout = case when p_result = 'won' then v_credit else 0 end,
        settled_at = now(),
        metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb)
    where id = v_trade.id;

    select balance into v_balance
    from public.user_wallets
    where user_id = v_trade.user_id and wallet_type = 'options';

    return v_balance;
end;
$function$;

-- These functions must never be callable with a normal user JWT.
revoke all on function public.open_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) from public, anon, authenticated;
revoke all on function public.settle_simulated_trade(
    uuid, numeric, text, numeric, jsonb
) from public, anon, authenticated;

grant execute on function public.open_simulated_trade(
    uuid, text, text, text, numeric, numeric, integer, numeric, jsonb
) to service_role;
grant execute on function public.settle_simulated_trade(
    uuid, numeric, text, numeric, jsonb
) to service_role;

notify pgrst, 'reload schema';

commit;
