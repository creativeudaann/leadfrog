-- ============================================
-- LeadFrog — Production repair (v4)
-- Powered by Udaan Creatives & Advisory
--
-- WHY THIS FILE EXISTS
--
-- 001–003 were written but never applied to the live project. The REST API
-- answered every `profiles` request with
--
--     404  {"code":"PGRST205","message":"Could not find the table
--           'public.profiles' in the schema cache"}
--
-- which produced both of the symptoms that were reported:
--
--   * the 404 seen right after signing in with email — the page signs you in
--     and immediately looks up your plan, and that lookup 404s; and
--   * unlimited free audits — the function caught that 404, logged a warning
--     and carried on with the defaults (tier "free", demo unused, zero audits
--     today). Those are exactly the values a brand-new user has, so the
--     paywall approved everyone, forever, and spent the paid provider quota
--     doing it.
--
-- HOW TO RUN IT
--
--   Supabase → SQL Editor → New query → paste this whole file → Run.
--
-- It is safe to run on a database in any state: empty, half-migrated, or
-- fully migrated. Every statement is idempotent, every policy is dropped
-- before it is created, and nothing here deletes or rewrites existing rows.
-- Running 001, 002 and 003 by hand is not safe in the same way — their
-- CREATE POLICY statements abort on a policy that already exists, which is
-- how a half-applied schema happens in the first place.
-- ============================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── 1. Tables ────────────────────────────────────────────────
-- public.users mirrors auth.users. It is a separate table because every
-- other foreign key in the schema points at it, and Postgres cannot
-- reference auth.users from a policy cheaply. The bridge trigger in step 3
-- keeps the two in step.

CREATE TABLE IF NOT EXISTS public.users (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  business_name TEXT NOT NULL,
  location TEXT,
  email TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.social_links (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  platform_name TEXT NOT NULL CHECK (platform_name IN ('facebook', 'tiktok', 'instagram', 'youtube', 'linkedin', 'twitter')),
  handle_url TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, platform_name, handle_url)
);

CREATE TABLE IF NOT EXISTS public.audits (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  social_link_id UUID REFERENCES public.social_links(id) ON DELETE CASCADE UNIQUE,
  health_score INTEGER NOT NULL CHECK (health_score >= 0 AND health_score <= 100),
  raw_data JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID REFERENCES public.users(id) ON DELETE CASCADE PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'basic', 'premium')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.metrics_history (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  audit_id UUID REFERENCES public.audits(id) ON DELETE CASCADE,
  followers INTEGER NOT NULL DEFAULT 0,
  reach INTEGER NOT NULL DEFAULT 0,
  engagement NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.action_items (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  audit_id UUID REFERENCES public.audits(id) ON DELETE CASCADE,
  recommendation TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.pending_payments (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  target_tier TEXT NOT NULL CHECK (target_tier IN ('basic', 'premium')),
  transaction_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.feedback (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) <= 200),
  email TEXT NOT NULL CHECK (char_length(email) <= 320),
  phone TEXT CHECK (char_length(phone) <= 50),
  message TEXT NOT NULL CHECK (char_length(message) <= 5000),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.profile_snapshots (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  followers INTEGER NOT NULL CHECK (followers >= 0),
  post_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- Usage meter. This exists because `audits` cannot be one: `audits` is written
-- by the browser after a report renders, so declining to make that one request
-- — devtools, an ad blocker, a dropped connection — left the daily count at
-- zero and the allowance unspent. audit_runs is written by the analyze
-- function instead, from the server, before it answers. A caller cannot skip
-- it, and with no UPDATE or DELETE policy below, cannot erase it either.
CREATE TABLE IF NOT EXISTS public.audit_runs (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 2. Paywall columns ───────────────────────────────────────
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS demo_used BOOLEAN DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS demo_used_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS upgraded_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT FALSE;
ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.pending_payments ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE INDEX IF NOT EXISTS profile_snapshots_lookup
  ON public.profile_snapshots (platform, handle, created_at);
CREATE INDEX IF NOT EXISTS report_downloads_per_user
  ON public.report_downloads (user_id, downloaded_at DESC);
CREATE INDEX IF NOT EXISTS report_downloads_per_audit
  ON public.report_downloads (audit_id);

-- The daily allowance is a count of audits in a 24h window, so that window
-- has to be cheap to scan.
CREATE INDEX IF NOT EXISTS audits_per_user_recent
  ON public.audits (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_runs_per_user_recent
  ON public.audit_runs (user_id, created_at DESC);

-- ── 3. auth.users → public.users + profiles ──────────────────
-- Without this bridge, a signed-in user has no row anywhere in public, so
-- every insert fails its foreign key and every plan lookup finds nothing.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, business_name, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'business_name', ''), split_part(NEW.email, '@', 1), 'account'),
    NEW.email
  )
  ON CONFLICT DO NOTHING;

  INSERT INTO public.profiles (id, tier)
  VALUES (NEW.id, 'free')
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Backfill everyone who signed up while the schema was missing.
INSERT INTO public.users (id, business_name, email)
SELECT u.id, COALESCE(NULLIF(split_part(u.email, '@', 1), ''), 'account'), u.email
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT DO NOTHING;

-- Every user needs a profile row, or their plan is unknown. Note this gives
-- existing users demo_used = false: they each get one free audit from today,
-- which is the generous reading and the only one that does not punish people
-- for a bug that was ours.
INSERT INTO public.profiles (id)
SELECT id FROM public.users
ON CONFLICT DO NOTHING;

-- ── 4. Agency whitelist ──────────────────────────────────────
-- Kept for completeness, but note it is no longer what decides anything:
-- analyze.js checks AGENCY_EMAILS against the email Supabase returns for the
-- token, precisely because this trigger can miss. It fires AFTER INSERT on
-- public.users, and handle_new_user above inserts the users row *before* the
-- profiles row — so on a fresh signup the UPDATE below matches zero rows.
-- The backfill at the end is what actually sets the tier.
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
    INSERT INTO public.profiles (id, tier, upgraded_at)
    VALUES (NEW.id, 'premium', NOW())
    ON CONFLICT (id) DO UPDATE SET tier = 'premium', upgraded_at = NOW();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_agency_user_created ON public.users;
CREATE TRIGGER on_agency_user_created
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.check_agency_email();

UPDATE public.profiles p
SET tier = 'premium', upgraded_at = NOW()
WHERE p.id IN (
  SELECT u.id FROM public.users u
  WHERE u.email IN ('creative.udaann@gmail.com', 'udaann@gmail.com')
);

-- ── 5. Row Level Security ────────────────────────────────────
ALTER TABLE public.users             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_links      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audits            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.metrics_history   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.action_items      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_payments  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_downloads  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_runs        ENABLE ROW LEVEL SECURITY;

-- The wide-open policies from 001, if this database ever got them.
DROP POLICY IF EXISTS "Allow public insert on users"           ON public.users;
DROP POLICY IF EXISTS "Allow public insert on social_links"    ON public.social_links;
DROP POLICY IF EXISTS "Allow public insert on audits"          ON public.audits;
DROP POLICY IF EXISTS "Allow public insert on metrics_history" ON public.metrics_history;
DROP POLICY IF EXISTS "Allow public insert on action_items"    ON public.action_items;
DROP POLICY IF EXISTS "Allow public insert on feedback"        ON public.feedback;
DROP POLICY IF EXISTS "Allow public select on audits"          ON public.audits;
DROP POLICY IF EXISTS "Allow public select on action_items"    ON public.action_items;

DROP POLICY IF EXISTS "read own user row" ON public.users;
CREATE POLICY "read own user row" ON public.users
  FOR SELECT TO authenticated USING (id = auth.uid());
DROP POLICY IF EXISTS "update own user row" ON public.users;
CREATE POLICY "update own user row" ON public.users
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- profiles: readable by the owner. `tier` is writable by nobody holding the
-- anon key — it changes through your admin / service-role flow after a payment
-- is verified, never from a browser.
--
-- `demo_used` is the one exception, and it is a one-way latch. The analyze
-- function has to set it after a free user's first audit, and it runs with the
-- caller's own token, so with no UPDATE grant at all that write silently did
-- nothing and one free demo became unlimited free demos. Two things keep the
-- exception narrow:
--
--   * the column grant — UPDATE is revoked wholesale and handed back for
--     demo_used / demo_used_at only, so `tier` stays unreachable; and
--   * WITH CHECK (demo_used IS TRUE) — the row can only ever end up spent.
--     Anyone replaying the request in devtools can spend their own demo. They
--     cannot give it back.
REVOKE UPDATE, INSERT, DELETE ON public.profiles FROM anon, authenticated;
GRANT UPDATE (demo_used, demo_used_at) ON public.profiles TO authenticated;

DROP POLICY IF EXISTS "read own profile" ON public.profiles;
CREATE POLICY "read own profile" ON public.profiles
  FOR SELECT TO authenticated USING (id = auth.uid());
DROP POLICY IF EXISTS "spend own demo" ON public.profiles;
CREATE POLICY "spend own demo" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND demo_used IS TRUE);

DROP POLICY IF EXISTS "read own links" ON public.social_links;
CREATE POLICY "read own links" ON public.social_links
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "insert own links" ON public.social_links;
CREATE POLICY "insert own links" ON public.social_links
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "update own links" ON public.social_links;
CREATE POLICY "update own links" ON public.social_links
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- audits: the daily allowance is counted from these rows, so a user must not
-- be able to delete them. SELECT / INSERT / UPDATE only, no DELETE policy.
DROP POLICY IF EXISTS "read own audits" ON public.audits;
CREATE POLICY "read own audits" ON public.audits
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "insert own audits" ON public.audits;
CREATE POLICY "insert own audits" ON public.audits
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "update own audits" ON public.audits;
CREATE POLICY "update own audits" ON public.audits
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "read own metrics history" ON public.metrics_history;
CREATE POLICY "read own metrics history" ON public.metrics_history
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );
DROP POLICY IF EXISTS "insert own metrics history" ON public.metrics_history;
CREATE POLICY "insert own metrics history" ON public.metrics_history
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "read own action items" ON public.action_items;
CREATE POLICY "read own action items" ON public.action_items
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );
DROP POLICY IF EXISTS "insert own action items" ON public.action_items;
CREATE POLICY "insert own action items" ON public.action_items
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "insert own payment" ON public.pending_payments;
CREATE POLICY "insert own payment" ON public.pending_payments
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "read own payments" ON public.pending_payments;
CREATE POLICY "read own payments" ON public.pending_payments
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "snapshots readable by signed-in users" ON public.profile_snapshots;
CREATE POLICY "snapshots readable by signed-in users"
  ON public.profile_snapshots FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "snapshots insertable by signed-in users" ON public.profile_snapshots;
CREATE POLICY "snapshots insertable by signed-in users"
  ON public.profile_snapshots FOR INSERT TO authenticated
  WITH CHECK (created_by IS NULL OR created_by = auth.uid());

-- audit_runs: read and append your own. No UPDATE and no DELETE policy, on
-- purpose — this table is the allowance, so a row in it has to be permanent.
REVOKE UPDATE, DELETE ON public.audit_runs FROM anon, authenticated;

DROP POLICY IF EXISTS "read own runs" ON public.audit_runs;
CREATE POLICY "read own runs" ON public.audit_runs
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "insert own runs" ON public.audit_runs;
CREATE POLICY "insert own runs" ON public.audit_runs
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "read own downloads" ON public.report_downloads;
CREATE POLICY "read own downloads" ON public.report_downloads
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "insert own downloads" ON public.report_downloads;
CREATE POLICY "insert own downloads" ON public.report_downloads
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

-- feedback: the contact form must work for logged-out visitors, so insert
-- stays open. There is deliberately no SELECT policy — nobody can read it
-- back through the API.
DROP POLICY IF EXISTS "Allow public insert on feedback" ON public.feedback;
DROP POLICY IF EXISTS "public can submit feedback" ON public.feedback;
CREATE POLICY "public can submit feedback" ON public.feedback
  FOR INSERT TO anon, authenticated WITH CHECK (true);

-- ── 6. Verify ────────────────────────────────────────────────
-- Run this afterwards. Every row must read OK. If `profiles` is missing here,
-- the paywall is still open and the sign-in 404 is still there.
SELECT
  t.name AS table_name,
  CASE WHEN to_regclass('public.' || t.name) IS NULL THEN 'MISSING' ELSE 'OK' END AS status
FROM (VALUES
  ('users'), ('profiles'), ('social_links'), ('audits'), ('metrics_history'),
  ('action_items'), ('pending_payments'), ('feedback'), ('profile_snapshots'),
  ('report_downloads'), ('audit_runs')
) AS t(name);
