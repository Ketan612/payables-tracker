-- Allow users to rename their own custom expense categories.
-- Historical transactions using the old category label are updated atomically.
create or replace function public.rename_expense_category(
  p_category_id uuid,
  p_name text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_old_name text;
  v_new_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_updated_count integer := 0;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if char_length(v_new_name) < 2 or char_length(v_new_name) > 40 then
    raise exception 'Category name must be between 2 and 40 characters';
  end if;

  select name
    into v_old_name
  from public.expense_categories
  where id = p_category_id
    and user_id = v_user_id
    and is_default = false
  for update;

  if not found then
    raise exception 'Custom category not found or cannot be edited';
  end if;

  update public.expense_categories
  set name = v_new_name
  where id = p_category_id
    and user_id = v_user_id
    and is_default = false;

  update public.transactions
  set category = v_new_name,
      updated_at = now()
  where user_id = v_user_id
    and category = v_old_name;

  get diagnostics v_updated_count = row_count;
  return v_updated_count;
end;
$function$;

revoke all on function public.rename_expense_category(uuid, text) from public, anon;
grant execute on function public.rename_expense_category(uuid, text) to authenticated;
