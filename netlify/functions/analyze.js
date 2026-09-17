// ============================================
// LeadFrog — Serverless Analysis Function
// Powered by Udaan Creatives & Advisory
//
// Contract: this endpoint returns measured data or an error. It never
// substitutes invented numbers for a failed lookup.
//
// Required env (Netlify → Site settings → Environment variables):
//   SUPABASE_URL, SUPABASE_ANON_KEY   — to verify the caller's session
//   One of:
//     IG_USER_ID + IG_ACCESS_TOKEN    — Instagram Graph API (preferred)
//     RAPIDAPI_KEY                    — third-party scraper fallback
//   YOUTUBE_API_KEY                   — YouTube Data API v3
// Optional:
//   POST_SAMPLE_SIZE (default 30), ANALYSIS_RATE_LIMIT (default 10/hour),
//   ALLOW_ANONYMOUS_ANALYSIS=true     — local dev only
// ============================================

const { fetchProfile, isConfigured, ProviderError } = require('./lib/providers');
const { analyze } = require('./lib/metrics');
const { PREMIUM_METRICS, UNLOCK_PREMIUM, locked } = require('./lib/item');

const SUPPORTED_PLATFORMS = [
    'instagram', 'youtube', 'facebook', 'tiktok', 'linkedin', 'twitter', 'pinterest', 'threads'
];
const USERNAME_RE = /^@?[A-Za-z0-9._-]{1,50}$/;

// Tier limits per day
const TIER_LIMITS = {
    free: 1,
    basic: 3,
    premium: 30
};

// Accounts that own this tool and are never billed or throttled by it. Set
// AGENCY_EMAILS on the deployment as a comma-separated list to change it
// without a code change; the default is the address the product is run from.
const AGENCY_EMAILS = new Set(
    (process.env.AGENCY_EMAILS || 'creative.udaann@gmail.com')
        .split(',')
        .map(e => e.trim().toLowerCase())
        .filter(Boolean)
);

// Best-effort throttle. Netlify may run several instances, so this narrows
// abuse rather than eliminating it — the auth check below is the real gate.
const HOUR = 60 * 60 * 1000;
const hits = new Map();

function rateLimited(key) {
    const max = Number(process.env.ANALYSIS_RATE_LIMIT || 10);
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(t => now - t < HOUR);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) hits.clear(); // keep the map bounded
    return recent.length > max;
}

function json(statusCode, payload) {
    return {
        statusCode,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify(payload)
    };
}

function fail(statusCode, code, message, extra) {
    return json(statusCode, Object.assign({ ok: false, code, error: message }, extra || {}));
}

// Verify the Supabase session server-side. The client cannot fake this.
//
// Returns { user } or { reason }. The reason matters: "no token", "this
// deployment has no Supabase credentials" and "Supabase rejected the token" are
// three different problems with three different fixes, and collapsing them into
// one "Sign in to run an audit" tells a signed-in user to do the thing they have
// already done. A missing env var in particular is the operator's problem, and
// the message has to say so or it gets debugged from the wrong end.
async function getUser(authHeader) {
    const token = (authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return { reason: 'no_token' };
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return { reason: 'unconfigured' };

    try {
        const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
            headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_ANON_KEY }
        });
        if (res.status === 401 || res.status === 403) return { reason: 'rejected' };
        if (!res.ok) return { reason: 'unreachable' };
        const user = await res.json();
        return user && user.id ? { user } : { reason: 'rejected' };
    } catch {
        return { reason: 'unreachable' };
    }
}

const AUTH_FAILURES = {
    unconfigured: [503, 'server_unconfigured',
        'This deployment cannot verify sign-ins: SUPABASE_URL and SUPABASE_ANON_KEY are not set on the ' +
        'function environment. That is a server configuration problem, not your account — signing in again will not help.'],
    rejected: [401, 'session_expired',
        'Your session is no longer valid, even though the browser still shows you as signed in. Sign out, sign back in, and retry.'],
    unreachable: [503, 'auth_unreachable',
        'Could not reach the account service to check your sign-in. Try again in a moment.'],
    no_token: [401, 'auth_required', 'Sign in to run an audit.']
};

// Follower snapshots make growth measurable on the next run. Best effort:
// if the table or the permissions are missing, growth stays "unavailable".
async function readHistory(token, platform, username) {
    if (!process.env.SUPABASE_URL || !token) return [];
    try {
        const url = `${process.env.SUPABASE_URL}/rest/v1/profile_snapshots` +
            `?select=followers,created_at&platform=eq.${encodeURIComponent(platform)}` +
            `&handle=eq.${encodeURIComponent(username.toLowerCase())}&order=created_at.asc&limit=20`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_ANON_KEY }
        });
        if (!res.ok) return [];
        const rows = await res.json();
        return Array.isArray(rows) ? rows : [];
    } catch {
        return [];
    }
}

async function writeSnapshot(token, platform, username, profile) {
    if (!process.env.SUPABASE_URL || !token || !profile.followers) return;
    try {
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/profile_snapshots`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                apikey: process.env.SUPABASE_ANON_KEY,
                'Content-Type': 'application/json',
                Prefer: 'return=minimal'
            },
            body: JSON.stringify({
                platform,
                handle: username.toLowerCase(),
                followers: profile.followers,
                post_count: profile.postCount || 0
            })
        });
    } catch {
        /* non-fatal: the audit is still valid without a stored snapshot */
    }
}

// How long this handler may spend fetching before it stops adding competitors.
// A synchronous Netlify function is killed at 10s by default (26s on the plans
// that allow it), and the main account alone can take 8. Raise both together or
// not at all — a budget above the platform's limit is a budget that does nothing.
const REQUEST_BUDGET_MS = Number(process.env.ANALYSIS_BUDGET_MS || 8500);

// A rival feeds one comparison section — follower counts and headline
// engagement — not a deep content read, so it does not deserve the same budget
// as the account being audited. If that means a shallower sample for the rival,
// the comparison still works; if it means a 502, nothing works.
const COMPETITOR_BUDGET_MS = Number(process.env.COMPETITOR_BUDGET_MS || 2500);
const COMPETITOR_MIN_MS = 1800;

exports.handler = async function (event) {
    const requestStart = Date.now();

    if (event.httpMethod !== 'POST') {
        return fail(405, 'method_not_allowed', 'Use POST.');
    }

    let payload;
    try {
        payload = JSON.parse(event.body || '{}');
    } catch {
        return fail(400, 'bad_json', 'Request body must be valid JSON.');
    }

    const platform = String(payload.platform || '').toLowerCase().trim();
    const rawUsername = String(payload.username || '').trim();

    if (!SUPPORTED_PLATFORMS.includes(platform)) {
        return fail(400, 'bad_platform', `Unknown platform "${platform}".`);
    }
    if (!USERNAME_RE.test(rawUsername)) {
        return fail(400, 'bad_username', 'That handle contains characters no social platform allows.');
    }
    const username = rawUsername.replace(/^@/, '');

    // Optional competitor set for section 14. Each one costs an extra upstream
    // call, so the list is capped.
    const competitorHandles = (Array.isArray(payload.competitors) ? payload.competitors : [])
        .map(c => String(c || '').trim())
        .filter(c => USERNAME_RE.test(c))
        .map(c => c.replace(/^@/, '').toLowerCase())
        .filter(c => c !== username.toLowerCase())
        .slice(0, 3);

    // ── Auth: the free-tier limit means nothing if anyone can call this ──
    const token = (event.headers.authorization || event.headers.Authorization || '')
        .replace(/^Bearer\s+/i, '').trim();
    const allowAnonymous = process.env.ALLOW_ANONYMOUS_ANALYSIS === 'true';
    const auth = await getUser(token);
    const user = auth.user || null;
    if (!user && !allowAnonymous) {
        const [status, code, message] = AUTH_FAILURES[auth.reason] || AUTH_FAILURES.no_token;
        return fail(status, code, message);
    }

    const rateKey = user ? user.id : (event.headers['x-nf-client-connection-ip'] || 'anon');
    if (rateLimited(rateKey)) {
        return fail(429, 'rate_limited', 'Too many audits in the last hour. Try again later.');
    }

    // ── Tier & limits ──
    let tier = 'free', demoUsed = false, isAgency = false;
    if (user) {
        // The agency that owns this tool is checked here, against the email
        // Supabase returned for the token — not against the profiles table. The
        // database whitelist in 003_paywall.sql fires on user insert and is
        // backfilled once, so it misses anyone who signed up between the two,
        // and it is silent when it misses: the owner simply gets locked out
        // after one audit, mid-demo, with no indication why. This check cannot
        // miss, needs no migration, and is unspoofable from the browser because
        // the email comes from Supabase rather than from the request.
        isAgency = AGENCY_EMAILS.has(String(user.email || '').trim().toLowerCase());

        try {
            const url = `${process.env.SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=tier,demo_used`;
            const res = await fetch(url, {
                headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_ANON_KEY }
            });
            if (res.ok) {
                const rows = await res.json();
                if (rows.length > 0) {
                    tier = rows[0].tier || 'free';
                    demoUsed = rows[0].demo_used || false;
                }
            }
        } catch (e) {
            console.warn('Could not fetch tier:', e.message);
        }

        if (isAgency) {
            tier = 'premium';
            demoUsed = false;
        }

        // Check daily scan limit. The agency runs the demos this product is
        // sold on, so it is not rate-limited here — the real ceiling on its
        // usage is the upstream provider's plan, not a number in this file.
        const maxScans = TIER_LIMITS[tier] || 1;
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        if (!isAgency) {
            try {
                const url = `${process.env.SUPABASE_URL}/rest/v1/audits?user_id=eq.${user.id}&created_at=gte.${since}&select=*&count=exact&head=true`;
                const res = await fetch(url, {
                    headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_ANON_KEY }
                });
                const count = res.headers.get('content-range') ? parseInt(res.headers.get('content-range').split('/')[1], 10) : 0;
                if (count >= maxScans) {
                    return fail(429, 'limit_reached', `Your ${tier.toUpperCase()} plan allows ${maxScans} audit${maxScans > 1 ? 's' : ''} per 24 hours.`);
                }
            } catch (e) {
                console.warn('Could not check scan limit:', e.message);
            }
        }

        // Free users get one demo audit, then must upgrade
        if (tier === 'free' && demoUsed) {
            return fail(403, 'demo_exhausted', 'Your free demo audit is used. Upgrade to Premium to continue analyzing profiles.');
        }
    }

    // ── Fetch → measure ──
    try {
        const { profile, posts, source, notes } = await fetchProfile(platform, username);

        if (profile.isPrivate) {
            return fail(422, 'account_private',
                `@${username} is a private account, so there is nothing public to measure.`,
                { profile: { username: profile.username, isPrivate: true } });
        }

        const history = user ? await readHistory(token, platform, username) : [];
        const allNotes = (notes || []).slice();

        // Competitors are fetched with the same providers. One failing does not
        // fail the audit — the report says which could not be read.
        //
        // The tier check is not a policy detail, it is the cost of the request:
        // each competitor is a second full account fetch — up to five upstream
        // calls — and the comparison it feeds is premium-locked further down.
        // Fetching three of them for a free user means paying four times over
        // to render a locked card.
        const competitors = [];
        const comparisonAllowed = !user || tier !== 'free';

        if (competitorHandles.length && !comparisonAllowed) {
            allNotes.push(
                `Competitor comparison is a paid feature, so @${competitorHandles.join(', @')} ` +
                `${competitorHandles.length === 1 ? 'was' : 'were'} not looked up.`
            );
        }

        for (const handle of comparisonAllowed ? competitorHandles : []) {
            // Each competitor is a full account fetch, so three of them can
            // outlast the function itself. Two guards: a rival only gets the
            // time actually left, and none is started unless enough remains to
            // finish it. A report with two rivals compared beats a 502 with
            // three — and the note below says which were dropped and why.
            const left = REQUEST_BUDGET_MS - (Date.now() - requestStart);
            if (left < COMPETITOR_MIN_MS) {
                const skipped = competitorHandles.slice(competitorHandles.indexOf(handle));
                allNotes.push(
                    `@${skipped.join(', @')} ${skipped.length === 1 ? 'was' : 'were'} not compared — ` +
                    `the data provider was too slow to fit ${skipped.length === 1 ? 'it' : 'them'} into this request. ` +
                    `Re-run to pick ${skipped.length === 1 ? 'it' : 'them'} up; the accounts already fetched are cached.`
                );
                break;
            }
            try {
                const rival = await fetchProfile(platform, handle, {
                    budgetMs: Math.min(COMPETITOR_BUDGET_MS, left)
                });
                if (rival.profile.isPrivate) {
                    allNotes.push(`@${handle} is private, so it is not in the comparison.`);
                    continue;
                }
                competitors.push({ profile: rival.profile, posts: rival.posts });
            } catch (err) {
                allNotes.push(`@${handle} could not be compared: ${err.message}`);
            }
        }

        const result = analyze({ platform, profile, posts, history, competitors });

        // ── Paywall: lock premium metrics for free users ──
        let premiumLocked = false;
        if (user && tier === 'free') {
            // Lock premium-only metrics
            result.sections.forEach(section => {
                section.items.forEach(item => {
                    if (PREMIUM_METRICS.has(item.key) && item.status === 'ok') {
                        Object.assign(item, locked(
                            item.key,
                            item.label,
                            'This metric requires a Premium upgrade.',
                            UNLOCK_PREMIUM
                        ));
                        premiumLocked = true;
                    }
                });
            });
        }

        if (user) {
            await writeSnapshot(token, platform, username, profile);

            // Mark demo as used for free users on their first audit
            if (tier === 'free' && !demoUsed) {
                try {
                    await fetch(`${process.env.SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}`, {
                        method: 'PATCH',
                        headers: {
                            Authorization: `Bearer ${token}`,
                            apikey: process.env.SUPABASE_ANON_KEY,
                            'Content-Type': 'application/json',
                            Prefer: 'return=minimal'
                        },
                        body: JSON.stringify({ demo_used: true, demo_used_at: new Date().toISOString() })
                    });
                } catch (e) {
                    console.warn('Could not mark demo as used:', e.message);
                }
            }
        }

        return json(200, {
            ok: true,
            platform,
            profile,
            sections: result.sections,
            metrics: result.metrics,
            overallScore: result.overallScore,
            coverage: result.coverage,
            measuredCount: result.measuredCount,
            totalItems: result.totalItems,
            sampleSize: result.sampleSize,
            competitorsCompared: competitors.map(c => c.profile.username),
            dataSource: source,
            notes: allNotes,
            tier,
            premiumLocked,
            fetchedAt: new Date().toISOString()
        });
    } catch (err) {
        if (err instanceof ProviderError) {
            return fail(err.status, err.code, err.message, { unlock: err.unlock });
        }
        console.error('analyze failed:', err);
        return fail(500, 'internal_error', 'The analysis failed unexpectedly. Please try again.');
    }
};

// Exported for the /health check and for tests.
exports.isConfigured = isConfigured;
exports.SUPPORTED_PLATFORMS = SUPPORTED_PLATFORMS;
