-- Enforce a single super-admin identity for the Cravio admin console.
-- The existing admin RLS policies call cravio_is_admin(). Narrow that
-- predicate to the sole super-admin so support-role profiles cannot query
-- admin tables directly through Supabase/PostgREST.
CREATE OR REPLACE FUNCTION public.cravio_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $cravio$
    SELECT public.cravio_admin_role() = 'super_admin'
$cravio$;

-- This intentionally fails if duplicate super-admin profiles already exist;
-- review those records before applying rather than silently changing access.
DO $$
DECLARE
    super_admin_count integer;
BEGIN
    SELECT count(*)
      INTO super_admin_count
      FROM public.admin_profiles
     WHERE role = 'super_admin';

    IF super_admin_count > 1 THEN
        RAISE EXCEPTION
            'Cravio security migration blocked: % super-admin profiles exist; retain the authorised owner account and resolve duplicates first.',
            super_admin_count;
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS admin_profiles_single_super_admin_idx
    ON public.admin_profiles (role)
    WHERE role = 'super_admin';
