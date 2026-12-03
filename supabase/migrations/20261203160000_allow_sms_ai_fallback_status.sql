-- Allow the deterministic fallback state used when Gemini is unavailable.
ALTER TABLE public.sms_capture_inbox
  DROP CONSTRAINT IF EXISTS sms_capture_inbox_ai_extraction_status_check;

ALTER TABLE public.sms_capture_inbox
  ADD CONSTRAINT sms_capture_inbox_ai_extraction_status_check
  CHECK (
    ai_extraction_status IS NULL
    OR ai_extraction_status = ANY (ARRAY['success', 'review', 'failed', 'disabled', 'fallback']::text[])
  );
