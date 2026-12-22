-- Link a vendor profile to a Supabase Auth identity without changing
-- vendors.id. This preserves every existing vendor_id foreign-key reference.
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS auth_user_id uuid
  REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS vendors_auth_user_id_unique
  ON public.vendors(auth_user_id)
  WHERE auth_user_id IS NOT NULL;

-- Resolve the stable vendor ID for a signed-in Auth user. Existing vendors
-- whose vendors.id already equals auth.uid() remain supported.
CREATE OR REPLACE FUNCTION public.cravio_current_vendor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.id
  FROM public.vendors v
  WHERE v.auth_user_id = auth.uid()
     OR (
       v.id = auth.uid()
       AND NOT EXISTS (
         SELECT 1 FROM public.vendors linked
         WHERE linked.auth_user_id = auth.uid()
       )
     )
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.cravio_current_vendor_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cravio_current_vendor_id() TO authenticated;

-- Preserve vendor-owned direct database access for accounts whose Auth UID
-- differs from their stable vendor ID.
DROP POLICY IF EXISTS "Vendors manage own record" ON public.vendors;
CREATE POLICY "Vendors manage own record" ON public.vendors
  USING (id = public.cravio_current_vendor_id())
  WITH CHECK (id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage own menu items" ON public.menu_items;
CREATE POLICY "Vendors manage own menu items" ON public.menu_items
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage own orders" ON public.orders;
CREATE POLICY "Vendors manage own orders" ON public.orders
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage variants" ON public.item_variants;
CREATE POLICY "Vendors manage variants" ON public.item_variants
  USING (
    public.cravio_current_vendor_id() IN (
      SELECT vendor_id FROM public.menu_items WHERE id = menu_item_id
    )
  )
  WITH CHECK (
    public.cravio_current_vendor_id() IN (
      SELECT vendor_id FROM public.menu_items WHERE id = menu_item_id
    )
  );

DROP POLICY IF EXISTS "Vendors manage categories" ON public.vendor_categories;
CREATE POLICY "Vendors manage categories" ON public.vendor_categories
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage keywords" ON public.keyword_mappings;
CREATE POLICY "Vendors manage keywords" ON public.keyword_mappings
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage featured" ON public.featured_items;
CREATE POLICY "Vendors manage featured" ON public.featured_items
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

DROP POLICY IF EXISTS "Vendors manage own tickets" ON public.support_tickets;
CREATE POLICY "Vendors manage own tickets" ON public.support_tickets
  USING (vendor_id = public.cravio_current_vendor_id())
  WITH CHECK (vendor_id = public.cravio_current_vendor_id());

-- Vendor logo/cover objects are stored under vendors/<stable-vendor-id>/.
-- Use the resolved vendor ID rather than assuming it equals auth.uid().
DROP POLICY IF EXISTS "Vendor uploads vendor assets" ON storage.objects;
CREATE POLICY "Vendor uploads vendor assets" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'menu-images'
    AND (storage.foldername(name))[1] = 'vendors'
    AND (storage.foldername(name))[2] = public.cravio_current_vendor_id()::text
  );

DROP POLICY IF EXISTS "Vendor updates vendor assets" ON storage.objects;
CREATE POLICY "Vendor updates vendor assets" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'menu-images'
    AND (storage.foldername(name))[1] = 'vendors'
    AND (storage.foldername(name))[2] = public.cravio_current_vendor_id()::text
  )
  WITH CHECK (
    bucket_id = 'menu-images'
    AND (storage.foldername(name))[1] = 'vendors'
    AND (storage.foldername(name))[2] = public.cravio_current_vendor_id()::text
  );

DROP POLICY IF EXISTS "Vendor deletes vendor assets" ON storage.objects;
CREATE POLICY "Vendor deletes vendor assets" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'menu-images'
    AND (storage.foldername(name))[1] = 'vendors'
    AND (storage.foldername(name))[2] = public.cravio_current_vendor_id()::text
  );

-- Prevent ordinary authenticated users from assigning the vendor profile to
-- another Auth account. Backend service-role operations and SQL-editor
-- administration remain able to establish/repair the link.
CREATE OR REPLACE FUNCTION public.guard_vendor_auth_user_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role')
     OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'Vendor Auth identity links can only be changed by Cravio administration';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_vendor_auth_user_id_trigger ON public.vendors;
CREATE TRIGGER guard_vendor_auth_user_id_trigger
  BEFORE UPDATE OF auth_user_id ON public.vendors
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_vendor_auth_user_id();
