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
            assert.strictEqual(r.status, 429);
            assert.strictEqual(r.body.code, 'limit_reached');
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

    process.env.ALLOW_ANONYMOUS_ANALYSIS = 'true';

    console.log('\n' + passed + ' assertions passed' + (process.exitCode ? ', SOME FAILED' : ', 0 failed'));
})();
