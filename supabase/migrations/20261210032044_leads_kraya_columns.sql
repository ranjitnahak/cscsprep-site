-- source is plain text (no CHECK or enum). 'landing' needs no constraint change.

ALTER TABLE public.leads
  ALTER COLUMN email DROP NOT NULL;

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS kraya_lead_id text,
  ADD COLUMN IF NOT EXISTS kraya_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS kraya_error text,
  ADD COLUMN IF NOT EXISTS utm_source text,
  ADD COLUMN IF NOT EXISTS utm_medium text,
  ADD COLUMN IF NOT EXISTS utm_campaign text,
  ADD COLUMN IF NOT EXISTS landing_page text;
