# SMS AI dry-run test

The authenticated `/dry-run` endpoint runs the deterministic SMS parser and the same optional Google Gemini extractor used by `/capture`, then returns the deterministic result, AI result, and final review decision.

## Safety

- Requires the existing SMS Capture token in `Authorization: Bearer <token>`.
- Accepts only a message body and does not require or resolve a bank account.
- Does not insert/update SMS inbox rows, Cash Book movements, event logs, or particulars.
- Does not return or persist the raw SMS body.
- The SMS body is still sent to Google Gemini when `GEMINI_API_KEY` is configured, just as in live capture. Do not use another person's private SMS without permission.
- A successful dry-run does not prove that the live account mapping, duplicate checks, or posting transaction will succeed.

## Example

```bash
curl -sS -X POST \
  'https://magxbczgrxeypryjborr.supabase.co/functions/v1/sms-capture/dry-run' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer YOUR_EXISTING_SMS_CAPTURE_TOKEN' \
  -d '{"message":"ICICI Bank Acct XX157 debited for Rs 9140.00 on 21-Nov-26; CHETAN RAVINDRA credited. UPI:750372998883. Call 18002662 for dispute."}'
```

Expected response shape includes `mode: "dry_run"`, `writes_performed: false`, `deterministic`, `ai`, `final`, `ai_extraction_status`, and `direction_confirmed`.

## Suggested manual cases

1. Debit with beneficiary credited: account debited; named counterparty credited. Expected final direction: `out` (Debit).
2. Credit with sender debited: account credited; named counterparty debited. Expected final direction: `in` (Credit).
3. Merchant transfer: transfer to a named merchant. Expected merchant is a short name, not the full SMS.
4. Ambiguous direction or disagreement: expected `review` / no direction confirmation; never auto-post from dry-run.
5. Missing AI secret/provider failure: expected `disabled` or `failed`, with deterministic extraction still visible.

