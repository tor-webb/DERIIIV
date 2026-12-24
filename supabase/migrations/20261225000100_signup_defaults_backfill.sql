-- Capital FX: signup defaults and existing-account backfill
-- Run after the multi-user wallet schema migration.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.user_profiles (user_id, full_name, email)
    values (
        new.id,
        coalesce(new.raw_user_meta_data->>'full_name', ''),
        new.email
    )
    on conflict (user_id) do update
    set email = excluded.email;

    insert into public.user_wallets (user_id, wallet_type, balance)
    values
        (new.id, 'main', 0),
        (new.id, 'options', 0)
    on conflict (user_id, wallet_type) do nothing;

    insert into public.user_sim_settings (user_id, win_ratio, trading_enabled)
    values (new.id, 80, true)
    on conflict (user_id) do nothing;

    return new;
end;
$$;

-- Backfill defaults for users who signed up before this patch.
insert into public.user_profiles (user_id, full_name, email)
select
    id,
    coalesce(raw_user_meta_data->>'full_name', ''),
    email
from auth.users
on conflict (user_id) do update
set email = excluded.email;

insert into public.user_wallets (user_id, wallet_type, balance)
select u.id, w.wallet_type, 0
from auth.users u
cross join (values ('main'::text), ('options'::text)) as w(wallet_type)
on conflict (user_id, wallet_type) do nothing;

insert into public.user_sim_settings (user_id, win_ratio, trading_enabled)
select id, 80, true
from auth.users
on conflict (user_id) do nothing;

-- Refresh PostgREST schema cache after the migration.
notify pgrst, 'reload schema';
