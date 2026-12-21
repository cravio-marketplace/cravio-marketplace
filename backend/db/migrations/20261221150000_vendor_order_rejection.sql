-- Vendor order rejection metadata. The API permits rejection only from pending.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS rejection_reason text,
  ADD COLUMN IF NOT EXISTS rejected_at timestamptz;

CREATE INDEX IF NOT EXISTS orders_vendor_status_created_idx
  ON public.orders (vendor_id, status, created_at DESC);
