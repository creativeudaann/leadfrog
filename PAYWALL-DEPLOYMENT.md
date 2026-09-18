# LeadFrog Paywall System — Deployment Guide

**Date:** 2026-09-17  
**Status:** Ready to deploy  
**Tests:** All 61 assertions passing

---

## ⚠️ Read this first — 2026-09-18

The paywall described below was written but **never actually switched on**, and
two reported symptoms both trace to the same cause.

**Root cause:** migrations 001–003 were never applied to the live Supabase
project. `public.profiles` does not exist there. Every plan lookup answers:

```
404  {"code":"PGRST205","message":"Could not find the table 'public.profiles' in the schema cache"}
```

- **The 404 after signing in with email.** Sign-in itself works. The page then
  immediately looks up your plan, and *that* is what 404s.
- **Unlimited free audits.** The function caught the 404, logged a warning, and
  continued with tier `free`, demo unused, zero audits today — the exact shape
  of a brand-new user. So the paywall approved everyone, every time, and paid
  for it out of the RapidAPI quota.

### Fix, in order

1. **Run `supabase/migrations/004_repair.sql`** — Supabase → SQL Editor → paste
   → Run. It is idempotent and safe on a database in any state; do *not* run
   001/002/003 by hand instead, their `CREATE POLICY` lines abort on anything
   that already exists. The query at the bottom of the file prints one row per
   table: every one must say `OK`.
2. **Supabase → Authentication → Providers → Email: turn "Confirm email" ON.**
   It is currently off (`mailer_autoconfirm: true`), so anyone can register
   `anything@anything.com`, get a session instantly with no working mailbox,
   and collect a fresh free demo. This is the second, independent way the
   product is being used without paying, and no amount of code fixes it —
   it is a dashboard setting.
3. **Deploy `netlify/functions/analyze.js`** (the paywall now fails closed) and
   **`public/app.js`**.

### Also worth knowing

### Enabling Google sign-in

It is currently **off** (`"google": false` in the project's auth settings), so
the button on the sign-in modal cannot work. Turning it on is dashboard work in
two places, and needs OAuth credentials that only you can create.

**1. Google Cloud Console** — <https://console.cloud.google.com/apis/credentials>

- Create (or pick) a project → **Create Credentials → OAuth client ID** →
  application type **Web application**.
- **Authorized JavaScript origins:** your production site origin, plus
  `http://localhost:8888` for `netlify dev`.
- **Authorized redirect URI** — this one is Supabase's, not your site's, and it
  must be exact:

  ```
  https://yzstpthgeuxhenxfdkla.supabase.co/auth/v1/callback
  ```

- If the app is not marked Internal, fill in the **OAuth consent screen** and
  publish it, or only test users you list by hand can sign in.
- Copy the **Client ID** and **Client secret**.

**2. Supabase** — Authentication → Providers → Google

- Toggle **Enable Sign in with Google**, paste the client ID and secret, save.
- Then Authentication → **URL Configuration**: set **Site URL** to your
  production origin, and add both of these to **Redirect URLs**:

  ```
  https://<your-production-domain>/**
  http://localhost:8888/**
  ```

  The app asks to come back to `window.location.origin + pathname`, so an
  origin missing from this list fails the round trip *after* Google has already
  approved it — which reads as "Google is broken" rather than "a URL is not on
  a list".

**Verify** with no dashboard access needed — this must print `"google":true`:

```bash
curl -s https://yzstpthgeuxhenxfdkla.supabase.co/auth/v1/settings   -H "apikey: $SUPABASE_ANON_KEY" | grep -o '"google":[a-z]*'
```

Until that flips, `app.js` now checks the same endpoint before navigating and
shows *"Google sign-in is not available yet — please use email below"* inside
the modal. Previously the click threw the visitor off the site onto a raw
Supabase `404 Unsupported provider` page with no way back.
- A test account, `probe-leadfrog-test@example.com`, was created against the
  live project while diagnosing this. Delete it from Authentication → Users.

### What changed in the code

- **The paywall fails closed.** Every entitlement lookup that cannot be read
  now returns `503 usage_unavailable` instead of quietly granting a free audit.
  The old behaviour is what made a completely missing database look, from the
  outside, like a working product.
- **Usage is metered server-side.** The daily allowance used to be counted from
  `audits`, a table the *browser* writes after a report renders — so blocking
  that one request kept the count at zero forever. It is now counted from
  `audit_runs`, which `analyze.js` writes itself before answering, with no
  UPDATE or DELETE grant so rows cannot be erased.
- **`demo_used` can actually be written now.** `profiles` had no UPDATE policy
  at all, so the "one free demo" write silently did nothing. It is now a
  one-way latch: a column-level grant limited to `demo_used`/`demo_used_at`,
  and `WITH CHECK (demo_used IS TRUE)` so it can only ever be spent, never
  returned. `tier` remains unwritable from the browser.

---

## What Was Added

### 1. **Payment Verification & Tier System**
- ✅ Database migration (003_paywall.sql)
- ✅ Agency whitelist (@creative.udaann@gmail.com auto-premium)
- ✅ Demo limit (one free audit, then upgrade required)
- ✅ Tier-based scan limits (free: 1/day, basic: 3/day, premium: 30/day)
- ✅ Payment verification workflow

### 2. **Premium-Only Metrics**
Locked for free users, visible to Basic/Premium:
- Engagement Trend (recent vs older engagement delta)
- Growth Rate & Growth Trend (follower growth over time)
- Best Topic & Best Format (content performance analysis)
- Competitor Comparison (section 14)
- Priority Recommendations (actionable items)
- 30-Day Action Plan

### 3. **Report Download Feature**
- ✅ Download button on dashboard
- ✅ PDF export using html2pdf library
- ✅ Download limits by tier (free: 1/month, basic: 10/month, premium: unlimited)
- ✅ Download tracking in database

### 4. **Screenshot Watermark**
- ✅ CSS watermark "LeadFrog Premium" visible on print/screenshot
- ✅ Doesn't interfere with screen view
- ✅ Embedded watermark (no external image)

### 5. **UI Updates**
- ✅ "Premium feature" lock label (⭐ icon) on premium-only metrics
- ✅ Banner shown when premium metrics are locked
- ✅ Download button next to print button
- ✅ Session-aware Sign In/Sign Out in nav

---

## Deployment Checklist

### Backend
- [ ] Run migration: `supabase db push supabase/migrations/003_paywall.sql`
- [ ] Verify `profiles` table has: `demo_used`, `demo_used_at`, `upgraded_at`
- [ ] Verify `report_downloads` table created
- [ ] Verify `pending_payments` table has: `verified`, `verified_at`, `notes`

### Frontend
- [ ] Deploy updated `netlify/functions/analyze.js`
- [ ] Deploy updated `netlify/functions/lib/item.js`
- [ ] Deploy updated `public/app.js`
- [ ] Deploy updated `public/styles.css`
- [ ] Deploy updated `public/index.html`

### Supabase Config
- [ ] **Authentication → Providers → Google** — see "Enabling Google sign-in"
      at the top of this file for the full steps and the exact URLs.

### Fonepay Payment Flow
Currently the checkout flow:
1. User clicks upgrade → Fonepay QR shown
2. User scans & pays on mobile banking
3. User pastes transaction ID
4. System stores in `pending_payments` (verified=false)
5. **YOU:** Check Fonepay dashboard, verify payment, manually update tier

**To automate:** Ask Fonepay for webhook API or transaction lookup endpoint

---

## Files Changed

| File | Changes |
|---|---|
| `supabase/migrations/003_paywall.sql` | ✨ NEW: Database schema for paywall |
| `netlify/functions/analyze.js` | Tier checking, premium metric locking, demo tracking |
| `netlify/functions/lib/item.js` | PREMIUM_METRICS set, UNLOCK_PREMIUM, LOCK_PREMIUM |
| `public/app.js` | Download function, tier UI, premium banner, watermark |
| `public/index.html` | Download button in dashboard-actions (already added) |
| `public/styles.css` | Paywall styles, watermark, download button, premium lock visual |

---

## Testing

All 61 tests pass:
- `metrics.test.js`: 32 assertions ✓
- `handler.test.js`: 13 assertions ✓
- `render.test.js`: 16 assertions ✓

---

## Tier Limits & Pricing

| Tier | Scans/Day | Downloads/Month | Features |
|---|---|---|---|
| **Free** | 1 | 1 | Basic metrics only, one demo audit |
| **Basic** | 3 | 10 | All metrics, competitor comparison |
| **Premium** | 30 | Unlimited | All features, priority support |

---

## Known Limitations

1. **Payment Verification**: Currently manual (you verify on Fonepay). Auto-verify requires their API.
2. **PDF Download**: Uses html2pdf library from CDN (lightweight, no server cost)
3. **Watermark**: CSS-based, visible on print/screenshot but not obstructive to screen use
4. **Demo Tracking**: Stored at first audit; consider refunding if user disputes

---

## Next Steps

1. **Post-Deploy:**
   - Test free user → upgrade flow
   - Test payment → tier update
   - Verify premium metrics lock/unlock

2. **Future Enhancements:**
   - Fonepay webhook integration (auto-verify)
   - Email receipts on upgrade
   - Refund/downgrade flow
   - Usage dashboard (for you to monitor quota)

---

## Support

- Premium-locked metrics are clearly labeled with ⭐ icon
- Free users see upgrad options on every report
- Agency email (@creative.udaann@gmail.com) bypasses all limits
- No data is ever removed; tier only controls what's shown

