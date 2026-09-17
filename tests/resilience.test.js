// Cache and circuit-breaker tests. Run: node tests/resilience.test.js
//
// Timings are set to milliseconds below so the suite stays instant. Both values
// are read from the environment at module load, which is why they are set
// before the require.
process.env.PROVIDER_CACHE_TTL_MS = '120';
process.env.PROVIDER_COOLDOWN_MS = '120';
process.env.PROVIDER_FAILURE_THRESHOLD = '3';

const assert = require('assert');
const R = require('../netlify/functions/lib/resilience.js');
const { fetchProfile, ProviderError, PROVIDERS } = require('../netlify/functions/lib/providers.js');

let passed = 0;
const pending = [];

function test(name, fn) {
    pending.push(async () => {
        try {
            await fn();
            passed++;
            console.log('  PASS  ' + name);
        } catch (err) {
            console.log('  FAIL  ' + name + '\n        ' + err.message);
            process.exitCode = 1;
        }
    });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Headers queue alongside the tests so the output reads in the order it ran.
function group(name) {
    pending.push(async () => console.log('\n' + name));
}

// ── Cache ───────────────────────────────────────────────────
group('Provider cache');

test('a value survives inside the TTL', () => {
    R.reset();
    R.cacheSet('instagram:brand', { profile: { followers: 10 } });
    assert.deepStrictEqual(R.cacheGet('instagram:brand'), { profile: { followers: 10 } });
});

test('a value expires after the TTL', async () => {
    R.reset();
    R.cacheSet('instagram:brand', { profile: {} });
    await sleep(160);
    assert.strictEqual(R.cacheGet('instagram:brand'), null, 'stale entry was served');
});

test('a miss is a miss, not an empty object', () => {
    R.reset();
    assert.strictEqual(R.cacheGet('tiktok:nobody'), null);
});

// ── Breaker: what trips it ──────────────────────────────────
group('Circuit breaker');

test('a missing account never trips the breaker', () => {
    R.reset();
    for (let i = 0; i < 10; i++) R.recordFailure('instagram', 'account_not_found', 'no such account');
    assert.strictEqual(R.breakerBlock('instagram'), null, 'a typo took the platform down');
});

test('a private account never trips the breaker', () => {
    R.reset();
    for (let i = 0; i < 10; i++) R.recordFailure('instagram', 'account_private', 'private');
    assert.strictEqual(R.breakerBlock('instagram'), null);
});

test('repeated upstream faults open the circuit', () => {
    R.reset();
    assert.strictEqual(R.recordFailure('tiktok', 'upstream_timeout', 'timed out'), false, 'opened too early');
    assert.strictEqual(R.recordFailure('tiktok', 'upstream_timeout', 'timed out'), false, 'opened too early');
    assert.strictEqual(R.recordFailure('tiktok', 'upstream_timeout', 'timed out'), true, 'never opened');

    const blocked = R.breakerBlock('tiktok');
    assert.ok(blocked, 'circuit reported closed after opening');
    assert.ok(blocked.retryInSec >= 0, 'no retry hint');
    assert.strictEqual(blocked.lastError, 'timed out');
});

test('an exhausted quota opens the circuit', () => {
    R.reset();
    R.recordFailure('instagram', 'provider_quota', 'quota used up');
    R.recordFailure('instagram', 'provider_quota', 'quota used up');
    R.recordFailure('instagram', 'provider_quota', 'quota used up');
    assert.ok(R.breakerBlock('instagram'), 'kept spending against a dead quota');
});

test('one platform failing does not block another', () => {
    R.reset();
    for (let i = 0; i < 5; i++) R.recordFailure('tiktok', 'provider_error', 'boom');
    assert.ok(R.breakerBlock('tiktok'));
    assert.strictEqual(R.breakerBlock('youtube'), null, 'youtube was blocked by tiktok');
});

test('a success between faults resets the count', () => {
    R.reset();
    R.recordFailure('facebook', 'upstream_timeout', 'x');
    R.recordFailure('facebook', 'upstream_timeout', 'x');
    R.recordSuccess('facebook');
    R.recordFailure('facebook', 'upstream_timeout', 'x');
    assert.strictEqual(R.breakerBlock('facebook'), null, 'opened on a non-consecutive run');
});

test('the circuit half-opens once the cooldown is served', async () => {
    R.reset();
    for (let i = 0; i < 3; i++) R.recordFailure('tiktok', 'upstream_unreachable', 'down');
    assert.ok(R.breakerBlock('tiktok'), 'did not open');
    await sleep(160);
    assert.strictEqual(R.breakerBlock('tiktok'), null, 'stayed open past the cooldown');
});

// ── fetchProfile wiring ─────────────────────────────────────
group('fetchProfile integration');

test('a second lookup inside the TTL costs no upstream call', async () => {
    R.reset();
    let calls = 0;
    const original = PROVIDERS.instagram;
    PROVIDERS.instagram = async username => {
        calls++;
        return { source: 'stub', profile: { username, followers: 100 }, posts: [] };
    };
    try {
        const first = await fetchProfile('instagram', 'Brand');
        const second = await fetchProfile('instagram', 'brand'); // case must not matter
        assert.strictEqual(calls, 1, 'called upstream ' + calls + ' times');
        assert.strictEqual(first.cached, undefined, 'first call reported as cached');
        assert.strictEqual(second.cached, true, 'second call not flagged as cached');
        assert.strictEqual(second.profile.followers, 100);
    } finally {
        PROVIDERS.instagram = original;
    }
});

test('a failure is never cached', async () => {
    R.reset();
    let calls = 0;
    const original = PROVIDERS.tiktok;
    PROVIDERS.tiktok = async () => {
        calls++;
        throw new ProviderError('No TikTok account called @ghost.', { status: 404, code: 'account_not_found' });
    };
    try {
        await assert.rejects(() => fetchProfile('tiktok', 'ghost'));
        await assert.rejects(() => fetchProfile('tiktok', 'ghost'));
        assert.strictEqual(calls, 2, 'a transient 404 was cached and replayed');
    } finally {
        PROVIDERS.tiktok = original;
    }
});

test('an open circuit fails fast without calling upstream', async () => {
    R.reset();
    let calls = 0;
    const original = PROVIDERS.facebook;
    PROVIDERS.facebook = async () => {
        calls++;
        throw new ProviderError('upstream died', { status: 502, code: 'provider_error' });
    };
    try {
        for (let i = 0; i < 3; i++) {
            await assert.rejects(() => fetchProfile('facebook', 'page' + i));
        }
        assert.strictEqual(calls, 3, 'unexpected call count before opening');

        await assert.rejects(
            () => fetchProfile('facebook', 'another'),
            err => err.code === 'provider_down' && err.status === 503
        );
        assert.strictEqual(calls, 3, 'called upstream while the circuit was open');
    } finally {
        PROVIDERS.facebook = original;
    }
});

test('an unsupported platform still reports why, not a breaker error', async () => {
    R.reset();
    await assert.rejects(
        () => fetchProfile('linkedin', 'someone'),
        err => err.code === 'platform_unsupported'
    );
});

(async () => {
    for (const run of pending) await run();
    console.log(`\n${passed} assertions passed, ${process.exitCode ? 'SOME FAILED' : '0 failed'}`);
})();
