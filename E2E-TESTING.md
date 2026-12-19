# Payables Tracker E2E testing

## Production write-test boundary

General browser journeys that create accounts, cards, people, expenses, payables, settlements, SMS tokens or inbox events are not approved for production execution unless they have deterministic cleanup and a post-cleanup assertion for every affected table.

Two narrowly allowlisted write-test paths exist for PR #89 and the existing production smoke workflow. Both must fail closed unless the authenticated identity and project match:
- Test email: ketansoni1206@gmail.com
- Auth user ID: 4c4d16c8-9e68-43fe-981e-d3237bcbc820
- Supabase project URL: https://magxbczgrxeypryjborr.supabase.co

### Transaction edit/delete E2E

tests/e2e/transaction-edit-delete.spec.ts runs only for PR #89 against a local static server serving the exact PR branch source. The browser uses the allowlisted test identity and the production Supabase main project. It creates uniquely marked temporary fixtures for:
- A normal unpaid expense (edited and deleted).
- A shared expense with participant splits (split amounts edited, then deleted).
- An expense with one unpaid linked payable (aggregate deleted).
- A cash expense with its generated Cash Book movement (deleted while a second Cash Book tab is open to verify realtime refresh).

Each test uses a unique marker. The afterEach cleanup recovers fixture IDs by both the captured RPC response and marker query, calls the same ownership-checked aggregate delete RPC, and verifies that the master, child transactions, splits, Cash Book movements, legacy settlements, new settlements and card-payment allocations are absent. A cleanup failure fails the test; no broad delete is used.

The browser suite deliberately does not create settlement or shared-card-payment rows in production. Settlement-protection cases are tested with SQL fixtures inside explicit transactions that are rolled back.

### Existing production write cleanup

tests/e2e/production-write-cleanup.spec.ts remains a manual-only workflow_dispatch test on main. It creates one temporary bank_accounts row, reads it back, deletes it in finally, and fails unless the marker query returns zero rows.

Required GitHub Actions secrets:
- TEST_USER_EMAIL (must exactly match the allowlisted email)
- TEST_USER_PASSWORD
- SUPABASE_URL (must match the production project URL)
- SUPABASE_ANON_KEY (the project's publishable/anon key)

Do not put passwords or service-role keys in source code or logs.

## Read-only production smoke

tests/e2e/production-readonly-smoke.spec.ts blocks PostgREST POST, PUT, PATCH and DELETE requests, then verifies dashboard and Cash Book rendering. It remains separate from write tests.

## Safe CI coverage

Pull requests and pushes run the isolated parser, capture, SMS review, particulars and Cash Book regression tests:

    node --test tests/sms-parser.test.mjs tests/sms-ai-extraction.test.mjs tests/sms-event-traceability.test.mjs tests/sms-review-reconciliation.test.mjs tests/smart-particulars-flow.test.mjs tests/daily-particulars-immediate-save.test.mjs tests/cashbook-realtime.test.mjs

The transaction edit/delete Playwright suite is restricted to PR #89 and runs against the PR branch source served locally while writing only temporary, marker-scoped records under the allowlisted test identity.

## Migration history

The connected production database reports 39 applied migrations. The repository contained 16 historical migration SQL files before this feature; five new SQL files were added for the five applied transaction edit/delete migrations. The remaining 18 historical migration SQL files are still not represented in the repository.

Do not run supabase db push, reset, repair migration history, or mark missing migrations applied until the absent SQL files have been recovered and compared with the live schema. Reconstructing a migration ledger from names alone is unsafe.
