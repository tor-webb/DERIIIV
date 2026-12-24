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

The existing Deriv App ID is `16929`, matching `brand.config.json` in `main`. The Edge Function uses that numeric fallback; set `DERIV_APP_ID` as a Supabase secret only if you want deployment configuration to override it.

## Database migrations

The earlier trade-ledger migration (`20261225000200_simulated_trading_ledger.sql`) was applied in the project. The live nine-argument `open_simulated_trade` RPC was subsequently corrected to accept `CALL` and `PUT`, with service-role-only execution verified.

Before deploying the latest Edge Function, apply this new migration in Supabase SQL Editor:

`supabase/migrations/20261225000400_idempotent_trade_opening.sql`

It creates `open_controlled_simulated_trade`, a service-role-only RPC that serializes requests by external reference and reports whether it created a new trade or found an existing one. It does not alter wallet balances or existing trade rows. The Edge Function now uses this RPC instead of the older open function.

The endpoint and frontend also reject impossible digit payout boundaries: DIGITOVER barriers must be 0–8, and DIGITUNDER barriers must be 1–9.

## Supabase Edge Function secrets

Supabase provides its standard project URL and keys to Edge Functions. Confirm these deployment values are configured:
- `DERIV_APP_ID` (optional override; must be the existing app ID)
- `APP_ORIGINS` (comma-separated production/staging origins; defaults include Capital FX and the repository's known hosts)

Never put the service-role key in frontend code.

## Voltrex frontend status

The Voltrex manual Rise/Fall panel now calls the controlled-simulation service directly for tick durations (1–100 ticks), requires explicit disclosure acceptance, and reports the configured probability and Options Wallet balance returned by Supabase. It no longer sends a Deriv purchase for those manual Rise/Fall orders. The Deriv proposal-price subscription was removed from this path; Deriv supplies live ticks to the Edge Function only.

Voltrex auto-trading is deliberately disabled until its scanner/runner can execute through the same Supabase ledger. Other Voltrex products are blocked in the panel rather than falling through to the legacy Deriv purchase engine. Touch/No Touch, Accumulators and Multipliers are not supported by the controlled endpoint yet. The wider Voltrex history/activity and balance display still need integration with the Supabase ledger before the entire page can be described as migrated.

## Validation required before production

- Run the repository's Jest, ESLint, Stylelint and production build commands.
- Apply the migration in a non-production Supabase environment first if available.
- Deploy the Edge Function and test with a low-value test account.
- Verify insufficient balance, disabled trading, disclosure rejection, cancellation refund, duplicate request replay, and both CALL/PUT outcomes.
- Verify DIGITOVER barriers 0 and 8 are accepted while 9 is rejected; verify DIGITUNDER barriers 1 and 9 are accepted while 0 is rejected.
- Verify that displayed wallet balance and trade history match Supabase after settlement.
- Confirm two concurrent requests with the same external reference create only one trade and debit the stake only once.
