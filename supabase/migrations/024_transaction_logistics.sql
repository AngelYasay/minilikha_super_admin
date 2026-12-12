-- Add logistics & fulfillment columns to central transactions table
-- Synced from Bead Charms (orders), Crochet Products (transactions), and Clay Figurines (orders).

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS shipping_method TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tracking_number TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS logistics_status TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shipping_address TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shipping_fee NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_date TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS delivery_notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_transactions_tracking_number
  ON public.transactions(tracking_number)
  WHERE tracking_number <> '';
