// Endpoint behaviour tests. Run: node tests/handler.test.js
const assert = require('assert');
const providers = require('../netlify/functions/lib/providers.js');
const { handler } = require('../netlify/functions/analyze.js');

const DAY = 24 * 60 * 60 * 1000;
let passed = 0;

function test(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log('  PASS  ' + name); })
        .catch(err => { console.log('  FAIL  ' + name + '\n        ' + err.message); process.exitCode = 1; });
}

const call = (body, headers = {}, method = 'POST') =>
    handler({ httpMethod: method, body: JSON.stringify(body), headers });

const parse = res => ({ status: res.statusCode, body: JSON.parse(res.body) });

(async () => {
    console.log('\nRequest validation');

    await test('GET is rejected', async () => {
        const r = parse(await handler({ httpMethod: 'GET', headers: {}, body: '' }));
        assert.strictEqual(r.status, 405);
    });

    await test('malformed JSON is rejected', async () => {
        const r = parse(await handler({ httpMethod: 'POST', headers: {}, body: '{oops' }));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.code, 'bad_json');
    });

    await test('unknown platform is rejected', async () => {
        const r = parse(await call({ platform: 'myspace', username: 'x' }));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.code, 'bad_platform');
    });

    await test('path traversal in the handle is rejected', async () => {
        const r = parse(await call({ platform: 'instagram', username: '../../etc/passwd' }));
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.code, 'bad_username');
    });

    await test('an unauthenticated call is refused', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const r = parse(await call({ platform: 'instagram', username: 'udaancreatives' }));
        assert.strictEqual(r.status, 401);
        assert.strictEqual(r.body.code, 'auth_required');
    });

    // The three ways a signed-in user can still be refused. Each needs its own
    // message: telling someone who is holding a valid session to "sign in"
    // sends them to fix the one thing that is not broken.
    await test('a deployment missing its Supabase keys says so, not "sign in"', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const url = process.env.SUPABASE_URL;
        delete process.env.SUPABASE_URL;
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer a.valid.looking.token' }
            ));
            assert.strictEqual(r.status, 503);
            assert.strictEqual(r.body.code, 'server_unconfigured');
            assert.ok(/SUPABASE_URL/.test(r.body.error), 'does not name the missing variable');
        } finally {
            if (url !== undefined) process.env.SUPABASE_URL = url;
        }
    });

    await test('a token Supabase rejects reports an expired session', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const url = process.env.SUPABASE_URL;
        const key = process.env.SUPABASE_ANON_KEY;
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer stale.token' }
            ));
            assert.strictEqual(r.status, 401);
            assert.strictEqual(r.body.code, 'session_expired');
        } finally {
            global.fetch = realFetch;
            if (url !== undefined) process.env.SUPABASE_URL = url; else delete process.env.SUPABASE_URL;
            if (key !== undefined) process.env.SUPABASE_ANON_KEY = key; else delete process.env.SUPABASE_ANON_KEY;
        }
    });

    process.env.ALLOW_ANONYMOUS_ANALYSIS = 'true';

    await test('an unconfigured provider says so instead of inventing a report', async () => {
        const r = parse(await call({ platform: 'instagram', username: 'udaancreatives' }));
        assert.strictEqual(r.status, 503);
        assert.strictEqual(r.body.code, 'provider_unconfigured');
        assert.ok(r.body.unlock);
    });

    await test('an owner-connect-only platform returns 501 with the reason', async () => {
        const r = parse(await call({ platform: 'linkedin', username: 'udaancreatives' }));
        assert.strictEqual(r.status, 501);
        assert.strictEqual(r.body.code, 'platform_unsupported');
        assert.ok(/admin-only|Marketing Developer Platform/i.test(r.body.error), r.body.error);
    });

    // ── Stub the provider so the full path can be exercised offline ──
    const makePosts = (n, opts = {}) => Array.from({ length: n }, (_, i) => ({
        id: 'p' + i,
        type: i % 2 ? 'reel' : 'carousel',
        likes: opts.likes || 300,
        comments: 40,
        views: null,
        timestamp: new Date(Date.now() - i * 2 * DAY).toISOString(),
        permalink: 'https://instagram.com/p/x' + i,
        caption: 'How to grow a studio in Kathmandu\nThree lessons from this shoot. DM us to book.\n#branding #kathmandu'
    }));

    providers.PROVIDERS.instagram = async (username) => {
        if (username === 'privateco') {
            return { source: 'stub', profile: { username, followers: 100, following: 10, postCount: 3, isPrivate: true, bio: '', name: '', website: null, avatar: null }, posts: [] };
        }
        return {
            source: 'stub',
            profile: {
                username, name: 'Udaan Creatives', bio: 'Branding studio in Kathmandu. DM us to book a call.',
                website: 'https://udaan.com', avatar: 'https://cdn/x.jpg', followers: 12000, following: 800,
                postCount: 240, isPrivate: false, url: 'https://www.instagram.com/' + username + '/'
            },
            posts: makePosts(12, { likes: username === 'rivalstudio' ? 120 : 300 })
        };
    };

    console.log('\nFull audit path (stubbed provider)');

    await test('a successful audit returns all 16 sections', async () => {
        const r = parse(await call({ platform: 'instagram', username: 'udaancreatives' }));
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.ok, true);
        assert.strictEqual(r.body.sections.length, 16);
        assert.ok(r.body.totalItems >= 100, 'only ' + r.body.totalItems + ' items');
        assert.ok(Number.isInteger(r.body.overallScore));
        assert.ok(r.body.fetchedAt);
    });

    await test('a private account is reported, not scored', async () => {
        const r = parse(await call({ platform: 'instagram', username: 'privateco' }));
        assert.strictEqual(r.status, 422);
        assert.strictEqual(r.body.code, 'account_private');
    });

    await test('competitors are fetched and compared', async () => {
        const r = parse(await call({ platform: 'instagram', username: 'udaancreatives', competitors: ['rivalstudio', '@second'] }));
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body.competitorsCompared, ['rivalstudio', 'second']);
        assert.strictEqual(r.body.metrics.competitor_followers.status, 'ok');
    });

    await test('a failing competitor degrades to a note, not an error', async () => {
        const original = providers.PROVIDERS.instagram;
        providers.PROVIDERS.instagram = async (username) => {
            if (username === 'broken') throw new providers.ProviderError('Rival lookup failed.', { status: 404 });
            return original(username);
        };
        const r = parse(await call({ platform: 'instagram', username: 'udaancreatives', competitors: ['broken'] }));
        providers.PROVIDERS.instagram = original;
        assert.strictEqual(r.status, 200);
        assert.ok(r.body.notes.some(n => /broken could not be compared/.test(n)), JSON.stringify(r.body.notes));
        assert.strictEqual(r.body.metrics.competitor_followers.status, 'unavailable');
    });

    await test('more than 3 competitors are capped', async () => {
        const r = parse(await call({
            platform: 'instagram', username: 'udaancreatives',
            competitors: ['a1', 'b2', 'c3', 'd4', 'e5']
        }));
        assert.strictEqual(r.body.competitorsCompared.length, 3);
    });

    await test('the hourly rate limit engages', async () => {
        process.env.ANALYSIS_RATE_LIMIT = '2';
        let last;
        for (let i = 0; i < 5; i++) {
            last = parse(await call({ platform: 'instagram', username: 'udaancreatives' },
                { 'x-nf-client-connection-ip': '203.0.113.9' }));
        }
        assert.strictEqual(last.status, 429);
        assert.strictEqual(last.body.code, 'rate_limited');
        delete process.env.ANALYSIS_RATE_LIMIT;
    });

    console.log('\nAgency whitelist');

    // Stands in for Supabase: identifies the token holder, then answers the
    // profiles lookup with the worst case — free tier, demo already spent.
    // Everything else falls through to the real handler.
    function stubSupabase(email) {
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/auth/v1/user')) {
                return { ok: true, status: 200, json: async () => ({ id: 'user-1', email }) };
            }
            if (u.includes('/rest/v1/profiles')) {
                return { ok: true, status: 200, json: async () => ([{ tier: 'free', demo_used: true }]) };
            }
            return {
                ok: true, status: 200,
                headers: { get: () => '0-0/99' },      // 99 audits in the last day
                json: async () => ([])
            };
        };
        return () => { global.fetch = realFetch; };
    }

    await test('a spent free account is refused', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubSupabase('someone.else@example.com');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            // demo_exhausted, not limit_reached: the demo gate runs first now.
            // The ordering test further down says why that matters.
            assert.strictEqual(r.status, 403);
            assert.strictEqual(r.body.code, 'demo_exhausted');
        } finally { restore(); }
    });

    await test('the agency email is never metered, whatever the database says', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubSupabase('creative.udaann@gmail.com');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            // Same free/spent profile row as the case above, which was refused.
            // This one has to get past both gates on the strength of its email.
            assert.notStrictEqual(r.body.code, 'limit_reached', 'agency was rate-limited');
            assert.notStrictEqual(r.body.code, 'demo_exhausted', 'agency lost its demo');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.body.tier, 'premium', 'agency was not promoted to premium');
        } finally { restore(); }
    });

    await test('the whitelist ignores case and stray whitespace', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubSupabase('  Creative.Udaann@Gmail.com  ');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            assert.strictEqual(r.body.tier, 'premium', 'a padded, mixed-case agency email was not recognised');
        } finally { restore(); }
    });

    console.log('\nThe paywall fails closed');

    // The bug these cover: the migrations had never been run on the live
    // database, so every entitlement lookup 404'd. Each one was caught, logged
    // as a warning, and the request carried on with the new-user defaults —
    // free tier, demo unused, nothing audited today. The paywall therefore
    // approved everybody, and the only visible symptom was a 404 in the
    // browser console. An audit costs a paid upstream call, so a plan that
    // cannot be read has to stop the request, not wave it through.

    // Supabase that authenticates the caller and then fails the given REST
    // path the way a missing table does.
    function stubBrokenRest(brokenPath, email = 'paying@example.com', status = 404) {
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/auth/v1/user')) {
                return { ok: true, status: 200, json: async () => ({ id: 'broken-rest-user-' + email, email }) };
            }
            if (u.includes(brokenPath)) {
                return {
                    ok: false, status,
                    headers: { get: () => null },
                    json: async () => ({ code: 'PGRST205', message: "Could not find the table in the schema cache" })
                };
            }
            return { ok: true, status: 200, headers: { get: () => '0-0/0' }, json: async () => ([]) };
        };
        return () => { global.fetch = realFetch; };
    }

    await test('a missing profiles table refuses the audit instead of granting one', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubBrokenRest('/rest/v1/profiles');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            assert.strictEqual(r.status, 503, 'an unreadable plan produced an audit');
            assert.strictEqual(r.body.code, 'usage_unavailable');
        } finally { restore(); }
    });

    await test('an uncountable scan history refuses the audit instead of granting one', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubBrokenRest('/rest/v1/audit_runs?');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            assert.strictEqual(r.status, 503, 'an uncountable history produced an audit');
            assert.strictEqual(r.body.code, 'usage_unavailable');
        } finally { restore(); }
    });

    await test('a count with no Content-Range is a failure, not zero audits used', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/auth/v1/user')) {
                return { ok: true, status: 200, json: async () => ({ id: 'no-range-user', email: 'paying@example.com' }) };
            }
            if (u.includes('/rest/v1/profiles')) {
                return { ok: true, status: 200, json: async () => ([{ tier: 'free', demo_used: false }]) };
            }
            // 200, but without the header that carries the count.
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ([]) };
        };
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            assert.strictEqual(r.status, 503, 'a missing count was read as zero audits used');
            assert.strictEqual(r.body.code, 'usage_unavailable');
        } finally { global.fetch = realFetch; }
    });

    await test('a report is withheld when the usage meter will not accept the run', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async (url, opts) => {
            const u = String(url);
            if (u.includes('/auth/v1/user')) {
                return { ok: true, status: 200, json: async () => ({ id: 'unmetered-user', email: 'paying@example.com' }) };
            }
            if (u.includes('/rest/v1/profiles')) {
                return { ok: true, status: 200, json: async () => ([{ tier: 'premium', demo_used: false }]) };
            }
            // Counting works; writing the run does not.
            if (u.includes('/rest/v1/audit_runs') && opts && opts.method === 'POST') {
                return { ok: false, status: 403, headers: { get: () => null }, json: async () => ({}) };
            }
            return { ok: true, status: 200, headers: { get: () => '0-0/0' }, json: async () => ([]) };
        };
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            // The analysis succeeded; the meter did not. Handing the report
            // over anyway is how one paid audit becomes an unlimited number.
            assert.strictEqual(r.status, 503, 'an unrecordable audit was delivered anyway');
            assert.strictEqual(r.body.code, 'usage_unavailable');
        } finally { global.fetch = realFetch; }
    });

    await test('the agency is not blocked by a database it never needed', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubBrokenRest('/rest/v1/', 'creative.udaann@gmail.com');
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            // Failing closed must not lock out the one account whose
            // entitlement is decided by its email rather than by a table.
            assert.notStrictEqual(r.body.code, 'usage_unavailable', 'the agency was refused over a database it does not consult');
        } finally { restore(); }
    });

    console.log('\nThe queries are ones the database will accept');

    // Every other stub in this file answers any URL at all with a count, so a
    // query string PostgREST would reject passed the whole suite while failing
    // every real request. `&count=exact&head=true` was exactly that: those are
    // supabase-js *client* options, and in a query string PostgREST reads
    // count=exact as a filter on a column named "count" --
    //
    //     400 {"code":"PGRST100","message":"failed to parse filter (exact)"}
    //
    // -- so the count came back null on every call, for every user, forever.
    // This stub parses the URL the way PostgREST does instead of ignoring it.
    const PGRST_RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

    function stubPostgrest(profileRow) {
        const realFetch = global.fetch;
        process.env.SUPABASE_URL = 'https://stub.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
        global.fetch = async (url, opts = {}) => {
            const u = new URL(String(url));
            if (u.pathname.startsWith('/auth/v1/user')) {
                return { ok: true, status: 200, json: async () => ({ id: 'pgrst-user', email: 'paying@example.com' }) };
            }
            // Any parameter that is not reserved has to read `column=operator.value`.
            for (const [key, value] of u.searchParams) {
                if (PGRST_RESERVED.has(key)) continue;
                if (!/^[a-z]+\./.test(value)) {
                    return {
                        ok: false, status: 400, headers: { get: () => null },
                        json: async () => ({ code: 'PGRST100', message: `failed to parse filter (${value})` })
                    };
                }
            }
            if (u.pathname === '/rest/v1/profiles') {
                return { ok: true, status: 200, headers: { get: () => null }, json: async () => ([profileRow]) };
            }
            if (u.pathname === '/rest/v1/audit_runs' && String(opts.method || 'GET').toUpperCase() !== 'POST') {
                // PostgREST returns a count only when one was asked for, and the
                // only way to ask for one is the Prefer header.
                const prefer = String((opts.headers && (opts.headers.Prefer || opts.headers.prefer)) || '');
                const counted = /count=exact/.test(prefer);
                return {
                    ok: true, status: 200,
                    headers: { get: h => (String(h).toLowerCase() === 'content-range' && counted ? '*/0' : null) },
                    json: async () => ([])
                };
            }
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ([]) };
        };
        return () => { global.fetch = realFetch; };
    }

    await test('the daily count is asked for in a way PostgREST will answer', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubPostgrest({ tier: 'premium', demo_used: false });
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            assert.strictEqual(r.status, 200,
                'the count query was refused by a stub that parses URLs the way PostgREST does: ' + JSON.stringify(r.body));
        } finally { restore(); }
    });

    await test('a spent free demo says upgrade, not "come back tomorrow"', async () => {
        delete process.env.ALLOW_ANONYMOUS_ANALYSIS;
        const restore = stubPostgrest({ tier: 'free', demo_used: true });
        try {
            const r = parse(await call(
                { platform: 'instagram', username: 'udaancreatives' },
                { authorization: 'Bearer token' }
            ));
            // TIER_LIMITS.free is 1, so the daily limit would catch this user
            // too -- and send them away for 24 hours to wait for an audit that
            // is never coming back. Upgrading is the only thing that helps.
            assert.strictEqual(r.status, 403);
            assert.strictEqual(r.body.code, 'demo_exhausted',
                'a spent one-time demo was reported as a daily rate limit');
        } finally { restore(); }
    });

    process.env.ALLOW_ANONYMOUS_ANALYSIS = 'true';

    console.log('\n' + passed + ' assertions passed' + (process.exitCode ? ', SOME FAILED' : ', 0 failed'));
})();
