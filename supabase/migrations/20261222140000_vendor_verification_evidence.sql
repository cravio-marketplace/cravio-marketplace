-- Structured evidence submitted with a vendor's initial application.
-- Only the trusted backend service-role client may read or write these records.
CREATE TABLE IF NOT EXISTS public.vendor_verification_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
  evidence_method text NOT NULL CHECK (
    evidence_method IN ('cac', 'stall_photo', 'kitchen_photo', 'live_video', 'in_person', 'campus_reference')
  ),
  evidence_note text NOT NULL CHECK (char_length(trim(evidence_note)) BETWEEN 10 AND 500),
  storage_path text,
  file_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_verification_evidence_file_required CHECK (
    evidence_method NOT IN ('cac', 'stall_photo', 'kitchen_photo') OR storage_path IS NOT NULL
  ),
  CONSTRAINT vendor_verification_evidence_safe_path CHECK (
    storage_path IS NULL OR (
      storage_path LIKE 'pending/%'
      AND storage_path NOT LIKE '%..%'
      AND char_length(storage_path) <= 500
    )
  )
);

CREATE INDEX IF NOT EXISTS vendor_verification_evidence_vendor_created_idx
  ON public.vendor_verification_evidence (vendor_id, created_at DESC);

ALTER TABLE public.vendor_verification_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vendor_verification_evidence FROM anon, authenticated;
GRANT ALL ON TABLE public.vendor_verification_evidence TO service_role;
