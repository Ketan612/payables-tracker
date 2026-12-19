CREATE OR REPLACE FUNCTION public.edit_transaction_aggregate(p_transaction_id uuid, p_title text, p_amount numeric, p_transaction_date date, p_due_date date, p_category text, p_notes text, p_payment_method text, p_payment_account_id uuid, p_payment_card_id uuid, p_splits jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_tx public.transactions%ROWTYPE;
  v_children uuid[] := ARRAY[]::uuid[];
  v_has_splits boolean := false;
  v_has_settlements boolean := false;
  v_splits_changed boolean := false;
  v_source_changed boolean := false;
  v_existing_split_count integer := 0;
  v_input_split_count integer := 0;
  v_split_total numeric := 0;
  v_user_share numeric := NULL;
  v_direction text;
  v_split jsonb;
  v_person_id uuid;
  v_label text;
  v_share numeric;
  v_is_current_user boolean;
  v_child record;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
    INTO v_tx
    FROM public.transactions
   WHERE id = p_transaction_id
     AND user_id = v_user_id
     AND transaction_kind IN ('expense', 'shared_expense')
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found or is not an editable expense';
  END IF;

  IF NULLIF(BTRIM(p_title), '') IS NULL THEN
    RAISE EXCEPTION 'Transaction description is required';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> ROUND(p_amount, 2) THEN
    RAISE EXCEPTION 'Amount must be positive with at most two decimal places';
  END IF;

  IF p_transaction_date IS NULL THEN
    RAISE EXCEPTION 'Transaction date is required';
  END IF;

  IF p_payment_method IS NULL OR p_payment_method NOT IN
     ('bank', 'cash', 'wallet', 'credit_card', 'friend_card', 'other', 'unpaid') THEN
    RAISE EXCEPTION 'Select a valid payment method';
  END IF;

  SELECT COALESCE(ARRAY_AGG(id ORDER BY id), ARRAY[]::uuid[])
    INTO v_children
    FROM public.transactions
   WHERE user_id = v_user_id
     AND related_transaction_id = p_transaction_id
     AND transaction_kind = 'payable';

  SELECT EXISTS (
    SELECT 1 FROM public.transaction_splits
     WHERE user_id = v_user_id AND transaction_id = p_transaction_id
  ) INTO v_has_splits;

  IF v_has_splits AND p_splits IS NULL
     AND p_amount IS DISTINCT FROM v_tx.amount THEN
    RAISE EXCEPTION 'Provide the updated participant shares when changing a shared expense amount';
  END IF;

  IF p_splits IS NOT NULL THEN
    IF jsonb_typeof(p_splits) <> 'array' THEN
      RAISE EXCEPTION 'Participant splits must be an array';
    END IF;

    SELECT COUNT(*), COALESCE(SUM(x.share_amount), 0)
      INTO v_input_split_count, v_split_total
      FROM jsonb_to_recordset(p_splits) AS x(
        person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
      );

    IF v_has_splits AND v_input_split_count = 0 THEN
      RAISE EXCEPTION 'A shared expense must retain at least one participant split';
    END IF;

    IF NOT v_has_splits AND v_input_split_count > 0 THEN
      RAISE EXCEPTION 'This transaction does not have participant splits';
    END IF;

    IF v_input_split_count > 0 THEN
      IF v_split_total <> p_amount THEN
        RAISE EXCEPTION 'Participant shares must total exactly the transaction amount';
      END IF;

      IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_splits) AS x(
          person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
        )
        WHERE x.share_amount IS NULL OR x.share_amount <= 0
           OR x.share_amount <> ROUND(x.share_amount, 2)
           OR NULLIF(BTRIM(x.participant_label), '') IS NULL
           OR x.is_current_user IS NULL
           OR (x.is_current_user AND x.person_id IS NOT NULL)
           OR (NOT x.is_current_user AND x.person_id IS NULL)
      ) THEN
        RAISE EXCEPTION 'Each split needs a valid participant, name and positive amount';
      END IF;

      IF (SELECT COUNT(*) FROM jsonb_to_recordset(p_splits) AS x(
        person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
      ) WHERE x.is_current_user) <> 1 THEN
        RAISE EXCEPTION 'Exactly one split must represent you';
      END IF;

      IF (SELECT COUNT(DISTINCT x.person_id) FROM jsonb_to_recordset(p_splits) AS x(
        person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
      ) WHERE NOT x.is_current_user)
      <>
      (SELECT COUNT(*) FROM jsonb_to_recordset(p_splits) AS x(
        person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
      ) WHERE NOT x.is_current_user) THEN
        RAISE EXCEPTION 'A participant can appear only once in the split';
      END IF;

      IF EXISTS (
        SELECT 1
          FROM jsonb_to_recordset(p_splits) AS x(
            person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
          )
          LEFT JOIN public.people p ON p.id = x.person_id AND p.user_id = v_user_id
         WHERE NOT x.is_current_user AND p.id IS NULL
      ) THEN
        RAISE EXCEPTION 'A selected participant does not belong to your account';
      END IF;

      SELECT x.share_amount INTO v_user_share
        FROM jsonb_to_recordset(p_splits) AS x(
          person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
        )
       WHERE x.is_current_user;
    END IF;

    SELECT COUNT(*) INTO v_existing_split_count
      FROM public.transaction_splits
     WHERE user_id = v_user_id AND transaction_id = p_transaction_id;

    v_splits_changed :=
      v_existing_split_count <> v_input_split_count
      OR EXISTS (
        SELECT 1
          FROM jsonb_to_recordset(p_splits) AS x(
            person_id uuid, participant_label text, share_amount numeric, is_current_user boolean
          )
         WHERE NOT EXISTS (
           SELECT 1 FROM public.transaction_splits s
            WHERE s.user_id = v_user_id AND s.transaction_id = p_transaction_id
              AND s.person_id IS NOT DISTINCT FROM x.person_id
              AND s.participant_label = x.participant_label
              AND s.share_amount = x.share_amount
              AND s.is_current_user = x.is_current_user
         )
      );
  END IF;

  v_source_changed :=
    p_payment_method IS DISTINCT FROM v_tx.payment_method
    OR p_payment_account_id IS DISTINCT FROM v_tx.payment_account_id
    OR p_payment_card_id IS DISTINCT FROM v_tx.payment_card_id;

  v_has_settlements :=
    EXISTS (
      SELECT 1 FROM public.transaction_settlements ts
       WHERE ts.user_id = v_user_id
         AND (ts.transaction_id = p_transaction_id
           OR ts.payable_transaction_id = ANY(v_children)
           OR ts.split_id IN (SELECT s.id FROM public.transaction_splits s
             WHERE s.user_id = v_user_id AND s.transaction_id = p_transaction_id))
    )
    OR EXISTS (
      SELECT 1 FROM public.settlements s
       WHERE s.user_id = v_user_id
         AND (s.transaction_id = p_transaction_id
           OR s.split_id IN (SELECT sp.id FROM public.transaction_splits sp
             WHERE sp.user_id = v_user_id AND sp.transaction_id = p_transaction_id))
    )
    OR EXISTS (
      SELECT 1 FROM public.card_payment_allocations a
       WHERE a.user_id = v_user_id AND a.payable_transaction_id = ANY(v_children)
    );

  IF v_has_settlements AND (
    p_amount IS DISTINCT FROM v_tx.amount OR v_splits_changed OR v_source_changed
  ) THEN
    RAISE EXCEPTION
      'Amount, participant shares and payment source cannot be changed after a settlement or payment has been recorded. Update only the description, date, category or notes.';
  END IF;

  IF CARDINALITY(v_children) > 0 AND v_source_changed THEN
    RAISE EXCEPTION 'Payment source cannot be changed while this expense has a linked payable. Resolve the linked payable first.';
  END IF;

  IF v_tx.payer_type = 'person' AND p_payment_method IS DISTINCT FROM 'other' THEN
    RAISE EXCEPTION 'The original payer is another person. Its payment source cannot be changed here.';
  END IF;

  IF p_payment_method IN ('bank', 'cash', 'wallet') THEN
    IF p_payment_account_id IS NULL OR p_payment_card_id IS NOT NULL THEN
      RAISE EXCEPTION 'Select a valid payment account';
    END IF;
    PERFORM 1 FROM public.bank_accounts
     WHERE id = p_payment_account_id AND user_id = v_user_id
       AND is_active = true AND account_type = p_payment_method;
    IF NOT FOUND THEN RAISE EXCEPTION 'Selected payment account is invalid or inactive'; END IF;
  ELSIF p_payment_method = 'credit_card' THEN
    IF p_payment_card_id IS NULL OR p_payment_account_id IS NOT NULL THEN
      RAISE EXCEPTION 'Select a valid credit card';
    END IF;
    PERFORM 1 FROM public.payment_cards
     WHERE id = p_payment_card_id AND user_id = v_user_id AND is_active = true;
    IF NOT FOUND THEN RAISE EXCEPTION 'Selected credit card is invalid or inactive'; END IF;
  ELSE
    IF p_payment_account_id IS NOT NULL OR p_payment_card_id IS NOT NULL THEN
      RAISE EXCEPTION 'This payment method cannot have a linked account or card';
    END IF;
  END IF;

  UPDATE public.transactions
     SET title = BTRIM(p_title),
         amount = p_amount,
         transaction_date = p_transaction_date,
         due_date = p_due_date,
         category = COALESCE(NULLIF(BTRIM(p_category), ''), 'Other'),
         notes = NULLIF(BTRIM(COALESCE(p_notes, '')), ''),
         payment_method = p_payment_method,
         payment_account_id = p_payment_account_id,
         payment_card_id = p_payment_card_id,
         accounting_cycle = DATE_TRUNC('month', p_transaction_date)::date,
         updated_at = NOW()
   WHERE id = p_transaction_id AND user_id = v_user_id;

  IF p_splits IS NOT NULL AND v_splits_changed THEN
    DELETE FROM public.transaction_splits
     WHERE user_id = v_user_id AND transaction_id = p_transaction_id;

    v_direction := CASE
      WHEN v_tx.payer_type = 'person' THEN 'no_balance'
      WHEN p_payment_method = 'unpaid' THEN 'unclassified'
      ELSE 'person_owes_user'
    END;

    FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits)
    LOOP
      v_share := (v_split->>'share_amount')::numeric;
      v_person_id := NULLIF(v_split->>'person_id', '')::uuid;
      v_label := BTRIM(v_split->>'participant_label');
      v_is_current_user := COALESCE((v_split->>'is_current_user')::boolean, false);

      INSERT INTO public.transaction_splits (
        user_id, transaction_id, person_id, participant_label,
        share_amount, is_current_user, amount_settled, balance_direction
      )
      VALUES (
        v_user_id, p_transaction_id, v_person_id, v_label,
        v_share, v_is_current_user, 0,
        CASE WHEN v_is_current_user THEN 'no_balance' ELSE v_direction END
      );
    END LOOP;
  ELSIF v_has_splits AND v_source_changed THEN
    v_direction := CASE
      WHEN v_tx.payer_type = 'person' THEN 'no_balance'
      WHEN p_payment_method = 'unpaid' THEN 'unclassified'
      ELSE 'person_owes_user'
    END;
    UPDATE public.transaction_splits
       SET balance_direction = CASE WHEN is_current_user THEN 'no_balance' ELSE v_direction END
     WHERE user_id = v_user_id AND transaction_id = p_transaction_id;
  END IF;

  FOR v_child IN
    SELECT id, amount FROM public.transactions
     WHERE user_id = v_user_id AND related_transaction_id = p_transaction_id
       AND transaction_kind = 'payable'
     FOR UPDATE
  LOOP
    UPDATE public.transactions
       SET title = 'Payable - ' || BTRIM(p_title),
           transaction_date = p_transaction_date,
           category = COALESCE(NULLIF(BTRIM(p_category), ''), 'Other'),
           accounting_cycle = DATE_TRUNC('month', p_transaction_date)::date,
           amount = CASE
             WHEN v_tx.payer_type = 'person' AND v_user_share IS NOT NULL THEN v_user_share
             WHEN v_child.amount = v_tx.amount THEN p_amount
             ELSE v_child.amount
           END,
           updated_at = NOW()
     WHERE id = v_child.id AND user_id = v_user_id;
  END LOOP;

  IF v_has_splits OR CARDINALITY(v_children) > 0 THEN
    PERFORM public.recalculate_master_status(p_transaction_id, v_user_id);
  END IF;

  RETURN jsonb_build_object(
    'transaction_id', p_transaction_id,
    'amount', p_amount,
    'splits_updated', COALESCE(v_splits_changed, false),
    'settlement_history_preserved', true
  );
END;
$function$


CREATE OR REPLACE FUNCTION public.delete_transaction_aggregate(p_transaction_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_tx public.transactions%ROWTYPE;
  v_children uuid[] := ARRAY[]::uuid[];
  v_split_ids uuid[] := ARRAY[]::uuid[];
  v_direct_cash_count integer := 0;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_tx FROM public.transactions
   WHERE id = p_transaction_id AND user_id = v_user_id
     AND transaction_kind IN ('expense', 'shared_expense')
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found or is not a deletable expense'; END IF;
  IF v_tx.related_transaction_id IS NOT NULL THEN
    RAISE EXCEPTION 'Linked payable records cannot be deleted independently from this screen';
  END IF;

  SELECT COALESCE(ARRAY_AGG(id ORDER BY id), ARRAY[]::uuid[]) INTO v_children
    FROM public.transactions
   WHERE user_id = v_user_id AND related_transaction_id = p_transaction_id
     AND transaction_kind = 'payable';

  SELECT COALESCE(ARRAY_AGG(id ORDER BY id), ARRAY[]::uuid[]) INTO v_split_ids
    FROM public.transaction_splits
   WHERE user_id = v_user_id AND transaction_id = p_transaction_id;

  IF EXISTS (SELECT 1 FROM public.transactions t
    WHERE t.related_transaction_id = p_transaction_id AND t.user_id <> v_user_id) THEN
    RAISE EXCEPTION 'A linked record has an unexpected owner. Deletion was blocked.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.transactions t
    WHERE t.related_transaction_id = p_transaction_id AND t.user_id = v_user_id
      AND t.transaction_kind <> 'payable') THEN
    RAISE EXCEPTION 'This transaction has a linked record that is not a payable. Deletion was blocked.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.transactions t
    WHERE t.user_id = v_user_id AND t.related_transaction_id = ANY(v_children)) THEN
    RAISE EXCEPTION 'A linked payable has further dependent transactions. Resolve them before deletion.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.transaction_settlements ts
    WHERE ts.user_id = v_user_id
      AND (ts.transaction_id = p_transaction_id
        OR ts.payable_transaction_id = ANY(v_children)
        OR ts.split_id = ANY(v_split_ids)))
     OR EXISTS (SELECT 1 FROM public.settlements s
    WHERE s.user_id = v_user_id
      AND (s.transaction_id = p_transaction_id OR s.transaction_id = ANY(v_children)
      OR s.split_id = ANY(v_split_ids))) THEN
    RAISE EXCEPTION 'Settlement history exists for this transaction. Deletion is blocked to preserve the payment audit trail.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.transaction_splits sp
    WHERE sp.user_id = v_user_id AND sp.id = ANY(v_split_ids)
      AND sp.amount_settled > 0) THEN
    RAISE EXCEPTION 'A participant balance is marked as settled. Deletion is blocked because its payment history is incomplete.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.transactions p
    WHERE p.user_id = v_user_id AND p.id = ANY(v_children)
      AND p.status IN ('partially_paid', 'paid', 'settled')) THEN
    RAISE EXCEPTION 'A linked payable is marked as paid. Deletion is blocked to protect its payment history.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.card_payment_allocations a
    WHERE a.user_id = v_user_id AND a.payable_transaction_id = ANY(v_children)) THEN
    RAISE EXCEPTION 'A linked payable is allocated to a credit-card payment. Preserve the payment and resolve its allocation before deletion.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.mutual_adjustments ma
    WHERE ma.user_id = v_user_id
      AND (ma.receivable_transaction_id = p_transaction_id
        OR ma.payable_transaction_id = p_transaction_id
        OR ma.receivable_transaction_id = ANY(v_children)
        OR ma.payable_transaction_id = ANY(v_children))) THEN
    RAISE EXCEPTION 'This transaction is part of a mutual adjustment. Resolve the adjustment before deletion.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.recurring_payment_occurrences ro
    WHERE ro.user_id = v_user_id
      AND (ro.generated_transaction_id = p_transaction_id
        OR ro.generated_transaction_id = ANY(v_children))) THEN
    RAISE EXCEPTION 'This transaction was generated by a recurring schedule. Resolve the occurrence before deletion.';
  END IF;

  SELECT COUNT(*) INTO v_direct_cash_count
    FROM public.cash_movements cm
   WHERE cm.user_id = v_user_id AND cm.transaction_id = p_transaction_id
     AND cm.movement_type = 'other' AND cm.description LIKE 'Expense - %'
     AND cm.settlement_id IS NULL AND cm.card_statement_id IS NULL
     AND cm.settlement_batch_id IS NULL AND cm.transfer_group_id IS NULL;

  IF v_direct_cash_count > 1 THEN
    RAISE EXCEPTION 'Multiple Cash Book movements are linked to this expense. Review them before deletion.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.cash_movements cm
    WHERE cm.user_id = v_user_id
      AND ((cm.transaction_id = p_transaction_id AND NOT (
        cm.movement_type = 'other' AND cm.description LIKE 'Expense - %'
        AND cm.settlement_id IS NULL AND cm.card_statement_id IS NULL
        AND cm.settlement_batch_id IS NULL AND cm.transfer_group_id IS NULL))
        OR cm.transaction_id = ANY(v_children))) THEN
    RAISE EXCEPTION 'A linked Cash Book movement is not exclusively owned by this expense. Deletion was blocked.';
  END IF;

  DELETE FROM public.cash_movements
   WHERE user_id = v_user_id AND transaction_id = p_transaction_id
     AND movement_type = 'other' AND description LIKE 'Expense - %'
     AND settlement_id IS NULL AND card_statement_id IS NULL
     AND settlement_batch_id IS NULL AND transfer_group_id IS NULL;

  DELETE FROM public.transactions WHERE user_id = v_user_id AND id = ANY(v_children);
  DELETE FROM public.transactions WHERE user_id = v_user_id AND id = p_transaction_id;

  RETURN jsonb_build_object(
    'transaction_id', p_transaction_id, 'deleted', true,
    'deleted_payables', CARDINALITY(v_children),
    'deleted_direct_cash_movements', v_direct_cash_count
  );
END;
$function$


REVOKE ALL ON FUNCTION public.edit_transaction_aggregate(uuid, text, numeric, date, date, text, text, text, uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_transaction_aggregate(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_transaction_aggregate(uuid, text, numeric, date, date, text, text, text, uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_transaction_aggregate(uuid) TO authenticated;
