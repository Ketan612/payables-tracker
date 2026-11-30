alter table public.sms_capture_inbox
  add column if not exists ai_extraction_json jsonb,
  add column if not exists ai_confidence numeric(5,4),
  add column if not exists ai_extraction_status text,
  add column if not exists ai_model text;

alter table public.sms_capture_inbox
  drop constraint if exists sms_capture_inbox_ai_extraction_status_check;
alter table public.sms_capture_inbox
  add constraint sms_capture_inbox_ai_extraction_status_check
  check (ai_extraction_status is null or ai_extraction_status in ('success','review','failed','disabled'));
