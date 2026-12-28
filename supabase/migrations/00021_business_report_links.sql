-- Migration 00021: shared report link per business + monthly Google review readings
--
-- Two additive pieces for the client-facing monthly report (`/informe/<token>`):
--
--   1. `public.businesses.report_token` — the opaque token in the report URL,
--      NULL until the operator creates the link from the dashboard. Unique
--      where present so a token resolves to exactly one business.
--
--   2. `public.business_review_counts` — the total number of reviews Google
--      Maps shows for a business, entered by the operator once a month. The
--      app measures taps, Google-button clicks and in-store ratings, but never
--      the public review count on Google, so the report cannot say "N reseñas
--      nuevas" without these manual readings. One row per business and day;
--      saving again the same day updates the figure.
--
-- WHAT THIS DOES NOT TOUCH
--
-- No existing row changes except gaining a NULL token, and no link, rating or
-- comment table is altered. Existing businesses simply have no report link
-- until the operator creates one.
--
-- RLS ON, NO POLICIES
--
-- `public.businesses` already has RLS enabled; the new table gets the same
-- treatment as `public.short_code_registry` and `public.businesses`: the
-- Worker connects as the service role and bypasses RLS, and the publishable
-- key shipped to the browser must not enumerate every tenant's review counts.

ALTER TABLE public.businesses
    ADD COLUMN IF NOT EXISTS report_token TEXT;

-- Partial unique: NULL is the default state (no link yet) and any number of
-- businesses may be without one; a non-NULL token belongs to exactly one row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_businesses_report_token
    ON public.businesses (report_token)
    WHERE report_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.business_review_counts (
    id            UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    business_id   UUID NOT NULL
                  REFERENCES public.businesses(id) ON DELETE CASCADE,
    tenant_id     UUID NOT NULL
                  REFERENCES public.tenants(id) ON DELETE CASCADE,
    captured_on   DATE NOT NULL,
    total_reviews INTEGER NOT NULL,
    created_at    TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT business_review_counts_total_not_negative CHECK (total_reviews >= 0),
    CONSTRAINT business_review_counts_business_date_key UNIQUE (business_id, captured_on)
);

-- Latest reading per business is the report's access path.
CREATE INDEX IF NOT EXISTS idx_business_review_counts_business
    ON public.business_review_counts (business_id, captured_on DESC);

ALTER TABLE public.business_review_counts ENABLE ROW LEVEL SECURITY;

INSERT INTO public._migrations (version, name)
VALUES (21, '00021_business_report_links')
ON CONFLICT (version) DO NOTHING;
