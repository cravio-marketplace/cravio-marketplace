-- Vendor-submitted suspicious payment claim reports.
-- Reports are review records only; they never alter order payment status.
CREATE TABLE IF NOT EXISTS public.payment_claim_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id bigint NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  vendor_id uuid NOT NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  report_type text NOT NULL CHECK (report_type IN ('claimed_transfer','payment_pressure','other')),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 10 AND 1000),
  evidence_reference text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','resolved','dismissed')),
  resolution text CHECK (resolution IN ('confirmed_suspicious','not_substantiated','no_action')),
  admin_notes text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_claim_reports_status_created_idx
  ON public.payment_claim_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_claim_reports_vendor_created_idx
  ON public.payment_claim_reports(vendor_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS payment_claim_reports_one_open_per_order_idx
  ON public.payment_claim_reports(order_id)
  WHERE status IN ('open','under_review');

ALTER TABLE public.payment_claim_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_claim_reports FROM anon, authenticated;
GRANT ALL ON public.payment_claim_reports TO service_role;
