-- ============================================
-- LeadFrog — Audit v2
-- Powered by Udaan Creatives & Advisory
--
-- Run this after 001_schema.sql (Supabase → SQL Editor → Run).
-- It does three things:
--   1. Bridges auth.users into public.users + profiles, so inserts stop
--      failing the foreign key (nothing was ever being saved before).
--   2. Adds profile_snapshots, which is what makes growth measurable
--      instead of guessed.
--   3. Replaces the "public can do anything" policies with per-user RLS,
--      and turns RLS on for profiles + pending_payments (they had none,
--      so anyone holding the anon key could read payments or grant
--      themselves a premium tier).
-- ============================================

-- ── 1. auth.users → public.users + profiles ──────────────────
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
    COALESCE(NEW.raw_user_meta_data ->> 'business_name', split_part(NEW.email, '@', 1)),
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

-- Backfill everyone who signed up before this migration
INSERT INTO public.users (id, business_name, email)
SELECT u.id, split_part(u.email, '@', 1), u.email
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO public.profiles (id)
SELECT id FROM public.users
ON CONFLICT DO NOTHING;

-- ── 2. Follower snapshots (growth needs two data points) ─────
CREATE TABLE IF NOT EXISTS public.profile_snapshots (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  followers INTEGER NOT NULL CHECK (followers >= 0),
  post_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS profile_snapshots_lookup
  ON public.profile_snapshots (platform, handle, created_at);

ALTER TABLE public.profile_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "snapshots readable by signed-in users" ON public.profile_snapshots;
CREATE POLICY "snapshots readable by signed-in users"
  ON public.profile_snapshots FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "snapshots insertable by signed-in users" ON public.profile_snapshots;
CREATE POLICY "snapshots insertable by signed-in users"
  ON public.profile_snapshots FOR INSERT TO authenticated
  WITH CHECK (created_by IS NULL OR created_by = auth.uid());

-- ── 3. Row Level Security, per user ──────────────────────────
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.metrics_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.action_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;

-- Drop the wide-open policies from 001
DROP POLICY IF EXISTS "Allow public insert on users" ON public.users;
DROP POLICY IF EXISTS "Allow public insert on social_links" ON public.social_links;
DROP POLICY IF EXISTS "Allow public insert on audits" ON public.audits;
DROP POLICY IF EXISTS "Allow public insert on metrics_history" ON public.metrics_history;
DROP POLICY IF EXISTS "Allow public insert on action_items" ON public.action_items;
DROP POLICY IF EXISTS "Allow public select on audits" ON public.audits;
DROP POLICY IF EXISTS "Allow public select on action_items" ON public.action_items;

-- users: read/update your own row only
CREATE POLICY "read own user row" ON public.users
  FOR SELECT TO authenticated USING (id = auth.uid());
CREATE POLICY "update own user row" ON public.users
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- profiles: readable by the owner. No update policy on purpose — tier is
-- changed by your admin/service-role flow after a payment is verified,
-- never by the browser.
CREATE POLICY "read own profile" ON public.profiles
  FOR SELECT TO authenticated USING (id = auth.uid());

-- social_links: full ownership of your own rows (upsert needs all three)
CREATE POLICY "read own links" ON public.social_links
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "insert own links" ON public.social_links
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "update own links" ON public.social_links
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- audits: same
CREATE POLICY "read own audits" ON public.audits
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "insert own audits" ON public.audits
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "update own audits" ON public.audits
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- metrics_history / action_items: reachable only through your own audits
CREATE POLICY "read own metrics history" ON public.metrics_history
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );
CREATE POLICY "insert own metrics history" ON public.metrics_history
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );
CREATE POLICY "read own action items" ON public.action_items
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );
CREATE POLICY "insert own action items" ON public.action_items
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.audits a WHERE a.id = audit_id AND a.user_id = auth.uid())
  );

-- pending_payments: submit and read your own, never anyone else's
CREATE POLICY "insert own payment" ON public.pending_payments
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "read own payments" ON public.pending_payments
  FOR SELECT TO authenticated USING (user_id = auth.uid());

-- feedback: the contact form must work for logged-out visitors, so insert
-- stays open. There is deliberately no SELECT policy — nobody can read it
-- back through the API.
DROP POLICY IF EXISTS "Allow public insert on feedback" ON public.feedback;
CREATE POLICY "public can submit feedback" ON public.feedback
  FOR INSERT TO anon, authenticated WITH CHECK (true);
