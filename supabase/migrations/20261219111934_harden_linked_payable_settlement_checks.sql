DO $migration$
DECLARE
  v_edit text;
  v_delete text;
  v_original text;
BEGIN
  SELECT pg_get_functiondef(
    'public.edit_transaction_aggregate(uuid,text,numeric,date,date,text,text,text,uuid,uuid,jsonb)'::regprocedure
  ) INTO v_edit;
  v_original := v_edit;

  v_edit := replace(
    v_edit,
    'OR ts.payable_transaction_id = ANY(v_children)',
    'OR ts.transaction_id = ANY(v_children)' || E'\n           OR ts.payable_transaction_id = ANY(v_children)'
  );
  v_edit := replace(
    v_edit,
    'OR s.split_id IN (',
    'OR s.transaction_id = ANY(v_children)' || E'\n           OR s.split_id IN ('
  );
  IF v_edit = v_original THEN
    RAISE EXCEPTION 'Could not harden edit RPC linked-settlement checks';
  END IF;
  EXECUTE v_edit;

  SELECT pg_get_functiondef('public.delete_transaction_aggregate(uuid)'::regprocedure)
    INTO v_delete;
  v_original := v_delete;

  v_delete := replace(
    v_delete,
    'OR ts.payable_transaction_id = ANY(v_children)',
    'OR ts.transaction_id = ANY(v_children)' || E'\n        OR ts.payable_transaction_id = ANY(v_children)'
  );
  v_delete := replace(
    v_delete,
    'OR s.split_id = ANY(v_split_ids)',
    'OR s.transaction_id = ANY(v_children)' || E'\n      OR s.split_id = ANY(v_split_ids)'
  );
  IF v_delete = v_original THEN
    RAISE EXCEPTION 'Could not harden delete RPC linked-settlement checks';
  END IF;
  EXECUTE v_delete;
END
$migration$;
