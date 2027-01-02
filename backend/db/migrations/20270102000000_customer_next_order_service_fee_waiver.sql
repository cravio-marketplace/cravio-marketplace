-- One-time, admin-granted customer service-fee waiver.
-- The BEFORE INSERT trigger applies and consumes the waiver in the same transaction
-- as order creation, so failed checkout never burns the waiver.
CREATE TABLE IF NOT EXISTS public.customer_service_fee_waivers (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT false,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz,
  grant_reason text,
  consumed_at timestamptz,
  consumed_order_id bigint REFERENCES public.orders(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.customer_service_fee_waivers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_service_fee_waivers FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.customer_service_fee_waivers TO service_role;

CREATE OR REPLACE FUNCTION public.apply_customer_next_order_service_fee_waiver()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_waiver public.customer_service_fee_waivers%rowtype;
BEGIN
  IF NEW.customer_id IS NULL OR COALESCE(NEW.service_fee, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_waiver
  FROM public.customer_service_fee_waivers
  WHERE user_id = NEW.customer_id AND active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  NEW.service_fee := 0;
  NEW.total_price := NEW.subtotal_price;

  UPDATE public.customer_service_fee_waivers
  SET active = false,
      consumed_at = pg_catalog.now(),
      consumed_order_id = NEW.id,
      updated_at = pg_catalog.now()
  WHERE user_id = NEW.customer_id;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_customer_next_order_service_fee_waiver()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS apply_customer_next_order_service_fee_waiver ON public.orders;
CREATE TRIGGER apply_customer_next_order_service_fee_waiver
BEFORE INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.apply_customer_next_order_service_fee_waiver();
