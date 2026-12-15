-- Preserve item-level preparation notes in the transactional checkout snapshot.
-- Replaces the existing fee-aware UUID RPC without changing its signature or fee logic.
CREATE OR REPLACE FUNCTION public.create_customer_order_with_stock(
  p_vendor_id uuid,
  p_customer_id uuid,
  p_client_order_id uuid,
  p_student_name text,
  p_student_phone text,
  p_pickup_point text,
  p_pickup_instructions text,
  p_items jsonb,
  p_service_fee_rate_bps integer,
  p_service_fee_min_kobo bigint,
  p_service_fee_max_kobo bigint,
  p_first_order_fee_waived boolean,
  p_commission_rate_bps integer,
  p_commission_free_days integer,
  p_cash_owed_cap_kobo bigint,
  p_settlement_due_days integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.orders%rowtype;
  v_line jsonb;
  v_item_id integer;
  v_qty integer;
  v_item public.menu_items%rowtype;
  v_order_items jsonb := '[]'::jsonb;
  v_subtotal bigint := 0;
  v_service_fee bigint := 0;
  v_commission bigint := 0;
  v_total bigint := 0;
  v_order public.orders%rowtype;
  v_first_order boolean;
  v_activated_at timestamptz;
  v_outstanding bigint := 0;
  v_overdue boolean := false;
BEGIN
  IF p_service_fee_rate_bps < 0 OR p_service_fee_min_kobo < 0
     OR p_service_fee_max_kobo < p_service_fee_min_kobo
     OR p_commission_rate_bps < 0 OR p_commission_free_days < 0
     OR p_cash_owed_cap_kobo < 0 OR p_settlement_due_days < 1 THEN
    RAISE EXCEPTION 'Fee configuration is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.orders
  WHERE customer_id = p_customer_id
    AND client_order_id = p_client_order_id
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('duplicate', true, 'order', to_jsonb(v_existing));
  END IF;

  -- Serialize first-order fee checks across simultaneous orders from one customer.
  PERFORM 1 FROM auth.users WHERE id = p_customer_id FOR UPDATE;

  IF jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) < 1
     OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Cart must contain between 1 and 30 items' USING ERRCODE = '22023';
  END IF;

  SELECT NOT EXISTS (
    SELECT 1 FROM public.orders WHERE customer_id = p_customer_id
  ) INTO v_first_order;

  SELECT activated_at INTO v_activated_at
  FROM public.vendors
  WHERE id = p_vendor_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'P0001';
  END IF;

  -- Outstanding cash remittances include the service fee and commission
  -- on completed Cash on Pickup orders, less all settlement offsets/remittances.
  SELECT COALESCE(SUM(
    GREATEST(
      0,
      COALESCE(o.service_fee, 0) + COALESCE(o.commission_amount, 0)
      - COALESCE((
          SELECT SUM(sl.amount_kobo)
          FROM public.vendor_settlement_lines sl
          WHERE sl.order_id = o.id
        ), 0)
    )
  ), 0)
  INTO v_outstanding
  FROM public.orders o
  WHERE o.vendor_id = p_vendor_id
    AND o.payment_method = 'cash'
    AND o.status = 'completed';

  SELECT EXISTS (
    SELECT 1
    FROM public.orders o
    WHERE o.vendor_id = p_vendor_id
      AND o.payment_method = 'cash'
      AND o.status = 'completed'
      AND o.settlement_due_at IS NOT NULL
      AND o.settlement_due_at < now()
      AND (
        COALESCE(o.service_fee, 0) + COALESCE(o.commission_amount, 0)
        - COALESCE((
            SELECT SUM(sl.amount_kobo)
            FROM public.vendor_settlement_lines sl
            WHERE sl.order_id = o.id
          ), 0)
      ) > 0
  ) INTO v_overdue;

  IF v_outstanding > p_cash_owed_cap_kobo OR v_overdue THEN
    RAISE EXCEPTION 'Cash on Pickup is temporarily disabled for this vendor because a Cravio settlement is overdue or the outstanding balance exceeds the configured cap.'
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_line IN
    SELECT value FROM jsonb_array_elements(p_items)
    ORDER BY (value->>'menu_item_id')::integer
  LOOP
    v_item_id := (v_line->>'menu_item_id')::integer;
    v_qty := (v_line->>'quantity')::integer;

    IF v_item_id IS NULL OR v_item_id <= 0 OR v_qty IS NULL OR v_qty < 1 OR v_qty > 20 THEN
      RAISE EXCEPTION 'Invalid cart item or quantity' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_item
    FROM public.menu_items
    WHERE id = v_item_id AND vendor_id = p_vendor_id
    FOR UPDATE;

    IF NOT FOUND OR v_item.available IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'An item is unavailable. Refresh the menu and try again.' USING ERRCODE = 'P0001';
    END IF;

    IF v_item.quantity IS NOT NULL AND v_item.quantity < v_qty THEN
      RAISE EXCEPTION 'Insufficient stock for %', v_item.name USING ERRCODE = 'P0001';
    END IF;

    IF v_item.quantity IS NOT NULL THEN
      UPDATE public.menu_items
      SET quantity = quantity - v_qty
      WHERE id = v_item.id;

      INSERT INTO public.stock_logs(vendor_id, item_id, variant_id, change, reason)
      VALUES (p_vendor_id, v_item.id, NULL, -v_qty, 'order_reserved');
    END IF;

    v_subtotal := v_subtotal + (v_item.price::bigint * v_qty);
    v_order_items := v_order_items || jsonb_build_array(jsonb_build_object(
      'menu_item_id', v_item.id,
      'name', v_item.name,
      'quantity', v_qty,
      'price', v_item.price,
      'special_instructions', left(trim(COALESCE(v_line->>'special_instructions', '')), 300)
    ));
  END LOOP;

  IF v_subtotal <= 0 OR v_subtotal > 2147483647 THEN
    RAISE EXCEPTION 'Order subtotal is invalid' USING ERRCODE = '22003';
  END IF;

  IF NOT (p_first_order_fee_waived AND v_first_order) THEN
    v_service_fee := LEAST(
      p_service_fee_max_kobo,
      GREATEST(
        p_service_fee_min_kobo,
        ROUND((v_subtotal::numeric * p_service_fee_rate_bps / 10000) / 100) * 100
      )
    );
  END IF;

  -- A missing activation date fails safe: do not charge commission until an admin sets it.
  IF v_activated_at IS NOT NULL
     AND now() >= v_activated_at + make_interval(days => p_commission_free_days) THEN
    v_commission := ROUND(v_subtotal::numeric * p_commission_rate_bps / 10000);
  END IF;

  v_total := v_subtotal + v_service_fee;
  IF v_total > 2147483647 THEN
    RAISE EXCEPTION 'Order total is invalid' USING ERRCODE = '22003';
  END IF;

  INSERT INTO public.orders(
    vendor_id, customer_id, client_order_id, student_name, student_phone,
    pickup_point, pickup_instructions, items, subtotal_price, service_fee,
    commission_amount, total_price, payment_method, payment_status, status, settlement_due_at
  )
  VALUES (
    p_vendor_id, p_customer_id, p_client_order_id, p_student_name, p_student_phone,
    p_pickup_point, NULLIF(p_pickup_instructions, ''), v_order_items, v_subtotal,
    v_service_fee, v_commission, v_total, 'cash', 'unpaid', 'pending',
    now() + make_interval(days => p_settlement_due_days)
  )
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'duplicate', false,
    'order', to_jsonb(v_order),
    'fee_breakdown', jsonb_build_object(
      'subtotal_price', v_subtotal,
      'service_fee', v_service_fee,
      'commission_amount', v_commission,
      'total_price', v_total,
      'first_order_fee_waived', (p_first_order_fee_waived AND v_first_order)
    )
  );
END;
$$;


REVOKE ALL ON FUNCTION public.create_customer_order_with_stock(
  uuid, uuid, uuid, text, text, text, text, jsonb,
  integer, bigint, bigint, boolean, integer, integer, bigint, integer
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_customer_order_with_stock(
  uuid, uuid, uuid, text, text, text, text, jsonb,
  integer, bigint, bigint, boolean, integer, integer, bigint, integer
) TO service_role;
