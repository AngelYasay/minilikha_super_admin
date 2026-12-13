-- Replace transaction status 'Failed' with 'Cancelled' in central database

DO $$
DECLARE
  con_name TEXT;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'transactions'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS %I;', con_name);
  END LOOP;
END $$;

UPDATE public.transactions
   SET status = 'Cancelled'
 WHERE status = 'Failed';

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_status_check
  CHECK (status IN ('Success', 'Pending', 'Cancelled'));

CREATE OR REPLACE FUNCTION public.trg_notify_new_sale_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, minilikha_internal, pg_temp
AS $function$
DECLARE
  time_str TEXT := 'Today, ' || to_char(NOW() AT TIME ZONE 'Asia/Manila', 'FMHH12:MI AM');
BEGIN
  INSERT INTO minilikha_internal.notifications (text, type, nav, unread, time_label, ref_type, ref_id, ref_tab)
  VALUES (
    'New ' || lower(NEW.status) || ' sale ' || NEW.invoice_no || ' for ' || NEW.customer_name || ' (' || NEW.org_name || ').',
    CASE WHEN NEW.status = 'Cancelled' THEN 'warning' ELSE 'success' END,
    'transactions',
    TRUE,
    time_str,
    'transactions',
    COALESCE(NULLIF(NEW.invoice_no, ''), NEW.id::text),
    NULL
  );
  RETURN NEW;
END;
$function$;
