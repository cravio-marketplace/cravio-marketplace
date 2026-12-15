-- Track each settlement receipt/reference independently so repeated partial payments
-- retain their own audit trail. All monetary values remain integer kobo.
CREATE TABLE IF NOT EXISTS public.vendor_settlement_receipts (
  id bigserial PRIMARY KEY,
  settlement_id bigint NOT NULL REFERENCES public.vendor_settlements(id) ON DELETE CASCADE,
  reference text NOT NULL CHECK (char_length(btrim(reference)) BETWEEN 2 AND 120),
  reference_date timestamptz NOT NULL DEFAULT now(),
  recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  notes text,
  UNIQUE (settlement_id, reference)
);

CREATE INDEX IF NOT EXISTS vendor_settlement_receipts_settlement_idx
  ON public.vendor_settlement_receipts(settlement_id, recorded_at DESC);

ALTER TABLE public.vendor_settlement_receipts ENABLE ROW LEVEL SECURITY;

-- Refresh statement totals whenever the atomic settlement RPC applies a payment.
-- This keeps the statement's period totals current when later-completed orders
-- enter an already-existing weekly settlement period.
CREATE OR REPLACE FUNCTION public.refresh_vendor_settlement_period_totals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  SELECT
    COALESCE(SUM(o.total_price), 0),
    COALESCE(SUM(o.service_fee), 0),
    COALESCE(SUM(o.commission_amount), 0)
  INTO
    NEW.gross_cash_collected_kobo,
    NEW.service_fee_due_kobo,
    NEW.commission_due_kobo
  FROM public.orders o
  WHERE o.vendor_id = NEW.vendor_id
    AND o.payment_method = 'cash'
    AND o.status = 'completed'
    AND o.completed_at >= NEW.period_start
    AND o.completed_at < NEW.period_end;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS vendor_settlement_refresh_period_totals
  ON public.vendor_settlements;

CREATE TRIGGER vendor_settlement_refresh_period_totals
BEFORE UPDATE OF online_earnings_offset_kobo, cash_remitted_kobo
ON public.vendor_settlements
FOR EACH ROW
EXECUTE FUNCTION public.refresh_vendor_settlement_period_totals();
