# Controlled simulation: next deployment steps

## Current state

The feature branch `feat/supabase-simulated-trading-core` contains the shared Supabase wallet ledger and controlled-probability trade endpoint.

The endpoint supports:
- Digit Even/Odd, Over/Under, Match/Differ.
- Rise/Fall (CALL/PUT), using tick durations.
- Server-side configured win probability and secure random outcome selection.
- Deriv live tick observations for entry/exit quotes only.
- Atomic Options Wallet stake reservation, payout and cancellation refund.
- Mandatory `controlled-sim-v1` disclosure acceptance.

The existing Deriv App ID is read from the same `brand.config.json` configuration used by `main`. Set `DERIV_APP_ID` as a Supabase secret only if you want deployment configuration to override the repository fallback.

## Apply the next database migration

The earlier trade-ledger migration (`20261225000200_simulated_trading_ledger.sql`) was already applied in the project. Apply this new migration in Supabase SQL Editor:

`supabase/migrations/20261225000300_add_rise_fall_simulation.sql`

It updates the trusted `open_simulated_trade` RPC allowlist to accept `CALL` and `PUT`. It does not change wallet balances or existing trade rows.

## Supabase Edge Function secrets

Supabase provides its standard project URL and keys to Edge Functions. Confirm these deployment values are configured:
- `DERIV_APP_ID` (optional override; must be the existing app ID)
- `APP_ORIGINS` (comma-separated production/staging origins; defaults include Capital FX and the repository's known hosts)

Never put the service-role key in frontend code.

## Not yet complete

Backend acceptance of CALL/PUT does not mean the Voltrex UI has been migrated. Voltrex manual and automatic order execution still use the existing Deriv purchase engine. Do not advertise Voltrex as controlled simulation or enable it for wallet-funded simulated trading until its UI, manual orders, auto runner, history and disclosure are all wired to the Supabase service.

Touch/No Touch, Accumulators and Multipliers are also not supported by the controlled endpoint yet.

## Validation required before production

- Run the repository's Jest, ESLint, Stylelint and production build commands.
- Apply the migration in a non-production Supabase environment first if available.
- Deploy the Edge Function and test with a low-value test account.
- Verify insufficient balance, disabled trading, disclosure rejection, cancellation refund, duplicate request and both CALL/PUT outcomes.
- Verify that displayed wallet balance and trade history match Supabase after settlement.
