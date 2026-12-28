-- Targeted vendor activity notifications and vendor-side cancellation alerts.
-- Customers receive these only when they have favourited the vendor.
-- General broadcasts continue to use admin_send_announcement().

CREATE OR REPLACE FUNCTION public.cravio_notify_followers_shop_opened()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.is_accepting_orders IS DISTINCT FROM TRUE
     AND NEW.is_accepting_orders IS TRUE THEN
    INSERT INTO public.notifications
      (recipient_id, recipient_role, event_type, title, body)
    SELECT DISTINCT cf.user_id, 'customer', 'shop_opened',
      COALESCE(NULLIF(NEW.business_name, ''), 'A saved shop') || ' is now open',
      COALESCE(NULLIF(NEW.business_name, ''), 'A shop you saved') || ' is now accepting orders.'
    FROM public.customer_favorites cf
    WHERE cf.item_type = 'vendor'
      AND lower(trim(COALESCE(cf.vendor_name, ''))) =
          lower(trim(COALESCE(NEW.business_name, '')))
      AND NEW.business_name IS NOT NULL
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cravio_notify_followers_shop_opened ON public.vendors;
CREATE TRIGGER cravio_notify_followers_shop_opened
AFTER UPDATE OF is_accepting_orders ON public.vendors
FOR EACH ROW
EXECUTE FUNCTION public.cravio_notify_followers_shop_opened();


CREATE OR REPLACE FUNCTION public.cravio_notify_followers_new_meal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_business_name text;
BEGIN
  SELECT business_name INTO v_business_name
  FROM public.vendors
  WHERE id = NEW.vendor_id;

  IF v_business_name IS NOT NULL THEN
    INSERT INTO public.notifications
      (recipient_id, recipient_role, event_type, title, body)
    SELECT DISTINCT cf.user_id, 'customer', 'new_meal',
      'New meal at ' || v_business_name,
      NEW.name || ' has just been added. Take a look at the menu.'
    FROM public.customer_favorites cf
    WHERE cf.item_type = 'vendor'
      AND lower(trim(COALESCE(cf.vendor_name, ''))) = lower(trim(v_business_name))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cravio_notify_followers_new_meal ON public.menu_items;
CREATE TRIGGER cravio_notify_followers_new_meal
AFTER INSERT ON public.menu_items
FOR EACH ROW
EXECUTE FUNCTION public.cravio_notify_followers_new_meal();


CREATE OR REPLACE FUNCTION public.cravio_notify_vendor_order_cancelled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status
     AND NEW.status = 'cancelled'
     AND NEW.vendor_id IS NOT NULL THEN
    INSERT INTO public.notifications
      (recipient_id, recipient_role, event_type, order_id, title, body)
    VALUES
      (NEW.vendor_id, 'vendor', 'order_cancelled', NEW.id,
       'An order was cancelled',
       'Order #' || NEW.id || ' was cancelled.');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cravio_notify_vendor_order_cancelled ON public.orders;
CREATE TRIGGER cravio_notify_vendor_order_cancelled
AFTER UPDATE OF status ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.cravio_notify_vendor_order_cancelled();
