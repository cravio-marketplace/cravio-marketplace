-- Admin broadcast announcements delivered to existing customer/vendor inboxes.
CREATE TABLE IF NOT EXISTS public.admin_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 120),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 3 AND 2000),
  audience text NOT NULL CHECK (audience IN ('all', 'customers', 'vendors')),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  recipients_count integer NOT NULL DEFAULT 0 CHECK (recipients_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_announcements_created_idx
  ON public.admin_announcements (created_at DESC);

ALTER TABLE public.admin_announcements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_announcements FROM anon, authenticated;
GRANT ALL ON public.admin_announcements TO service_role;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS announcement_id uuid
  REFERENCES public.admin_announcements(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_announcement_recipient_unique
  ON public.notifications (announcement_id, recipient_id, recipient_role)
  WHERE announcement_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.admin_send_announcement(
  p_title text,
  p_body text,
  p_audience text,
  p_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_announcement_id uuid;
  v_customer_count integer := 0;
  v_vendor_count integer := 0;
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'An authenticated administrator is required.'
      USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(COALESCE(p_title, ''))) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'Title must be between 3 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(COALESCE(p_body, ''))) NOT BETWEEN 3 AND 2000 THEN
    RAISE EXCEPTION 'Message must be between 3 and 2000 characters.'
      USING ERRCODE = '22023';
  END IF;
  IF p_audience NOT IN ('all', 'customers', 'vendors') THEN
    RAISE EXCEPTION 'Choose a valid announcement audience.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.admin_profiles ap
    WHERE ap.user_id = p_admin_id
      AND ap.status = 'active'
      AND ap.role = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Active super-admin access required.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.admin_announcements (title, body, audience, created_by)
  VALUES (trim(p_title), trim(p_body), p_audience, p_admin_id)
  RETURNING id INTO v_announcement_id;

  IF p_audience IN ('all', 'customers') THEN
    INSERT INTO public.notifications (
      recipient_id, recipient_role, event_type, order_id, title, body, announcement_id
    )
    SELECT DISTINCT u.id, 'customer', 'admin_announcement', NULL,
      trim(p_title), trim(p_body), v_announcement_id
    FROM auth.users u
    WHERE (
      lower(COALESCE(u.raw_user_meta_data->>'account_type', '')) IN ('student', 'staff')
      OR EXISTS (
        SELECT 1 FROM public.student_verifications sv WHERE sv.user_id = u.id
      )
      OR EXISTS (
        SELECT 1 FROM public.staff_verifications stv WHERE stv.user_id = u.id
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.admin_profiles ap WHERE ap.user_id = u.id
    )
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_customer_count = ROW_COUNT;
  END IF;

  IF p_audience IN ('all', 'vendors') THEN
    INSERT INTO public.notifications (
      recipient_id, recipient_role, event_type, order_id, title, body, announcement_id
    )
    SELECT v.id, 'vendor', 'admin_announcement', NULL,
      trim(p_title), trim(p_body), v_announcement_id
    FROM public.vendors v
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_vendor_count = ROW_COUNT;
  END IF;

  UPDATE public.admin_announcements
  SET recipients_count = v_customer_count + v_vendor_count
  WHERE id = v_announcement_id;

  RETURN jsonb_build_object(
    'id', v_announcement_id,
    'audience', p_audience,
    'customer_recipients', v_customer_count,
    'vendor_recipients', v_vendor_count,
    'recipients_count', v_customer_count + v_vendor_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_send_announcement(text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_send_announcement(text, text, text, uuid)
  TO service_role;
