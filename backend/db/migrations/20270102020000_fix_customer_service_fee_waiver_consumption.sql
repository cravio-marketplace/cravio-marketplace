-- Fix one-time service-fee waiver consumption ordering.
-- Apply the waiver before insert, but only record the order reference after it exists.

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

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_customer_next_order_service_fee_waiver()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.customer_id IS NULL OR COALESCE(NEW.service_fee, 0) <> 0 THEN
    RETURN NEW;
  END IF;

  UPDATE public.customer_service_fee_waivers
  SET active = false,
      consumed_at = pg_catalog.now(),
      consumed_order_id = NEW.id,
      updated_at = pg_catalog.now()
  WHERE user_id = NEW.customer_id
    AND active = true;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_customer_next_order_service_fee_waiver()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_customer_next_order_service_fee_waiver()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS apply_customer_next_order_service_fee_waiver ON public.orders;
CREATE TRIGGER apply_customer_next_order_service_fee_waiver
BEFORE INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.apply_customer_next_order_service_fee_waiver();

DROP TRIGGER IF EXISTS consume_customer_next_order_service_fee_waiver ON public.orders;
CREATE TRIGGER consume_customer_next_order_service_fee_waiver
AFTER INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.consume_customer_next_order_service_fee_waiver();
