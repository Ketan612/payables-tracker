# Transaction Edit and Delete — Implementation Specification

## Status
Planning / implementation handoff. This document records the required behaviour for the transaction details screen. It does not implement the UI or database changes.

## User-visible problem
The transaction details modal currently displays the master transaction, expense split, payables, and settlement history, but does not expose Edit or Delete actions. Users therefore cannot correct or remove a transaction from this screen.

A recent Blinkit example demonstrates why linked-record handling matters:
- Master transaction: ₹2,745
- User share: ₹446
- Common Expense share: ₹2,299
- Common Expense settlement received: ₹2,299
- Payable payment recorded: ₹2,299
- Remaining payable: ₹446

The split became visible after reopening the app, so do not conflate this feature with the separate possible stale-UI-refresh issue.

## Scope
Add Edit Transaction and Delete Transaction actions to the transaction details modal. The actions must work for ordinary transactions and shared/split transactions, including partially and fully settled cases.

### Edit
Provide an edit flow that supports, where applicable:
- Transaction amount
- Description / merchant
- Transaction date
- Particulars / category
- Payment account or card and payment details
- Shared-expense participants and split amounts

Requirements:
- Validate that split amounts reconcile exactly to the master amount (currency precision).
- Preserve transaction ownership and existing relationships.
- Recalculate dependent balances consistently.
- Do not silently rewrite, duplicate, or discard settlement/payment history.
- If changing a settled transaction would invalidate existing settlements, either safely adjust them in the same atomic operation or block the edit with a clear explanation and require the user to resolve settlements first.
- Preserve reviewed particulars unless the user explicitly changes them.
- Refresh the modal, transaction list, Cash Book, and affected balance summaries after a successful save.

### Delete
Show a destructive action with a confirmation dialog identifying the transaction (description/date/amount) and warning that linked records will also be removed.

Deletion must be all-or-nothing and scoped to the selected transaction aggregate:
- Master transaction
- Participant split rows
- Payable / receivable rows created for the transaction
- Settlement rows and settlement history linked exclusively to those payable/receivable records
- Payment/allocation records only where they were created exclusively for this transaction and can be proven to have no unrelated allocations or effects

Safety rules:
- Never delete shared people, bank accounts, cards, opening balances, or unrelated transactions.
- Never delete a card bill payment, bank movement, or cash movement that also settles unrelated obligations.
- If a payment is shared across multiple obligations, preserve it and safely remove/reverse only the target allocation where the data model supports this.
- If dependency ownership cannot be proven, block deletion and explain why.
- Reconcile affected balances and summaries after deletion.
- Use an atomic database operation/transaction so partial deletion cannot leave orphaned rows or inconsistent balances.
- Enforce authenticated user ownership inside the database operation; do not rely only on frontend filtering.
- Use explicit foreign-key/dependency checks. Do not use broad cascade deletion without verifying all child relationships.

## Implementation investigation required
Before coding:
1. Inspect the current transaction details rendering and event handlers in `app.js`.
2. Inspect the complete live schema, foreign keys, RLS policies, triggers, and RPCs for transactions, transaction_splits, payables/receivables, settlements, card payments/allocations, and cash/bank movements.
3. Trace how the current shared-expense creation RPC writes records and how each settlement type links back to them.
4. Identify whether there is an existing update/delete RPC or reusable domain service.
5. Check migration history and existing test conventions.

A Supabase schema inspection was attempted in the originating session against the correct Payables Tracker project (`magxbczgrxeyprjyborr`, connection “Payables Tracker”) but returned a permission error. No database changes were made. Reconnect/restore the correct database permissions in the implementation session before designing destructive SQL. Do not guess table names, foreign keys, or settlement semantics.

## UI expectations
- Add clearly visible Edit and Delete actions to the transaction details modal, preferably in its header/action area.
- Keep Close available.
- On small screens, actions must remain reachable and must not overlap transaction content.
- Delete must be visually distinguished as destructive.
- Disable actions while a save/delete is in progress and prevent double submission.
- Show success/failure feedback; keep the modal open with actionable error details on failure.

## Required tests
Add automated tests for:
1. Edit a normal unpaid expense.
2. Edit a shared expense and verify split totals.
3. Edit a transaction with a payable/receivable.
4. Attempt to edit a partially settled transaction.
5. Attempt to edit a fully settled transaction.
6. Delete a normal unpaid expense.
7. Delete a shared expense with no settlements.
8. Delete a shared expense with a receivable settlement.
9. Delete a transaction with a partially paid payable.
10. Delete a transaction with a fully settled payable.
11. A payment shared across multiple obligations — prove unrelated allocations and balances remain intact.
12. Ownership/RLS: another user cannot edit or delete the transaction.
13. Failure injected mid-operation — prove rollback leaves all records and balances unchanged.
14. Mobile layout and immediate UI refresh after save/delete.

Use isolated test fixtures and deterministic cleanup. Do not run write tests against production unless they are explicitly allowlisted and have mandatory verified cleanup. Do not create test transactions or settlements in the user's real Cash Book.

## Acceptance criteria
- Edit and Delete are visible on the transaction details screen for eligible transactions.
- Edits persist and all affected views refresh without reopening the app.
- Deletion removes only the selected transaction aggregate and its exclusively linked records.
- Shared payment records and unrelated obligations remain intact.
- Balances before/after operations reconcile.
- All required regression tests pass.
- No production deployment until schema, migration, RLS, and end-to-end verification are complete.

## Out of scope
- Changing the existing Blinkit transaction or any other production record.
- Automatically deleting/reversing unrelated bank/card transactions.
- Fixing the separate split-modal stale-refresh issue unless testing shows it is directly caused by the edit/delete implementation.
