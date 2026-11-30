# iPhone Daily Particulars — setup guide

This is a separate daily Shortcut. It does not replace the Message automation used to capture bank SMS.

## 1. Create the shortcut

In Apple Shortcuts, create a shortcut named **Payables Tracker — Daily Particulars**.

### Choose which account to review first

1. Add **Get Contents of URL** with URL `https://magxbczgrxeypryjborr.supabase.co/functions/v1/sms-capture/pending-particulars`, Method **POST**, headers `Authorization: Bearer YOUR_PRIVATE_TOKEN` and `Content-Type: application/json`, and JSON body `{}`.
2. The first response contains `accounts` (each has `account_id`, `account_name`, and pending `count`) plus `all_count`. If `all_count` is `0`, show **No records to review** and stop.
3. Build a list showing each account as **[account_name] — [count] pending**, then add **All accounts — [all_count] pending**. Use **Choose from List** so the first screen asks which account(s) to review.
4. If an account is selected, use its `account_id`. If **All accounts** is selected, use the literal value `all`.
5. Add a second **Get Contents of URL** to the same `pending-particulars` endpoint, with the same headers, Method **POST**, and JSON body containing `account_id`: the selected account ID or `all`.
6. Get the second response's `items` list and `count`. If count is `0`, show **No records to review for this account** and stop. Otherwise, use **Repeat with Each** on `items`.

### Inside Repeat with Each — show details and let me choose

7. Get these values from **Repeat Item** using **Get Dictionary Value**: `account_name`, `merchant`, `amount`, `date`, `direction_label`, `movement_type`, and `suggested_particulars`.
8. Add **Show Alert** to display the transaction details only, including the account, for example:
   - Account: [account_name] 
   - Merchant: [merchant]
   - Amount: ₹[amount]
   - Date: [date]
   - Transaction: [direction_label]
   - Type: [movement_type]

   This alert is informational. Its **OK** button only dismisses the details; it does not choose or save particulars.
9. Add a **List** action containing exactly two extra options: `Other` and `Skip for now`.
10. Add **Combine Lists**. Combine the `suggested_particulars` list from the current Repeat Item with the List containing `Other` and `Skip for now`.
11. Add **Choose from List** and set its input to the combined list. This is the actual selection screen. The user must tap a suggested particular, **Other**, or **Skip for now**.
12. Add an **If** action for the selected result:
   - If result is **Skip for now**, do nothing for this item and continue the Repeat.
   - Otherwise, if result is **Other**, add **Ask for Input** (Text) with prompt `Enter particulars`. Use its answer as the selected particulars.
   - Otherwise, use the selected suggested particular as the particulars value.

### Inside the non-skip branch — save this one item immediately

13. Add **Get Dictionary Value** from **Repeat Item** for key `movement_id`.
14. Add **Get Contents of URL** immediately after the selection, inside the non-skip branch:
   - URL: `https://magxbczgrxeypryjborr.supabase.co/functions/v1/sms-capture/particulars`
   - Method: **POST**
   - Headers: the same Authorization and Content-Type headers
   - Request Body: **JSON**
   - JSON field `movement_id`: the value from step 10
   - JSON field `particulars`: the selected or typed description
15. Get the response dictionary's `ok` value. If true, show **Saved**. If false, show the returned `error` value and leave the item pending for retry. If the request itself fails, show the error and do not mark it complete.
16. Continue the Repeat with Each. Each successful item is saved before the next item is processed. Do not collect choices for a batch. **Do not use the `particulars-batch` endpoint.**

**Important:** Do not use only **Show Alert** for the selection step. The screen in the screenshot with a single **OK** button is just the details alert. You must add **Choose from List** (step 11) after it.

## 2. Schedule it daily

1. Open **Shortcuts → Automation → + → Time of Day**.
2. Choose your preferred time and set Repeat to **Daily**.
3. Select **Run Immediately** where available.
4. Choose **Run Shortcut** → **Payables Tracker — Daily Particulars**.

Use the same private capture token generated in Payables Tracker. Keep it private and replace it in both shortcuts if you revoke it.

## 3. Important behaviour

- The existing incoming Message automation remains separate and unchanged.
- Existing particulars must never be overwritten by a later Shortcut run.
- Cash Book movements with blank particulars are included when they are posted: SMS-linked movements must have inbox status `posted`; manual and settlement movements without an SMS inbox row remain eligible. SMS-linked movements in any other status (for example `ignored`, `declined`, or `needs_review`) are excluded.
- Cash Book rows that already have particulars are not part of the pending queue.
- Each save uses a database transaction: Cash Book particulars and any linked posted SMS inbox particulars are updated atomically; existing values are preserved.
- The Shortcut can only be installed on your iPhone by creating it in Apple Shortcuts; this guide does not contain or expose your private token.
