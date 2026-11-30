# AI-assisted SMS extraction

The sms-capture Edge Function can optionally use Google Gemini to extract a clean counterparty/merchant and independently classify the account-level transaction direction.

## Configuration

Set these Supabase Edge Function secrets before enabling the AI path:

- GEMINI_API_KEY: a private Google Gemini API key
- GEMINI_SMS_MODEL: optional model override; defaults to gemini-3.5-flash-lite

Do not put the key in the iPhone Shortcut, Android app, repository, or client-side configuration. The key is read only by the Edge Function.

## Data handling

When configured, the complete incoming SMS body is sent to Google Gemini for extraction. SMS messages can contain personal financial information, account suffixes, counterparties, and transaction references. Enable this only if the account owner accepts that processing. The Edge Function retains the original message in the existing restricted SMS review inbox; AI output is stored separately as structured metadata.

## Posting safeguards

- The deterministic parser remains the source of amount, date, account mapping, and initial direction.
- AI returns a structured merchant/counterparty, amount/date cross-check, account/reference cross-check, and credit/debit classification.
- AI and deterministic direction must agree, confidence must be at least 0.90, and the parser must already have a valid direction before AI-assisted auto-posting is allowed.
- Any disagreement, low confidence, missing AI response, or ambiguous direction is routed to manual review.
- AI never changes a deterministic amount or date.
- Unrecognized merchant names use "Unknown merchant"; the full SMS is never used as the merchant fallback.
- Existing Cash Book rows are not rewritten by this feature.

If the AI key is not configured, the existing deterministic capture path remains active. AI metadata status is marked "disabled".
