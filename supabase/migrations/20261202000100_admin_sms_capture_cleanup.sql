-- Admin-only, auditable cleanup of an incorrectly captured SMS transaction.
-- The functions explicitly validate the authenticated administrator; SECURITY DEFINER
-- is used only for the narrow cross-user lookup/delete operations.

create table if not exists public.sms_capture_admin_deletion_audit (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references auth.users(id) on delete restrict,
  affected_user_id uuid not null references auth.users(id) on delete restrict,
  inbox_ids uuid[] not null,
  movement_id uuid,
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  record_snapshot jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.sms_capture_admin_deletion_audit enable row level security;
revoke all on public.sms_capture_admin_deletion_audit from anon, authenticated;
grant select, insert on public.sms_capture_admin_deletion_audit to service_role;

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

  select coalesce(jsonb_agg(to_jsonb(found) order by found.received_at desc), '[]'::jsonb)
    into v_result
  from (
    select
      i.id as inbox_id,
      i.user_id,
      p.display_name,
      i.sms_sender,
      i.account_identifier,
      i.account_id,
      ba.account_name,
      i.reference_number,
      i.internal_reference,
      i.parsed_amount,
      i.parsed_direction,
      i.parsed_date,
      i.parsed_description,
      i.status,
      i.review_decision,
      i.received_at,
      i.reviewed_at,
      i.parse_reason,
      i.movement_id,
      cm.movement_date,
      cm.direction as movement_direction,
      cm.amount as movement_amount,
      cm.movement_type,
      cm.description as movement_description,
      cm.particulars,
      cm.sms_reference_number,
      cm.transaction_id,
      cm.settlement_id,
      cm.card_statement_id,
      cm.transfer_group_id,
      cm.settlement_batch_id,
      (select count(*) from public.sms_capture_inbox ix
        where ix.id = i.id or (i.movement_id is not null and ix.movement_id = i.movement_id)) as linked_inbox_count,
      ((i.status = 'posted' and cm.id is null) or (cm.id is not null and (
        cm.movement_type <> 'sms_auto'
        or cm.transaction_id is not null
        or cm.settlement_id is not null
        or cm.card_statement_id is not null
        or cm.transfer_group_id is not null
        or cm.settlement_batch_id is not null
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
  ) found;

  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_result), 'items', v_result);
end;
$$;

create or replace function public.admin_delete_sms_capture(p_inbox_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_inbox public.sms_capture_inbox%rowtype;
  v_movement public.cash_movements%rowtype;
  v_has_movement boolean := false;
  v_inbox_ids uuid[];
  v_snapshot jsonb;
  v_deleted_events integer := 0;
  v_deleted_inbox integer := 0;
  v_deleted_movements integer := 0;
  v_audit_id uuid;
begin
  if v_admin is null
     or lower(coalesce(auth.jwt() ->> 'email', '')) <> 'ketansoni8@gmail.com' then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_inbox_id is null then
    raise exception 'A specific SMS inbox record is required' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10
     or char_length(btrim(p_reason)) > 500 then
    raise exception 'Deletion reason must be between 10 and 500 characters' using errcode = '22023';
  end if;

  select * into v_inbox
  from public.sms_capture_inbox
  where id = p_inbox_id
  for update;

  if not found then
    raise exception 'SMS capture record not found' using errcode = 'P0002';
  end if;

  v_inbox_ids := array[v_inbox.id];

  if v_inbox.status = 'posted' and v_inbox.movement_id is null then
    raise exception 'Deletion blocked: posted capture has no linked cash movement; investigate before cleanup' using errcode = '23514';
  end if;

  if v_inbox.movement_id is not null then
    select * into v_movement
    from public.cash_movements
    where id = v_inbox.movement_id and user_id = v_inbox.user_id
    for update;
    v_has_movement := found;
    if not v_has_movement and v_inbox.status = 'posted' then
      raise exception 'Deletion blocked: linked cash movement is missing; investigate before cleanup' using errcode = '23514';
    end if;

    if v_has_movement then
      if v_movement.movement_type <> 'sms_auto'
         or v_movement.transaction_id is not null
         or v_movement.settlement_id is not null
         or v_movement.card_statement_id is not null
         or v_movement.transfer_group_id is not null
         or v_movement.settlement_batch_id is not null then
        raise exception 'Deletion blocked: this movement is not an unlinked SMS-only cash movement' using errcode = '23514';
      end if;

      -- Include only inbox records directly linked by movement_id, never records
      -- that merely share a bank reference number.
      select coalesce(array_agg(id), array[v_inbox.id]::uuid[])
        into v_inbox_ids
      from public.sms_capture_inbox
      where id = v_inbox.id or movement_id = v_movement.id;

      -- Refuse if any non-SMS financial movement is tied to the same transfer group.
      if exists (
        select 1 from public.cash_movements other
        where other.user_id = v_movement.user_id
          and other.id <> v_movement.id
          and v_movement.transfer_group_id is not null
          and other.transfer_group_id = v_movement.transfer_group_id
      ) then
        raise exception 'Deletion blocked: movement belongs to a transfer group' using errcode = '23514';
      end if;
    end if;
  end if;

  select jsonb_build_object(
    'inbox_records', coalesce((
      select jsonb_agg(to_jsonb(i)) from public.sms_capture_inbox i where i.id = any(v_inbox_ids)
    ), '[]'::jsonb),
    'cash_movement', case when v_has_movement then to_jsonb(v_movement) else null end,
    'events', coalesce((
      select jsonb_agg(to_jsonb(e)) from public.sms_capture_events e where e.source_record_id = any(v_inbox_ids)
    ), '[]'::jsonb)
  ) into v_snapshot;

  insert into public.sms_capture_admin_deletion_audit
    (admin_user_id, affected_user_id, inbox_ids, movement_id, reason, record_snapshot)
  values
    (v_admin, v_inbox.user_id, v_inbox_ids,
     case when v_has_movement then v_movement.id else null end,
     btrim(p_reason), v_snapshot)
  returning id into v_audit_id;

  delete from public.sms_capture_events where source_record_id = any(v_inbox_ids);
  get diagnostics v_deleted_events = row_count;

  if v_has_movement then
    delete from public.cash_movements
    where id = v_movement.id and user_id = v_inbox.user_id;
    get diagnostics v_deleted_movements = row_count;
    if v_deleted_movements <> 1 then
      raise exception 'Cash movement changed during deletion; no records were removed' using errcode = '40001';
    end if;
  end if;

  delete from public.sms_capture_inbox where id = any(v_inbox_ids);
  get diagnostics v_deleted_inbox = row_count;

  return jsonb_build_object(
    'ok', true, 'audit_id', v_audit_id,
    'deleted_inbox_count', v_deleted_inbox,
    'deleted_event_count', v_deleted_events,
    'deleted_movement_count', v_deleted_movements,
    'affected_user_id', v_inbox.user_id,
    'movement_id', case when v_has_movement then v_movement.id else null end
  );
end;
$$;

revoke all on function public.admin_search_sms_captures(text) from public, anon;
revoke all on function public.admin_delete_sms_capture(uuid, text) from public, anon;
grant execute on function public.admin_search_sms_captures(text) to authenticated;
grant execute on function public.admin_delete_sms_capture(uuid, text) to authenticated;
