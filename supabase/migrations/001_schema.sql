-- ============================================
-- LeadForge Database Schema (Nepal Focus)
-- Powered by Udaan Creatives & Advisory
-- ============================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── Table 1: Users ──
CREATE TABLE IF NOT EXISTS users (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  business_name TEXT NOT NULL,
  location TEXT,
  email TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 2: Social Links ──
CREATE TABLE IF NOT EXISTS social_links (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  platform_name TEXT NOT NULL CHECK (platform_name IN ('facebook', 'tiktok', 'instagram', 'youtube', 'linkedin', 'twitter')),
  handle_url TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, platform_name, handle_url) -- Prevent duplicate saved links per user
);

-- ── Table 3: Audits ──
CREATE TABLE IF NOT EXISTS audits (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  social_link_id UUID REFERENCES social_links(id) ON DELETE CASCADE UNIQUE, -- Strictly one current audit per link
  health_score INTEGER NOT NULL CHECK (health_score >= 0 AND health_score <= 100),
  raw_data JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 4: User Profiles (Tiers) ──
CREATE TABLE IF NOT EXISTS profiles (
  id UUID REFERENCES users(id) ON DELETE CASCADE PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'basic', 'premium')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 5: Metrics History ──
CREATE TABLE IF NOT EXISTS metrics_history (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  audit_id UUID REFERENCES audits(id) ON DELETE CASCADE,
  followers INTEGER NOT NULL DEFAULT 0,
  reach INTEGER NOT NULL DEFAULT 0,
  engagement NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 5: Action Items ──
CREATE TABLE IF NOT EXISTS action_items (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  audit_id UUID REFERENCES audits(id) ON DELETE CASCADE,
  recommendation TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 6: Pending Payments ──
CREATE TABLE IF NOT EXISTS pending_payments (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  target_tier TEXT NOT NULL CHECK (target_tier IN ('basic', 'premium')),
  transaction_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Table 7: Feedback (Preserved from v1) ──
CREATE TABLE IF NOT EXISTS feedback (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) <= 200),
  email TEXT NOT NULL CHECK (char_length(email) <= 320),
  phone TEXT CHECK (char_length(phone) <= 50),
  message TEXT NOT NULL CHECK (char_length(message) <= 5000),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── Row Level Security ──
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE metrics_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE action_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;

-- Base Policies (Public access for the LeadTool hook)
-- For a real production app, limit these to authenticated users.
CREATE POLICY "Allow public insert on users" ON users FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Allow public insert on social_links" ON social_links FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Allow public insert on audits" ON audits FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Allow public insert on metrics_history" ON metrics_history FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Allow public insert on action_items" ON action_items FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Allow public insert on feedback" ON feedback FOR INSERT TO anon, authenticated WITH CHECK (true);

-- Anyone can read their own audits (if RLS is fully mapped to user auth)
-- But for the public tool, we allow public read.
CREATE POLICY "Allow public select on audits" ON audits FOR SELECT USING (true);
CREATE POLICY "Allow public select on action_items" ON action_items FOR SELECT USING (true);
