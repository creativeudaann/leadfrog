# LeadFrog Paywall System — Deployment Guide

**Date:** 2026-09-17  
**Status:** Ready to deploy  
**Tests:** All 61 assertions passing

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
- [ ] **Authentication → Providers → Google**
  - Enable Google
  - Add your OAuth client ID & secret from Google Cloud
  - Redirect URL: `https://yzstpthgeuxhenxfdkla.supabase.co/auth/v1/callback`
  - Site URL (allow-list): Your production domain + localhost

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

