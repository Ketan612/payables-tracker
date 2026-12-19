# Transaction Edit and Delete — Implementation

## Status

The feature is implemented on the existing PR #89 branch, feature/transaction-edit-delete. The database RPC migrations are applied to the Payables Tracker Supabase main production project. The app has not been promoted to the production Vercel deployment; it remains subject to PR review and end-to-end verification.

## Implemented behaviour

### Edit

- The transaction details view exposes Edit for master expense transactions, including shared expenses.
- The edit form loads the saved description, amount, date, due date, category, notes, payment source/account/card and participant split values.
- Bank and wallet payment sources use the selected account; cash uses the Physical Cash account; card payments retain the selected card.
- Shared participant shares must reconcile exactly to the master amount and each participant must belong to the authenticated user's account.
- Existing linked payables remain linked. Their payment source cannot be changed from the master edit form. An edit cannot convert a non-card transaction to credit_card unless its linked payable already exists.
- If settlement/payment history exists, only description, date, due date, category and notes can change. Amount, split shares and payment source are locked so settlement records are not rewritten or discarded.
- The database operation rechecks these rules under row locks; frontend controls are not the security boundary.

### Delete

The details view exposes a destructive Delete action with a confirmation dialog identifying the transaction.

Deletion is deliberately conservative and atomic. It removes the master expense, its participant split rows, unpaid payable children, and at most one Cash Book movement that is provably the expense's own generated movement.

Deletion is blocked if any of the following exist:
- Legacy or new-ledger settlement history for the master, split or linked payable.
- A partially/fully settled linked payable or a split whose settled amount is non-zero.
- A card-payment allocation.
- A mutual adjustment or recurring-payment occurrence.
- An unexpected linked transaction or a Cash Book movement that cannot be proven exclusive.
- More than one direct generated Cash Book movement.

A blocked delete preserves all linked history. Shared card payments and settlement batches are not removed or partially rewritten.

### Refresh and UI

- All master expenses expose a Details action, including ordinary expenses that previously had only a direct Edit button.
- Details includes Edit and Delete actions for eligible master expenses.
- Save/delete reloads transaction rows, splits and settlement history before refreshing the detail view.
- Cash Book already subscribes to cash_movements realtime changes; deletion of a generated cash movement refreshes an open Cash Book tab.
- Responsive header actions and a mobile-width destructive confirmation dialog are included.

## Database changes

Applied to Supabase production main (project magxbczgrxeypryjborr):

- 20261219111444_transaction_edit_delete_aggregate_rpcs
- 20261219111510_harden_transaction_edit_delete_split_safety
- 20261219111934_harden_linked_payable_settlement_checks
- 20261219112701_lock_transaction_aggregate_dependencies
- 20261219113152_restrict_cash_movement_trigger_rpc
- 20261219113406_prevent_orphan_credit_card_transaction_edit

Functions:
- public.edit_transaction_aggregate(...)
- public.delete_transaction_aggregate(uuid)

Both are SECURITY DEFINER RPCs with a fixed search path, explicit auth.uid() ownership checks, row locks on the master/child/split/Cash Book dependencies, and EXECUTE granted to authenticated while PUBLIC/anon execution is revoked. The Cash Book sync trigger function is trigger-only and its direct RPC EXECUTE privilege is revoked from PUBLIC, anon and authenticated.

## Verification completed

Rollback-only SQL tests were executed inside explicit BEGIN ... ROLLBACK transactions against the production schema. They verified:
- Ordinary expense edit and delete.
- Generated cash movement removal when deleting its cash expense.
- Unpaid linked payable deletion with its master.
- Shared expense split edits reconcile to the master amount and delete without orphaned splits.
- A settled shared expense allows metadata-only edits but blocks amount/split changes and deletion.
- A partially paid linked payable allows metadata-only edits but blocks amount changes and deletion.
- A different auth identity cannot edit the allowlisted user's transaction.
- Blocked operations leave the settlement and transaction data unchanged.
- The Cash Book sync trigger still runs during an expense edit after direct RPC EXECUTE is revoked; authenticated cannot invoke the trigger function directly.
- Changing a non-card transaction to credit_card without an existing linked payable is rejected and leaves the original payment method unchanged.

No fixture transaction, settlement, person or cash movement from those SQL tests was committed; the test transactions were rolled back.

## Remaining verification

The Playwright suite tests/e2e/transaction-edit-delete.spec.ts is added for PR #89. It serves the exact PR branch source from a local static server and connects only to the allowlisted production test identity. It covers:
1. Normal expense edit/delete and mobile action/dialog bounds.
2. Shared split edit/delete.
3. Unpaid linked payable aggregate delete.
4. Cash Book realtime refresh after deleting a generated cash movement.

The suite must pass with mandatory afterEach cleanup and verification before this PR is considered complete. Settled-history guards are covered by rollback-only SQL tests because production settlement rows are intentionally not created by browser tests.

## Out of scope

- Modifying any existing user transaction or Cash Book record.
- Deleting/reversing a card bill payment, shared payment, settlement batch, bank movement or unrelated obligation.
- Changing the transaction's payer identity from the edit form.
- Automatically deleting or rewriting any payment history.
