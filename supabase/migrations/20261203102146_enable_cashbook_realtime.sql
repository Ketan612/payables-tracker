-- Enable owner-scoped Postgres Changes notifications for the Cash Book UI.
-- Realtime applies the existing table RLS policies to authenticated subscribers.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'cash_movements'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cash_movements;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'cashbook_opening_balances'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cashbook_opening_balances;
  END IF;
END $$;

-- Include owner_id in old row images so user-scoped DELETE events can be filtered.
ALTER TABLE public.cash_movements REPLICA IDENTITY FULL;
ALTER TABLE public.cashbook_opening_balances REPLICA IDENTITY FULL;
