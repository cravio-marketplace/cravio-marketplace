-- Flexible per-meal customisation groups.
-- Prices are integer kobo. The JSON structure is validated by the API and
-- revalidated during checkout before a server-priced order snapshot is saved.
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS customization_groups jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.menu_items
  ADD CONSTRAINT menu_items_customization_groups_array_check
  CHECK (jsonb_typeof(customization_groups) = 'array')
  NOT VALID;

ALTER TABLE public.menu_items
  VALIDATE CONSTRAINT menu_items_customization_groups_array_check;
