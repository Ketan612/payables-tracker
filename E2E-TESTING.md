# Payables Tracker E2E testing

## Production write-test boundary

The general browser suite under `tests/e2e` creates multiple financial and configuration records. It is **not approved for production execution** because its tests do not all have complete, verified cleanup.

A single, narrowly scoped production write test is permitted: `tests/e2e/production-write-cleanup.spec.ts`. It tests one temporary `bank_accounts` row using the dedicated account `ketansoni1206@gmail.com` in the known production Supabase project.

The test fails closed unless all of these match:
- Email: `ketansoni1206@gmail.com`
- Auth user ID: `4c4d16c8-9e68-43fe-981e-d3237bcbc820`
- Supabase project: `magxbczgrxeyprjyborr`

It signs in as that user, creates one uniquely marked bank-account row through the authenticated PostgREST API, reads it back, then deletes it in a `finally` block using both the expected owner ID and unique marker. It performs a second read and **fails unless zero matching rows remain**. No other account, table, transaction, or financial record is targeted.

The test is manual-only on `main` via GitHub Actions `workflow_dispatch`. It is not run on pushes or pull requests. Configure repository secrets `TEST_USER_EMAIL` (must be exactly the allowlisted email), `TEST_USER_PASSWORD`, `SUPABASE_URL` (must be the production project URL), and `SUPABASE_ANON_KEY` (the project's publishable key). Do not put passwords or service-role keys in source code or logs.

If the test fails during cleanup or cannot prove the test row is gone, the workflow fails. Investigate and remove only the uniquely marked test row under the allowlisted test user before retrying. Do not use broad cleanup queries.

## Other browser E2E tests

The remaining tests under `tests/e2e` include multi-table writes for accounts, cards, people, expenses, payables, settlements, SMS tokens and inbox events. Keep them disabled against production until each test has deterministic cleanup in `finally` blocks and post-cleanup verification for every table it mutates. Use an isolated Supabase project for those broader journeys.

The production read-only smoke test blocks PostgREST `POST`, `PUT`, `PATCH` and `DELETE` requests and checks dashboard/Cash Book rendering. It remains separate from the allowlisted production write test.

## Safe CI coverage

Pull requests and pushes run backend-independent regression tests:

```bash
node --test tests/sms-parser.test.mjs tests/sms-ai-extraction.test.mjs tests/sms-event-traceability.test.mjs tests/sms-review-reconciliation.test.mjs tests/smart-particulars-flow.test.mjs tests/daily-particulars-immediate-save.test.mjs tests/cashbook-realtime.test.mjs
```

## Migration history

The connected production database reports 22 applied migrations. The repository currently contains only 3 migration SQL files. Do not run `supabase db push`, reset, repair migration history, or mark migrations applied until the missing SQL files have been recovered and compared with the live schema. Reconstructing a migration ledger from names alone is unsafe.
