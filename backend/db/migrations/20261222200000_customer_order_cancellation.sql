-- Customer cancellation for pending Cash on Pickup orders.
-- Cancellation and inventory restoration happen in one transaction.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

CREATE OR REPLACE FUNCTION public.cancel_customer_order(
  p_order_id bigint,
  p_customer_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%rowtype;
  v_line jsonb;
  v_item_id bigint;
  v_qty integer;
  v_item public.menu_items%rowtype;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND customer_id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending orders can be cancelled. Contact support if you need help.' USING ERRCODE = 'P0001';
  END IF;

  -- Only unpaid orders can be cancelled. If a pending Flutterwave attempt
  -- later settles, apply_flutterwave_payment detects the cancelled order and
  -- creates the required automatic refund record rather than reviving it.
  IF v_order.payment_status <> 'unpaid' THEN
    RAISE EXCEPTION 'A paid or expired order cannot be cancelled from this screen.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(COALESCE(v_order.items, '[]'::jsonb))
  LOOP
    v_item_id := NULLIF(v_line->>'menu_item_id', '')::bigint;
    v_qty := NULLIF(v_line->>'quantity', '')::integer;
    IF v_item_id IS NULL OR v_qty IS NULL OR v_qty < 1 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_item
    FROM public.menu_items
    WHERE id = v_item_id AND vendor_id = v_order.vendor_id
    FOR UPDATE;

    -- The item may have been deleted after order creation. Do not fail
    -- cancellation; only restore inventory when the original item remains.
    IF FOUND AND v_item.quantity IS NOT NULL THEN
      UPDATE public.menu_items
      SET quantity = quantity + v_qty
      WHERE id = v_item.id;

      INSERT INTO public.stock_logs(vendor_id, item_id, variant_id, change, reason)
      VALUES (v_order.vendor_id, v_item.id, NULL, v_qty, 'order_cancelled');
    END IF;
  END LOOP;

  UPDATE public.orders
  SET status = 'cancelled',
      cancelled_at = now(),
      cancellation_reason = NULLIF(left(btrim(COALESCE(p_reason, '')), 300), '')
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object('success', true, 'order', to_jsonb(v_order));
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_customer_order(bigint, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_customer_order(bigint, uuid, text) TO service_role;
