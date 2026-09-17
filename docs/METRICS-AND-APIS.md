# LeadFrog — APIs and Measurement Criteria

The rule the whole system is built on: **an audit reports what was measured, or it
reports that it could not measure it.** No estimates dressed up as data.

The report is 16 sections and 143 line items. How many are measured depends
entirely on what the platform publishes — for `@natgeo`, 85 of the 143. The
coverage figure below is narrower on purpose: it counts only the 118 lines in
the 13 measurement sections, because sections 1, 15 and 16 are commentary
derived from those and would otherwise inflate the number. Run live against real
accounts (2026-09-17):

| Platform | Measured | Coverage | Overall score |
|---|---|---|---|
| Instagram (`@natgeo`, 30 posts) | 60 / 118 | 89% | published |
| TikTok (`@nba`, 30 posts) | 63 / 118 | 89% | published |
| Facebook Page (`NASA`, profile only) | 13 / 118 | 9% | **withheld** |

Every line that is not measured states why, and what would unlock it.

### Two lock labels

Every locked card carries one of exactly two phrases, so a reader never has to
guess whether a blank is a limitation or a failure:

- **Account Insights access required** — the platform has the number but keeps it
  behind the owner's Insights API: reach, impressions, saves and shares (where
  not public), story analytics, profile visits, link clicks and CTR, audience
  age/gender/location, DM response time.
- **Unavailable from public profile** — no public endpoint carries it at all:
  follower growth before a second snapshot exists, leads, bookings, sales,
  conversion rate, content pillars, highlights, pinned posts, location tags.

### The score is withheld below 25% coverage

An overall grade drawn from a handful of profile checks would read as a verdict
on the whole account. Below a quarter of the scoring model, `overallScore` comes
back `null` and the overview line says why — which is what happens on Facebook,
where the public endpoint returns no posts at all.

---

## 1. Which API per platform

| Platform | API in use | What it returns | Cost / gate |
|---|---|---|---|
| **Instagram** | Graph API `business_discovery` when `IG_USER_ID` + `IG_ACCESS_TOKEN` are both set, otherwise the **RapidAPI scraper** | Followers, follows, media count, bio, website, picture, plus recent media with like/comment counts, type, timestamp, caption, permalink. **No play counts** on the scraper path | Graph API is free but needs a Meta app, an IG Business account + linked Page and App Review. The scraper needs only a RapidAPI subscription |
| **TikTok** | **RapidAPI** `tiktok-api23` | Followers, following, likes, video count, bio, link, plus per-video plays, likes, comments, **shares and saves** | RapidAPI subscription. The only platform here that publishes shares and saves |
| **Facebook** | **RapidAPI** `facebook-pages-scraper2` | Page profile only: followers, bio, category, website, contact | RapidAPI subscription. **Returns no posts**, so post-derived lines all lock |
| **YouTube** | **Data API v3** (`channels` → `playlistItems` → `videos`) | Subscribers, views, video count, description, plus per-video views/likes/comments/duration | Free, 10,000 units/day. One audit ≈ 5 units |
| X / Twitter | API v2 `users` + `tweets` with `public_metrics` | Followers, per-tweet metrics | Paid Basic tier — not implemented |
| LinkedIn | Marketing Developer Platform (page admin OAuth) | Page + post analytics | Partner application — not implemented |
| Pinterest / Threads | Owner OAuth only | The owner's own analytics | Not implemented |

Auditable today from a public handle: **Instagram, TikTok, Facebook, YouTube**.
LinkedIn, X, Pinterest and Threads return an explicit "the owner has to connect
this account" message rather than a report.

### Setup

All three scraper platforms run off one key. Put it in `.env.local`:

```bash
RAPIDAPI_KEY=your-key
RAPIDAPI_IG_HOST=instagram-api-fast-reliable-data-scraper.p.rapidapi.com
RAPIDAPI_TT_HOST=tiktok-api23.p.rapidapi.com
RAPIDAPI_FB_HOST=facebook-pages-scraper2.p.rapidapi.com
```

Instagram prefers the official Graph API whenever **both** values are present —
with either blank it falls back to the scraper above:

```bash
# 1. IG account → Business/Creator, linked to a Facebook Page
# 2. developers.facebook.com → app → add Instagram Graph API
# 3. Long-lived page token (instagram_basic + pages_read_engagement)
curl "https://graph.facebook.com/v21.0/me/accounts?fields=instagram_business_account&access_token=TOKEN"
# → IG_USER_ID (the instagram_business_account.id) + IG_ACCESS_TOKEN

# YouTube
# console.cloud.google.com → enable "YouTube Data API v3" → API key → YOUTUBE_API_KEY
```

`.env.local` is gitignored. Never commit a key.

---

## 2. The 16 sections

Counts below are for a healthy Instagram account with a prior snapshot.

| Section | Measured | Locked |
|---|---|---|
| 1. Overall Audit | 7 | 0 |
| 2. Profile Audit | 11 | 1 |
| 3. Account Growth | 5 | 1 |
| 4. Posting Activity | 8 | 0 |
| 5. Engagement | 7 | 4 |
| 6. Content Performance | 8 | 3 |
| 7. Content Quality | 8 | 4 |
| 8. Hashtag & SEO | 8 | 1 |
| 9. Posting Time | 6 | 0 |
| 10. Audience Quality | 2 | 5 |
| 11. Community Management | 0 | 8 |
| 12. Reach & Awareness | 0 | 9 |
| 13. Conversion | 0 | 10 |
| 14. Competitor Comparison | 0 (9 with competitors) | 9 |
| 15. Final Recommendations | 11 | 0 |
| 16. Action Brief | 7 | 0 |
| **Total** | **88** | **56** |

On TikTok, section 5 gains four more measured lines — average shares, average
saves, average views and the per-follower engagement rate are public there.

### Which denominator the engagement rate uses

Engagement is measured against **views wherever the platform publishes a view
count across the sample** — TikTok and YouTube do, Instagram's public endpoint
does not. A per-follower rate on an account that posts nine times a day measures
posting volume, not performance: NBA's 27M followers against ~9k likes a post
reads as 0.02%, which says nothing about how those posts did. Measured against
views the same sample is 9.3%.

Both rates are on the report. The benchmarkable one carries the score; the other
is labelled "for reference" and is not scored, so nothing is counted twice.

### Section 16 — the Action Brief

Sections 1–15 say what is true about the account. Section 16 says what to do
about it, in sentences that carry their own evidence:

> **Format To Prioritise** — carousels earn 2.2× what your Reels do — take them
> from 13% of output to 40%
> *122.4K average interactions on 4 carousels against 56.9K on 18 Reels. That is
> roughly 1 more carousel a week at the target cadence.*

Every number in a brief line was measured on that account in this run. There is
no advice-generation model and no template filled with plausible figures: if the
measurement behind a line is missing, the line locks like any other. Generic
advice would be cheaper to produce and worth less than a blank, because a blank
is at least honest about what it knows.

`action_headline` — the single highest-leverage move, chosen by which scored
metric sits furthest below target — stays outside the paywall. A free report
that says nothing useful never gets read as far as a price.

### Times are local, and windows need a sample behind them

Posting windows are reported in the reader's timezone, set by `REPORT_TIMEZONE`
(`npt` default, also `ist` and `utc`). Nepal Time is UTC+05:45 — "post at 18:00
UTC" is 23:45 in Kathmandu, which is not advice anyone can schedule against.

A 30-post sample spread over 56 weekday×3-hour buckets leaves most buckets
holding a single post, and ranking those produces confident nonsense — an early
run of this engine reported a "53.5× difference" between two windows holding one
post each. So a window now needs **3 posts** before it can carry a
recommendation. Where the weekday split is too thin, the engine falls back to
time-of-day pooled across weekdays and says which basis it used; where even that
is too thin, the whole timing block locks with the sample size stated.

### Pinned posts are not publishing dates

A pinned post is served at the top of the feed however old it is. Instagram's
feed endpoint flags it (`timeline_pinned_user_ids`), so the engine keeps pinned
posts **in** engagement and content averages and **out** of cadence, gaps,
consistency, last-post date and engagement trend. One pinned launch post from
last year otherwise reads as a 400-day posting gap. Where a platform does not
expose the flag, nothing is excluded and the report says so.

### What each locked item is waiting for

| Lock reason | Card label | Sections | Unlocks when |
|---|---|---|---|
| Owner Insights API | Account Insights access required | 5 (shares, saves — except on TikTok), 10 (demographics), 11 (all), 12 (reach, impressions, profile visits, story analytics) | The client connects the account via OAuth |
| Owner + external systems | Unavailable from public profile | 13 (all conversion) | CRM / GA4 / booking system is connected |
| Image or language model | Unavailable from public profile | 7 (visual quality, branding consistency, spelling, subtitles) | A vision/LLM pass is added — deliberately out of the public-data audit |
| Your own input | Unavailable from public profile | 6 (content pillars), 10 (target audience), 14 (competitors) | You supply the pillar list, target definition or competitor handles |
| A second audit | Unavailable from public profile | 3 (growth, monthly growth, trend) | The next run — a snapshot is stored on every audit |
| Not in the API | Unavailable from public profile | 2 (highlights; pinned posts on platforms other than Instagram), 8 (location tags) | Not available from any public endpoint |

### Notable formulas

| Item | Formula | Scored against |
|---|---|---|
| Engagement rate | `median((likes + comments) ÷ base) × 100`, where `base` is views wherever the platform publishes them (TikTok, YouTube) and followers otherwise | Follower bands (IG <10k: weak <0.8%, strong >3.5%) or view bands (TikTok: weak <2.5%, strong >9%) |
| Engagement trend | recent half vs older half of the sample | Flat = 60, +50% = 100 |
| Growth | `Δfollowers ÷ start × (30 ÷ days)` | Needs a stored snapshot |
| Posting consistency | `stdev(gaps) ÷ mean(gap)` | Lower is better |
| Conversation rate | `comments ÷ (likes + comments) × 100` | Weak <0.5%, strong >3.5% |
| Hook quality | First line scored on length (25–90 chars), question, number, pattern-break word | Averaged across captions |
| Promo vs value | Share of captions with promotional vs teaching language | Penalty past 30% promotional |
| Hashtag strategy | Tags/post vs platform range, weighted by unique-tag ratio | IG 3–20, TikTok 2–8 |
| Posting window | Avg interactions by weekday × 3-hour bucket in the reader's timezone, windows under 3 posts discarded, falling back to time-of-day pooled across weekdays | Share of posts in the top 3 windows |
| Fake-follower signal | Engagement rate vs the floor for that audience size | Under half the floor = warning |
| Audience quality | Engagement-vs-size + follow ratio | Proxy only; real demographics are owner-only |

Heuristics are labelled as such in the report text: keyword clustering is called
keyword clustering, not "AI topic analysis".

**Overall score** = weighted mean of the 15 scoring metrics that were measured,
shown next to **coverage %**. Locked lines never count as zero.

---

## 3. Scoring model

Two curve shapes, both in [metrics.js](../netlify/functions/lib/metrics.js):

- `scoreLadder(value, {poor, ok, good, great})` — piecewise-linear 0→100 for
  "more is better" metrics, anchored on published benchmarks.
- `scoreRange(value, {min, ideal, max})` — for metrics where overdoing it hurts
  (posting 30×/week, 30 hashtags a post): peaks at `ideal`, penalised past `max`.

Benchmarks live in `ER_BANDS`, `CADENCE` and `HASHTAGS`. Retune them against your
own client data — that is the asset that makes this better than a generic tool.

Sections 1 and 15 are generated in
[recommendations.js](../netlify/functions/lib/recommendations.js) from measured
metrics only: strengths, problems, priorities weighted by metric importance,
stop/start/continue, and a 30-day plan whose week 4 is "re-run this audit", at
which point growth and trend become measurable.

---

## 4. Request flow

```
browser  →  POST /.netlify/functions/analyze
            { platform, username, competitors?: [up to 3] }
            Authorization: Bearer <supabase session jwt>
              ↓ verifies the JWT server-side, per-user hourly throttle
            providers.js  →  Instagram Graph / YouTube Data API (+ competitors)
              ↓ normalized { profile, posts }
            metrics.js + competitors.js + recommendations.js
              ↓ 15 sections, 134 items, each measured or explained
              ↓ stores a follower snapshot so growth works next time
browser  ←  200 measured data, or 4xx/5xx with a reason. Never invented numbers.
```

Error codes: `auth_required`, `rate_limited`, `account_not_found`,
`account_private`, `provider_unconfigured`, `platform_unsupported`,
`upstream_timeout`. A competitor that fails to load degrades to a note on the
report instead of failing the audit.

The TikTok scraper intermittently answers 200 with an empty payload for an
account that exists, so that lookup is retried once before the audit reports
`account_not_found` — calling a flaky upstream a missing account is the same
kind of lie as inventing the numbers.

---

## 5. Cost, time and failure

Every scraper call is a paid request against a monthly allowance, and the
function that makes them is killed at 10 seconds. Three mechanisms in
[resilience.js](../netlify/functions/lib/resilience.js) and the providers keep
both facts from turning into failed audits.

### The allowance is smaller than it looks

One Instagram audit is **up to 5 upstream calls** — one profile lookup plus up
to four feed pages. A RapidAPI free plan of 100 requests a month is therefore
**about 20 audits a month in total**, not 20 a day and not 20 per user. Check
the plan before promising anyone a free tier:

```bash
curl -s -i "https://$RAPIDAPI_IG_HOST/profile?username=natgeo" \
  -H "x-rapidapi-key: $RAPIDAPI_KEY" -H "x-rapidapi-host: $RAPIDAPI_IG_HOST" \
  | grep -i x-ratelimit
```

Competitor comparison multiplies this: three rivals is four accounts, so up to
20 calls for one report. It is a paid feature, and the handler now **skips the
lookups entirely for free accounts** rather than paying for data it is about to
lock — the earlier version fetched all three and then rendered a locked card.

### Cache

Successful account fetches are cached for `PROVIDER_CACHE_TTL_MS` (15 min
default), keyed on `platform:handle` lowercased. Competitor handles repeat far
more than audited handles do — several agencies benchmarking against the same
few local brands is the normal case — so that is where the saving lands.
Measured on a live account: a repeat lookup went from 3 upstream calls and 15.8s
to 0 calls and 0.00s.

Failures are never cached. That TikTok endpoint answers 200-with-empty-body
often enough that caching one as "no such account" would turn a blip into a
fifteen-minute lie.

The cache lives in module memory, so it is per warm container and empty after a
cold start. That is the same trade the rate limiter makes, for the same reason:
a shared cache means a service-role key and a round trip on the hot path, and
this project has no dependencies. Read it as "narrows the waste", not
"eliminates it".

### Circuit breaker

After `PROVIDER_FAILURE_THRESHOLD` consecutive upstream faults (4 by default) a
platform stops being called for `PROVIDER_COOLDOWN_MS` (2 min), and audits for
it fail immediately with `provider_down` and a retry hint. A scraper returning
500s, or a plan that has run out, will not fix itself inside one audit — every
further call is a paid request for a known failure that the user waits for.

What counts as a fault is deliberately narrow: `upstream_timeout`,
`upstream_unreachable`, `provider_error`, `provider_auth`, `provider_quota`. A
404 is **not** a fault — one user's typo must never take a platform down for
everyone on that container. After the cooldown the circuit half-opens and the
next real call decides.

### Time budget

| Setting | Default | Bounds |
|---|---|---|
| `PROVIDER_FETCH_TIMEOUT_MS` | 7000 | One upstream call |
| `PROVIDER_ACCOUNT_BUDGET_MS` | 8000 | One whole account: profile + all feed pages |
| `COMPETITOR_BUDGET_MS` | 2500 | One rival — it feeds one comparison section, not a deep content read |
| `ANALYSIS_BUDGET_MS` | 8500 | After this, remaining rivals are skipped with a note |

Paging stops when less than 1.8s of the account budget remains, and the audit
proceeds on the posts it actually got — a smaller sample is a real measurement
and the report states its size, while a timeout is nothing at all. A rival is
never *started* unless enough budget remains to finish it.

Measured before and after on a live TikTok audit with one competitor: **13.3s →
7.5s**, with the competitor still compared.

Raising `ANALYSIS_BUDGET_MS` above the platform's function timeout does nothing
except move where the failure happens. Raise the Netlify function timeout first.

### Error codes an operator needs to tell apart

`provider_quota` means the plan's allowance is spent — upgrade or wait for the
window. `provider_auth` means the key is not subscribed to that endpoint. These
look identical over the wire on some hosts: the free Instagram plan answers an
exhausted quota with `403` and `"reached requests limit"` rather than `429`, so
the body is inspected before the status is trusted. Being told to check a key
that is fine sends you looking in the wrong place.

---

## 6. Tests

```bash
node tests/metrics.test.js    # engine: sections, formulas, honesty contract
node tests/handler.test.js    # endpoint: auth, validation, rate limit, competitors
node tests/render.test.js     # client: URL validation, XSS escaping, rendering
node tests/resilience.test.js # cache, circuit breaker, time budget
```

75 assertions, no framework, no dependencies.

`REPORT_TIMEZONE=npt` (default) controls the timezone every posting window is
reported in. Set it per deployment, not per user — a report is read in the
market it is sold in.
