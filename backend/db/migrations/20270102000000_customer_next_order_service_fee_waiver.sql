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

-- Serialize admin grants/resets against checkout, which locks the same auth.users row.
CREATE OR REPLACE FUNCTION public.admin_set_customer_next_order_service_fee_waiver(
  p_customer_id uuid,
  p_active boolean,
  p_admin_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_waiver public.customer_service_fee_waivers%rowtype;
BEGIN
  IF p_customer_id IS NULL OR p_admin_id IS NULL
     OR p_active IS NULL
     OR pg_catalog.length(pg_catalog.btrim(COALESCE(p_reason, ''))) < 5
     OR pg_catalog.length(p_reason) > 500 THEN
    RAISE EXCEPTION 'A customer, admin, action and reason between 5 and 500 characters are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_user_id
  FROM auth.users
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer account not found.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.customer_service_fee_waivers (
    user_id, active, granted_by, granted_at, grant_reason,
    consumed_at, consumed_order_id, updated_at
  )
  VALUES (
    p_customer_id,
    p_active,
    CASE WHEN p_active THEN p_admin_id ELSE NULL END,
    CASE WHEN p_active THEN pg_catalog.now() ELSE NULL END,
    CASE WHEN p_active THEN pg_catalog.left(pg_catalog.btrim(p_reason), 500) ELSE NULL END,
    NULL,
    NULL,
    pg_catalog.now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    active = EXCLUDED.active,
    granted_by = EXCLUDED.granted_by,
    granted_at = EXCLUDED.granted_at,
    grant_reason = EXCLUDED.grant_reason,
    consumed_at = NULL,
    consumed_order_id = NULL,
    updated_at = pg_catalog.now()
  RETURNING * INTO v_waiver;

  RETURN pg_catalog.to_jsonb(v_waiver);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_customer_next_order_service_fee_waiver(uuid, boolean, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_customer_next_order_service_fee_waiver(uuid, boolean, uuid, text)
  TO service_role;
