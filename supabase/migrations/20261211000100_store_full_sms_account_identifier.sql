-- Persist the complete SMS-visible account identifier on bank_accounts.
-- Mapping changes are atomic to avoid partial updates between account and rule tables.
create or replace function public.create_bank_account_with_sms_mapping(
  p_account_name text, p_account_type text, p_last_four text, p_identifier text
)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  v_user_id uuid := auth.uid();
  v_account_id uuid;
  v_identifier text := regexp_replace(upper(coalesce(p_identifier, '')), '[^0-9]', '', 'g');
  v_account_type text := lower(trim(coalesce(p_account_type, 'bank')));
  v_last_four text := right(regexp_replace(coalesce(p_last_four, ''), '[^0-9]', '', 'g'), 4);
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if length(trim(coalesce(p_account_name, ''))) not between 1 and 80 then raise exception 'Account name must be between 1 and 80 characters' using errcode = '22023'; end if;
  if v_identifier = '' or length(v_identifier) > 40 then raise exception 'A valid SMS account identifier is required' using errcode = '22023'; end if;
  if v_account_type not in ('bank', 'cash', 'wallet / upi', 'other') then raise exception 'Unsupported account type' using errcode = '22023'; end if;
  if exists (select 1 from public.sms_capture_account_rules where user_id = v_user_id and sender = '__account__:' || v_identifier) then
    raise exception 'This SMS identifier is already mapped to an account' using errcode = '23505';
  end if;
  insert into public.bank_accounts(user_id, account_name, account_type, last_four, account_identifier, notes, is_active)
  values (v_user_id, trim(p_account_name), v_account_type, nullif(v_last_four, ''), v_identifier, 'Created from SMS Account Mapping', true)
  returning id into v_account_id;
  insert into public.sms_capture_account_rules(user_id, sender, account_identifier, account_id)
  values (v_user_id, '__account__:' || v_identifier, v_identifier, v_account_id);
  return v_account_id;
end;
$$;
revoke all on function public.create_bank_account_with_sms_mapping(text, text, text, text) from public;
grant execute on function public.create_bank_account_with_sms_mapping(text, text, text, text) to authenticated;

create or replace function public.save_bank_account_sms_mapping(
  p_account_id uuid, p_identifier text, p_mapping_id uuid default null
)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  v_user_id uuid := auth.uid();
  v_identifier text := regexp_replace(upper(coalesce(p_identifier, '')), '[^0-9]', '', 'g');
  v_sender text;
  v_existing_id uuid;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_account_id is null or v_identifier = '' or length(v_identifier) > 40 then
    raise exception 'Select an account and enter a valid SMS identifier' using errcode = '22023';
  end if;
  if not exists (select 1 from public.bank_accounts where id = p_account_id and user_id = v_user_id and is_active = true) then
    raise exception 'Account not found or inactive' using errcode = '42501';
  end if;
  v_sender := '__account__:' || v_identifier;
  select id into v_existing_id from public.sms_capture_account_rules where user_id = v_user_id and sender = v_sender;
  if v_existing_id is not null and v_existing_id is distinct from p_mapping_id then
    raise exception 'This SMS identifier is already mapped. Edit the existing mapping instead.' using errcode = '23505';
  end if;
  update public.bank_accounts set account_identifier = v_identifier, updated_at = now()
  where id = p_account_id and user_id = v_user_id;
  if p_mapping_id is null then
    insert into public.sms_capture_account_rules(user_id, sender, account_identifier, account_id)
    values (v_user_id, v_sender, v_identifier, p_account_id) returning id into v_existing_id;
  else
    update public.sms_capture_account_rules set sender = v_sender, account_identifier = v_identifier, account_id = p_account_id
    where id = p_mapping_id and user_id = v_user_id returning id into v_existing_id;
    if v_existing_id is null then raise exception 'SMS mapping not found' using errcode = 'P0002'; end if;
  end if;
  return v_existing_id;
end;
$$;
revoke all on function public.save_bank_account_sms_mapping(uuid, text, uuid) from public;
grant execute on function public.save_bank_account_sms_mapping(uuid, text, uuid) to authenticated;
