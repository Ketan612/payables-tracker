-- Fix the PL/pgSQL alias collision with the implicit FOUND variable.
create or replace function public.admin_search_sms_captures(p_query text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
  v_result jsonb;
begin
  if auth.uid() is null
     or lower(coalesce(auth.jwt() ->> 'email', '')) <> 'ketansoni8@gmail.com' then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if char_length(v_query) < 2 or char_length(v_query) > 120 then
    raise exception 'Search must be between 2 and 120 characters' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(to_jsonb(matches) order by matches.received_at desc), '[]'::jsonb)
    into v_result
  from (
    select
      i.id as inbox_id, i.user_id, p.display_name, i.sms_sender,
      i.account_identifier, i.account_id, ba.account_name,
      i.reference_number, i.internal_reference, i.parsed_amount,
      i.parsed_direction, i.parsed_date, i.parsed_description,
      i.status, i.review_decision, i.received_at, i.reviewed_at,
      i.parse_reason, i.movement_id, cm.movement_date,
      cm.direction as movement_direction, cm.amount as movement_amount,
      cm.movement_type, cm.description as movement_description,
      cm.particulars, cm.sms_reference_number, cm.transaction_id,
      cm.settlement_id, cm.card_statement_id, cm.transfer_group_id,
      cm.settlement_batch_id,
      (select count(*) from public.sms_capture_inbox ix
        where ix.id = i.id or (i.movement_id is not null and ix.movement_id = i.movement_id)) as linked_inbox_count,
      ((i.status = 'posted' and cm.id is null) or (cm.id is not null and (
        cm.movement_type <> 'sms_auto' or cm.transaction_id is not null
        or cm.settlement_id is not null or cm.card_statement_id is not null
        or cm.transfer_group_id is not null or cm.settlement_batch_id is not null
      ))) as deletion_blocked,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', ev.id, 'outcome', ev.outcome, 'event_type', ev.event_type,
          'created_at', ev.created_at, 'request_id', ev.request_id
        ) order by ev.created_at desc)
        from public.sms_capture_events ev
        where ev.source_record_id = i.id
           or (i.movement_id is not null and ev.source_record_id in (
             select ix.id from public.sms_capture_inbox ix where ix.movement_id = i.movement_id
           ))
      ), '[]'::jsonb) as linked_events
    from public.sms_capture_inbox i
    left join public.profiles p on p.id = i.user_id
    left join public.bank_accounts ba on ba.id = i.account_id and ba.user_id = i.user_id
    left join public.cash_movements cm on cm.id = i.movement_id and cm.user_id = i.user_id
    where
      i.reference_number ilike '%' || v_query || '%'
      or i.internal_reference ilike '%' || v_query || '%'
      or i.account_identifier ilike '%' || v_query || '%'
      or i.sms_sender ilike '%' || v_query || '%'
      or i.parsed_description ilike '%' || v_query || '%'
      or i.parsed_direction ilike '%' || v_query || '%'
      or i.parsed_amount::text ilike '%' || v_query || '%'
      or i.parsed_date::text ilike '%' || v_query || '%'
      or i.user_id::text ilike '%' || v_query || '%'
      or cm.sms_reference_number ilike '%' || v_query || '%'
      or cm.reference_note ilike '%' || v_query || '%'
      or cm.description ilike '%' || v_query || '%'
      or cm.particulars ilike '%' || v_query || '%'
      or cm.amount::text ilike '%' || v_query || '%'
      or cm.movement_date::text ilike '%' || v_query || '%'
  ) matches;

  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_result), 'items', v_result);
end;
$$;
