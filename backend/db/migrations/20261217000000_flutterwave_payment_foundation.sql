-- Flutterwave hosted checkout foundation.
-- All monetary amounts are integer kobo. Apply before deploying the API changes.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS gateway_fee_kobo bigint NOT NULL DEFAULT 0
    CHECK (gateway_fee_kobo >= 0);

-- An unpaid Flutterwave order expiring is not a fee refund: no customer payment was captured.
-- Preserve the existing cash behavior while marking fees reversed for paid online orders.
CREATE OR REPLACE FUNCTION public.mark_order_service_fee_refunded()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status IN ('cancelled','rejected','unfulfilled')
     AND OLD.status IS DISTINCT FROM NEW.status
     AND COALESCE(NEW.service_fee, 0) > 0
     AND NEW.service_fee_refunded_at IS NULL
     AND (NEW.payment_method IS DISTINCT FROM 'flutterwave' OR NEW.payment_status = 'paid') THEN
    NEW.service_fee_refunded_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE INDEX IF NOT EXISTS orders_unpaid_flutterwave_expiry_idx
  ON public.orders(payment_expires_at)
  WHERE payment_method = 'flutterwave'
    AND payment_status = 'unpaid'
    AND status = 'pending';

CREATE TABLE IF NOT EXISTS public.payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id bigint NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'flutterwave' CHECK (provider = 'flutterwave'),
  tx_ref text NOT NULL UNIQUE,
  transaction_id bigint UNIQUE,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  status text NOT NULL DEFAULT 'initiating'
    CHECK (status IN ('initiating','pending','paid','failed','expired','late_payment','duplicate_payment','refund_pending','refunded')),
  checkout_url text,
  gateway_fee_kobo bigint NOT NULL DEFAULT 0 CHECK (gateway_fee_kobo >= 0),
  provider_payload jsonb,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_attempts_order_idx
  ON public.payment_attempts(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_attempts_pending_idx
  ON public.payment_attempts(status, created_at)
  WHERE status IN ('initiating','pending');
CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_one_active_per_order_idx
  ON public.payment_attempts(order_id)
  WHERE status IN ('initiating','pending');

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id bigserial PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  event_type text,
  transaction_id text,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  processing_error text
);

CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_attempt_id uuid NOT NULL REFERENCES public.payment_attempts(id) ON DELETE RESTRICT,
  order_id bigint NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  idempotency_key text NOT NULL UNIQUE,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','succeeded','failed')),
  provider_ref text UNIQUE,
  provider_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS payment_refunds_processing_idx
  ON public.payment_refunds(status, created_at)
  WHERE status IN ('pending','processing');

CREATE OR REPLACE FUNCTION public.create_flutterwave_refund(
  p_attempt_id uuid,
  p_amount_kobo bigint,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.payment_attempts%rowtype;
  v_refund public.payment_refunds%rowtype;
  v_reserved bigint := 0;
BEGIN
  IF p_attempt_id IS NULL OR p_amount_kobo < 10000
     OR NULLIF(btrim(p_reason), '') IS NULL
     OR NULLIF(btrim(p_idempotency_key), '') IS NULL THEN
    RAISE EXCEPTION 'A valid refund amount (minimum 10000 kobo), reason and idempotency key are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_refund FROM public.payment_refunds
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'refund', to_jsonb(v_refund));
  END IF;

  SELECT * INTO v_attempt FROM public.payment_attempts
  WHERE id = p_attempt_id AND status IN ('paid','refunded')
  FOR UPDATE;
  IF NOT FOUND OR v_attempt.transaction_id IS NULL THEN
    RAISE EXCEPTION 'A verified Flutterwave payment is required before refunding.' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(amount_kobo), 0) INTO v_reserved
  FROM public.payment_refunds
  WHERE payment_attempt_id = p_attempt_id
    AND status IN ('pending','processing','succeeded');

  IF p_amount_kobo > v_attempt.amount_kobo - v_reserved THEN
    RAISE EXCEPTION 'Refund amount exceeds the remaining refundable balance.' USING ERRCODE = '22003';
  END IF;

  INSERT INTO public.payment_refunds(
    payment_attempt_id, order_id, amount_kobo, idempotency_key, reason
  ) VALUES (
    p_attempt_id, v_attempt.order_id, p_amount_kobo, p_idempotency_key, left(btrim(p_reason), 300)
  ) RETURNING * INTO v_refund;

  IF v_reserved + p_amount_kobo >= v_attempt.amount_kobo THEN
    UPDATE public.orders SET payment_status = 'refund_pending', updated_at = now()
    WHERE id = v_attempt.order_id AND payment_status = 'paid';
  END IF;

  RETURN jsonb_build_object('success', true, 'duplicate', false, 'refund', to_jsonb(v_refund));
END;
$$;

REVOKE ALL ON FUNCTION public.create_flutterwave_refund(uuid, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_flutterwave_refund(uuid, bigint, text, text) TO service_role;
CREATE OR REPLACE FUNCTION public.enqueue_flutterwave_refund_on_order_cancellation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.payment_attempts%rowtype;
  v_reserved bigint := 0;
  v_refundable bigint := 0;
BEGIN
  IF NEW.payment_method = 'flutterwave'
     AND NEW.payment_status = 'paid'
     AND NEW.status IN ('cancelled','rejected','unfulfilled')
     AND OLD.status IS DISTINCT FROM NEW.status THEN
    SELECT * INTO v_attempt
    FROM public.payment_attempts
    WHERE order_id = NEW.id AND status = 'paid'
    ORDER BY verified_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      SELECT COALESCE(SUM(amount_kobo), 0) INTO v_reserved
      FROM public.payment_refunds
      WHERE payment_attempt_id = v_attempt.id
        AND status IN ('pending','processing','succeeded');
      v_refundable := GREATEST(0, v_attempt.amount_kobo - v_reserved);
      IF v_refundable > 0 THEN
        INSERT INTO public.payment_refunds(
          payment_attempt_id, order_id, amount_kobo, idempotency_key, reason
        )
        VALUES (
          v_attempt.id, NEW.id, v_refundable,
          'order-cancel-' || NEW.id::text,
          'Automatic refund because the paid order was cancelled or unfulfilled.'
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
        IF v_refundable + v_reserved >= v_attempt.amount_kobo THEN
          UPDATE public.orders SET payment_status = 'refund_pending', updated_at = now()
          WHERE id = NEW.id AND payment_status = 'paid';
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_enqueue_flutterwave_refund ON public.orders;
CREATE TRIGGER orders_enqueue_flutterwave_refund
AFTER UPDATE OF status ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_flutterwave_refund_on_order_cancellation();

ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payment_attempts, public.payment_webhook_events, public.payment_refunds FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_attempts, public.payment_webhook_events, public.payment_refunds TO service_role;
REVOKE ALL ON SEQUENCE public.payment_webhook_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE public.payment_webhook_events_id_seq TO service_role;

-- Preserve the existing fee-aware stock reservation implementation. This wrapper
-- selects the payment method and applies the cash debt cap only to Cash on Pickup.
CREATE OR REPLACE FUNCTION public.create_customer_order_with_payment(
  p_vendor_id uuid,
  p_customer_id uuid,
  p_client_order_id uuid,
  p_student_name text,
  p_student_phone text,
  p_pickup_point text,
  p_pickup_instructions text,
  p_items jsonb,
  p_payment_method text,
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
  v_result jsonb;
  v_order public.orders%rowtype;
  v_duplicate boolean;
  v_cash_cap bigint;
BEGIN
  IF p_payment_method IS NULL OR p_payment_method NOT IN ('cash','flutterwave') THEN
    RAISE EXCEPTION 'Unsupported payment method.' USING ERRCODE = '22023';
  END IF;

  v_cash_cap := CASE
    WHEN p_payment_method = 'cash' THEN p_cash_owed_cap_kobo
    ELSE 9000000000000000
  END;

  v_result := public.create_customer_order_with_stock(
    p_vendor_id, p_customer_id, p_client_order_id,
    p_student_name, p_student_phone, p_pickup_point, p_pickup_instructions,
    p_items, p_service_fee_rate_bps, p_service_fee_min_kobo,
    p_service_fee_max_kobo, p_first_order_fee_waived,
    p_commission_rate_bps, p_commission_free_days,
    v_cash_cap, p_settlement_due_days
  );

  v_duplicate := COALESCE((v_result->>'duplicate')::boolean, false);
  IF v_result->'order' IS NULL THEN
    RAISE EXCEPTION 'Checkout did not return an order.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = (v_result->'order'->>'id')::bigint
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Checkout order could not be loaded.' USING ERRCODE = 'P0001';
  END IF;

  IF v_duplicate THEN
    IF v_order.payment_method IS DISTINCT FROM p_payment_method THEN
      RAISE EXCEPTION 'This checkout request was already used with a different payment method.' USING ERRCODE = '23505';
    END IF;
    RETURN v_result;
  END IF;

  UPDATE public.orders
  SET payment_method = p_payment_method,
      payment_expires_at = CASE
        WHEN p_payment_method = 'flutterwave' THEN now() + interval '15 minutes'
        ELSE NULL
      END
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  RETURN jsonb_set(v_result, '{order}', to_jsonb(v_order), true);
END;
$$;

REVOKE ALL ON FUNCTION public.create_customer_order_with_payment(
  uuid, uuid, uuid, text, text, text, text, jsonb, text,
  integer, bigint, bigint, boolean, integer, integer, bigint, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_customer_order_with_payment(
  uuid, uuid, uuid, text, text, text, text, jsonb, text,
  integer, bigint, bigint, boolean, integer, integer, bigint, integer
) TO service_role;

-- Serialize payment-attempt creation with expiry and payment confirmation by locking the order first.
CREATE OR REPLACE FUNCTION public.create_flutterwave_payment_attempt(
  p_order_id bigint,
  p_customer_id uuid,
  p_tx_ref text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%rowtype;
  v_attempt public.payment_attempts%rowtype;
BEGIN
  IF p_tx_ref IS NULL OR NULLIF(btrim(p_tx_ref), '') IS NULL THEN
    RAISE EXCEPTION 'A payment reference is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND customer_id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.payment_status = 'paid' THEN
    RETURN jsonb_build_object('already_paid', true, 'order_id', v_order.id);
  END IF;

  IF v_order.payment_method <> 'flutterwave'
     OR v_order.payment_status <> 'unpaid'
     OR v_order.status <> 'pending'
     OR v_order.payment_expires_at IS NULL
     OR v_order.payment_expires_at <= now() THEN
    RAISE EXCEPTION 'This payment window has expired or the order is no longer payable.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_attempts
  WHERE order_id = v_order.id AND status IN ('initiating','pending')
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object('existing', true, 'attempt', to_jsonb(v_attempt));
  END IF;

  INSERT INTO public.payment_attempts(order_id, customer_id, tx_ref, amount_kobo, currency, status)
  VALUES (v_order.id, p_customer_id, p_tx_ref, v_order.total_price, 'NGN', 'initiating')
  RETURNING * INTO v_attempt;

  RETURN jsonb_build_object('existing', false, 'attempt', to_jsonb(v_attempt));
END;
$$;

REVOKE ALL ON FUNCTION public.create_flutterwave_payment_attempt(bigint, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_flutterwave_payment_attempt(bigint, uuid, text) TO service_role;
-- Apply a server-verified Flutterwave transaction exactly once.
-- Provider verification (status, reference, amount and currency) must happen in the API first.
CREATE OR REPLACE FUNCTION public.apply_flutterwave_payment(
  p_attempt_id uuid,
  p_transaction_id bigint,
  p_gateway_fee_kobo bigint,
  p_provider_paid_at timestamptz,
  p_provider_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.payment_attempts%rowtype;
  v_order public.orders%rowtype;
  v_order_id bigint;
BEGIN
  IF p_attempt_id IS NULL OR p_transaction_id IS NULL OR p_gateway_fee_kobo < 0 THEN
    RAISE EXCEPTION 'Invalid verified payment details.' USING ERRCODE = '22023';
  END IF;

  SELECT order_id INTO v_order_id
  FROM public.payment_attempts
  WHERE id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = v_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_attempt.status IN ('paid','refunded') AND v_attempt.transaction_id = p_transaction_id THEN
    RETURN jsonb_build_object('status',v_attempt.status,'duplicate',true,'order_id',v_order.id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payment_attempts
    WHERE transaction_id = p_transaction_id AND id <> p_attempt_id
  ) THEN
    RAISE EXCEPTION 'Flutterwave transaction has already been applied.' USING ERRCODE = '23505';
  END IF;

  IF v_order.payment_status = 'paid'
     OR v_order.status IN ('cancelled','rejected','unfulfilled')
     OR (v_order.payment_expires_at IS NOT NULL AND v_order.payment_expires_at <= now()
         AND (p_provider_paid_at IS NULL OR p_provider_paid_at > v_order.payment_expires_at)) THEN
    UPDATE public.payment_attempts
    SET transaction_id = p_transaction_id,
        status = CASE WHEN v_order.payment_status = 'paid' THEN 'duplicate_payment' ELSE 'late_payment' END,
        gateway_fee_kobo = p_gateway_fee_kobo,
        provider_payload = p_provider_payload,
        verified_at = now(),
        updated_at = now()
    WHERE id = p_attempt_id;

    INSERT INTO public.payment_refunds(payment_attempt_id, order_id, amount_kobo, idempotency_key, reason)
    VALUES (
      p_attempt_id, v_order.id, v_attempt.amount_kobo, 'automatic-' || p_attempt_id::text,
      CASE WHEN v_order.payment_status = 'paid'
        THEN 'Duplicate successful payment requires reconciliation.'
        ELSE 'Payment succeeded after the order was no longer payable.'
      END
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
      'status', CASE WHEN v_order.payment_status = 'paid' THEN 'duplicate_payment' ELSE 'late_payment' END,
      'order_id', v_order.id
    );
  END IF;

  IF v_attempt.status NOT IN ('initiating','pending','failed') THEN
    RAISE EXCEPTION 'This payment attempt is no longer payable.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.payment_attempts
  SET transaction_id = p_transaction_id,
      status = 'paid',
      gateway_fee_kobo = p_gateway_fee_kobo,
      provider_payload = p_provider_payload,
      verified_at = now(),
      updated_at = now()
  WHERE id = p_attempt_id;

  UPDATE public.orders
  SET payment_status = 'paid',
      paid_at = COALESCE(paid_at, now()),
      payment_expires_at = NULL,
      gateway_fee_kobo = p_gateway_fee_kobo,
      updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object('status','paid','duplicate',false,'order_id',v_order.id);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_flutterwave_payment(uuid, bigint, bigint, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_flutterwave_payment(uuid, bigint, bigint, timestamptz, jsonb) TO service_role;

-- Restore tracked inventory and expire only an unpaid pending online order.
-- The API must first verify every payment reference with Flutterwave; if provider
-- verification is unavailable, it must defer this RPC rather than risk cancelling a paid order.
CREATE OR REPLACE FUNCTION public.expire_unpaid_flutterwave_order(p_order_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%rowtype;
  v_line jsonb;
  v_item_id integer;
  v_qty integer;
  v_item public.menu_items%rowtype;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status','not_found');
  END IF;

  IF v_order.payment_method <> 'flutterwave'
     OR v_order.payment_status = 'paid'
     OR v_order.status <> 'pending' THEN
    RETURN jsonb_build_object('status','not_eligible');
  END IF;

  IF v_order.payment_expires_at IS NULL OR v_order.payment_expires_at > now() THEN
    RETURN jsonb_build_object('status','not_due');
  END IF;

  -- Match apply_flutterwave_payment lock order: order first, then payment attempts.
  PERFORM id FROM public.payment_attempts
  WHERE order_id = v_order.id
  ORDER BY created_at
  FOR UPDATE;

  FOR v_line IN SELECT value FROM jsonb_array_elements(COALESCE(v_order.items, '[]'::jsonb))
  LOOP
    v_item_id := NULLIF(v_line->>'menu_item_id','')::integer;
    v_qty := NULLIF(v_line->>'quantity','')::integer;
    IF v_item_id IS NULL OR v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_item
    FROM public.menu_items
    WHERE id = v_item_id AND vendor_id = v_order.vendor_id
    FOR UPDATE;

    IF FOUND AND v_item.quantity IS NOT NULL THEN
      UPDATE public.menu_items
      SET quantity = quantity + v_qty
      WHERE id = v_item.id;

      INSERT INTO public.stock_logs(vendor_id, item_id, variant_id, change, reason)
      VALUES (v_order.vendor_id, v_item.id, NULL, v_qty, 'order_reservation_released');
    END IF;
  END LOOP;

  UPDATE public.orders
  SET status = 'cancelled',
      payment_status = 'expired',
      cancelled_at = now(),
      cancel_reason = 'Flutterwave payment was not completed within 15 minutes.',
      payment_expires_at = NULL,
      updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_attempts
  SET status = 'expired', updated_at = now()
  WHERE order_id = v_order.id AND status IN ('initiating','pending');

  RETURN jsonb_build_object('status','expired','order_id',v_order.id);
END;
$$;

REVOKE ALL ON FUNCTION public.expire_unpaid_flutterwave_order(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_unpaid_flutterwave_order(bigint) TO service_role;
