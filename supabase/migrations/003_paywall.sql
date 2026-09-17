-- ============================================
-- LeadFrog — Paywall & Tier System (v3)
-- Powered by Udaan Creatives & Advisory
--
-- Adds:
--   1. Demo tracking (one free audit per new user)
--   2. Report downloads limit per tier
--   3. Payment verification workflow
--   4. Agency whitelist auto-upgrade
-- ============================================

-- ── 1. Extend profiles for paywall logic ──
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS demo_used BOOLEAN DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS demo_used_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS upgraded_at TIMESTAMPTZ DEFAULT NULL;

-- ── 2. Track report downloads ──
-- audit_id is nullable on purpose. The monthly allowance is counted from these
-- rows, so every delivered file has to produce one — including a report whose
-- audit was never stored (a withheld score saves no audit row). Requiring the
-- foreign key would make those downloads silently free.
CREATE TABLE IF NOT EXISTS public.report_downloads (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  audit_id UUID REFERENCES public.audits(id) ON DELETE SET NULL,
  downloaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  filename TEXT
);

CREATE INDEX IF NOT EXISTS report_downloads_per_user
  ON public.report_downloads (user_id, downloaded_at DESC);

CREATE INDEX IF NOT EXISTS report_downloads_per_audit
  ON public.report_downloads (audit_id);

ALTER TABLE public.report_downloads ENABLE ROW LEVEL SECURITY;

CREATE POLICY "read own downloads" ON public.report_downloads
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "insert own downloads" ON public.report_downloads
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

-- ── 3. Enhanced payment verification ──
-- pending_payments already exists, add verification tracking
ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT FALSE;
ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS notes TEXT;

-- ── 4. Agency whitelist (auto-upgrade) ──
-- If a user signs up with creative.udaann@gmail.com or similar,
-- they get premium automatically via the trigger
CREATE OR REPLACE FUNCTION public.check_agency_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  agency_emails TEXT[] := ARRAY['creative.udaann@gmail.com', 'udaann@gmail.com'];
BEGIN
  IF NEW.email = ANY(agency_emails) THEN
    UPDATE public.profiles
    SET tier = 'premium', upgraded_at = NOW()
    WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_agency_user_created ON public.users;
CREATE TRIGGER on_agency_user_created
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.check_agency_email();

-- Backfill: check existing users
UPDATE public.profiles p
SET tier = 'premium', upgraded_at = NOW()
WHERE p.id IN (
  SELECT u.id FROM public.users u
  WHERE u.email IN ('creative.udaann@gmail.com', 'udaann@gmail.com')
);
