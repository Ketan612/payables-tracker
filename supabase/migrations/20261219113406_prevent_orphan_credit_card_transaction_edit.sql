DO $migration$
DECLARE
  v_edit text;
  v_before text;
BEGIN
  SELECT pg_get_functiondef(
    'public.edit_transaction_aggregate(uuid,text,numeric,date,date,text,text,text,uuid,uuid,jsonb)'::regprocedure
  ) INTO v_edit;
  v_before := v_edit;

  v_edit := replace(
    v_edit,
    '     AND transaction_kind = ''payable'';' || E'\n\n  PERFORM 1 FROM public.transactions',
    '     AND transaction_kind = ''payable'';' || E'\n\n' ||
    '  IF p_payment_method = ''credit_card''' || E'\n' ||
    '     AND v_tx.payment_method IS DISTINCT FROM ''credit_card''' || E'\n' ||
    '     AND cardinality(v_children) = 0 THEN' || E'\n' ||
    '    RAISE EXCEPTION ''Changing an existing transaction to a credit card requires creating its linked payable; add a new credit-card transaction instead'';' || E'\n' ||
    '  END IF;' || E'\n\n' ||
    '  PERFORM 1 FROM public.transactions'
  );
  IF v_edit = v_before THEN
    RAISE EXCEPTION 'Could not add credit-card payable guard';
  END IF;
  EXECUTE v_edit;
END
$migration$;
