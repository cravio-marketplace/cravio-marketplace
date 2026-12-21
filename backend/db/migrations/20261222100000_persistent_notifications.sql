-- Persistent in-app notifications for customer and vendor accounts.
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL,
  recipient_role text NOT NULL CHECK (recipient_role IN ('customer','vendor')),
  event_type text NOT NULL,
  order_id bigint,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);

CREATE INDEX IF NOT EXISTS notifications_recipient_created_idx
  ON public.notifications (recipient_id, recipient_role, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx
  ON public.notifications (recipient_id, recipient_role, created_at DESC)
  WHERE read_at IS NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notifications FROM anon, authenticated;
GRANT ALL ON public.notifications TO service_role;

CREATE OR REPLACE FUNCTION public.cravio_emit_order_notifications()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Cash orders are visible to vendors immediately. Flutterwave orders are
    -- not surfaced until the gateway confirms payment.
    IF NEW.payment_method IS DISTINCT FROM 'flutterwave'
       OR NEW.payment_status = 'paid' THEN
      INSERT INTO public.notifications
        (recipient_id, recipient_role, event_type, order_id, title, body)
      VALUES
        (NEW.vendor_id, 'vendor', 'new_order', NEW.id,
         'New order received',
         'A customer placed order #' || NEW.id || '. Review it in your orders.');
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.customer_id IS NOT NULL THEN
    INSERT INTO public.notifications
      (recipient_id, recipient_role, event_type, order_id, title, body)
    VALUES
      (NEW.customer_id, 'customer', 'order_status', NEW.id,
       CASE NEW.status
         WHEN 'accepted' THEN 'Your order was accepted'
         WHEN 'ready' THEN 'Your order is ready for pickup'
         WHEN 'completed' THEN 'Your order is complete'
         WHEN 'rejected' THEN 'Your order was rejected'
         ELSE 'Your order was updated'
       END,
       CASE
         WHEN NEW.status = 'rejected' AND NULLIF(trim(NEW.rejection_reason), '') IS NOT NULL
           THEN 'Vendor reason: ' || left(NEW.rejection_reason, 450)
         WHEN NEW.status = 'ready' THEN 'Your pickup code is available in order details.'
         ELSE 'Order #' || NEW.id || ' is now ' || replace(NEW.status, '_', ' ') || '.'
       END);
  END IF;

  IF OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
    IF NEW.payment_method = 'flutterwave' AND NEW.payment_status = 'paid' THEN
      INSERT INTO public.notifications
        (recipient_id, recipient_role, event_type, order_id, title, body)
      VALUES
        (NEW.vendor_id, 'vendor', 'payment_confirmed', NEW.id,
         'Online payment confirmed',
         'Flutterwave confirmed payment for order #' || NEW.id || '. You can process it now.');
    ELSIF NEW.customer_id IS NOT NULL THEN
      INSERT INTO public.notifications
        (recipient_id, recipient_role, event_type, order_id, title, body)
      VALUES
        (NEW.customer_id, 'customer', 'payment_status', NEW.id,
         CASE NEW.payment_status
           WHEN 'paid' THEN 'Payment confirmed'
           WHEN 'expired' THEN 'Payment window expired'
           WHEN 'refunded' THEN 'Payment refunded'
           WHEN 'refund_pending' THEN 'Refund processing'
           ELSE 'Payment status updated'
         END,
         'Payment for order #' || NEW.id || ' is now ' || replace(NEW.payment_status, '_', ' ') || '.');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cravio_order_notifications ON public.orders;
CREATE TRIGGER cravio_order_notifications
AFTER INSERT OR UPDATE OF status, payment_status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.cravio_emit_order_notifications();
