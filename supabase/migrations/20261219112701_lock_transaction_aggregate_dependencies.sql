DO $migration$
DECLARE
  v_edit text;
  v_delete text;
  v_before text;
BEGIN
  SELECT pg_get_functiondef(
    'public.edit_transaction_aggregate(uuid,text,numeric,date,date,text,text,text,uuid,uuid,jsonb)'::regprocedure
  ) INTO v_edit;
  v_before := v_edit;

  v_edit := replace(
    v_edit,
    'SELECT EXISTS (' || E'\n    SELECT 1 FROM public.transaction_splits',
    'PERFORM 1 FROM public.transactions WHERE user_id = v_user_id AND id = ANY(v_children) FOR UPDATE;' || E'\n' ||
    '  PERFORM 1 FROM public.transaction_splits WHERE user_id = v_user_id AND transaction_id = p_transaction_id FOR UPDATE;' || E'\n' ||
    '  PERFORM 1 FROM public.cash_movements WHERE user_id = v_user_id AND transaction_id = p_transaction_id FOR UPDATE;' || E'\n\n' ||
    '  SELECT EXISTS (' || E'\n    SELECT 1 FROM public.transaction_splits'
  );
  IF v_edit = v_before THEN
    RAISE EXCEPTION 'Could not add edit RPC aggregate row locks';
  END IF;
  EXECUTE v_edit;

  SELECT pg_get_functiondef('public.delete_transaction_aggregate(uuid)'::regprocedure)
    INTO v_delete;
  v_before := v_delete;

  v_delete := replace(
    v_delete,
    '   WHERE user_id = v_user_id AND transaction_id = p_transaction_id;' || E'\n\n  IF EXISTS (SELECT 1 FROM public.transactions t',
    '   WHERE user_id = v_user_id AND transaction_id = p_transaction_id;' || E'\n\n' ||
    '  PERFORM 1 FROM public.transactions WHERE user_id = v_user_id AND id = ANY(v_children) FOR UPDATE;' || E'\n' ||
    '  PERFORM 1 FROM public.transaction_splits WHERE user_id = v_user_id AND transaction_id = p_transaction_id FOR UPDATE;' || E'\n' ||
    '  PERFORM 1 FROM public.cash_movements WHERE user_id = v_user_id AND (transaction_id = p_transaction_id OR transaction_id = ANY(v_children)) FOR UPDATE;' || E'\n\n' ||
    '  IF EXISTS (SELECT 1 FROM public.transactions t'
  );
  IF v_delete = v_before THEN
    RAISE EXCEPTION 'Could not add delete RPC aggregate row locks';
  END IF;
  EXECUTE v_delete;
END
$migration$;
