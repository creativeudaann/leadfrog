// ============================================
// LeadFrog — Provider cache and circuit breaker
// Powered by Udaan Creatives & Advisory
//
// Every upstream call costs money. Two things waste it: fetching the same
// account twice in a few minutes, and hammering a provider that is already
// broken. This file handles both.
//
// A note on where this state lives: in module memory, which on Netlify means
// per warm container instance, and a cold start begins with an empty cache and
// a closed breaker. That is the same trade the rate limiter in analyze.js
// already makes, and for the same reason — a durable store would mean a
// service-role key and a round trip on the hot path, and this project has no
// dependencies and intends to keep it that way. So read the numbers below as
// "narrows the waste", not "eliminates it". If traffic ever justifies a shared
// cache, `cacheGet`/`cacheSet` are the only two functions that need to change.
// ============================================

const CACHE_TTL_MS = Number(process.env.PROVIDER_CACHE_TTL_MS || 15 * 60 * 1000);
const CACHE_MAX_ENTRIES = 200;

const cache = new Map();

function cacheGet(key) {
    const hit = cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
        cache.delete(key);
        return null;
    }
    // Re-insert so the eviction below drops genuinely cold entries rather than
    // whichever happened to be written first.
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
}

function cacheSet(key, value) {
    cache.set(key, { at: Date.now(), value });
    while (cache.size > CACHE_MAX_ENTRIES) {
        cache.delete(cache.keys().next().value); // oldest touched
    }
}

function cacheStats() {
    return { entries: cache.size, ttlMs: CACHE_TTL_MS };
}

// ── Circuit breaker ─────────────────────────────────────────
// After this many consecutive upstream faults, stop calling the provider for a
// cooldown. A scraper that has started returning 500s, or a RapidAPI plan that
// has run out of quota, will not fix itself inside one audit — every further
// call is a paid request for a known failure, and it makes the user wait for it.
const FAILURE_THRESHOLD = Number(process.env.PROVIDER_FAILURE_THRESHOLD || 4);
const COOLDOWN_MS = Number(process.env.PROVIDER_COOLDOWN_MS || 2 * 60 * 1000);

// Faults that say something is wrong with the provider or our access to it.
// A 404 is deliberately absent: "no account by that name" is the provider
// working correctly, and tripping on it would let one user's typo take the
// platform down for everyone on that container.
const UPSTREAM_FAULTS = new Set([
    'upstream_timeout',
    'upstream_unreachable',
    'provider_error',
    'provider_auth',
    'provider_quota'
]);

const breakers = new Map();

function state(name) {
    if (!breakers.has(name)) breakers.set(name, { failures: 0, openedAt: 0, lastError: null });
    return breakers.get(name);
}

// Returns null when the call may proceed, or a { message, unlock, retryInSec }
// describing why it may not. The caller turns that into its own error type so
// this file stays free of provider imports.
function breakerBlock(name) {
    const s = state(name);
    if (!s.openedAt) return null;

    const elapsed = Date.now() - s.openedAt;
    if (elapsed >= COOLDOWN_MS) {
        // Cooldown served. Half-open: let the next call through and judge the
        // provider on its result rather than on how long we have waited.
        s.openedAt = 0;
        s.failures = 0;
        return null;
    }

    return {
        retryInSec: Math.ceil((COOLDOWN_MS - elapsed) / 1000),
        lastError: s.lastError
    };
}

function recordSuccess(name) {
    const s = state(name);
    s.failures = 0;
    s.openedAt = 0;
    s.lastError = null;
}

// Returns true when this failure opened the circuit, so the caller can log it.
function recordFailure(name, code, message) {
    if (!UPSTREAM_FAULTS.has(code)) return false;

    const s = state(name);
    s.failures += 1;
    s.lastError = message || code;

    if (s.failures >= FAILURE_THRESHOLD && !s.openedAt) {
        s.openedAt = Date.now();
        return true;
    }
    return false;
}

function breakerStats() {
    const out = {};
    for (const [name, s] of breakers) {
        out[name] = {
            failures: s.failures,
            open: Boolean(s.openedAt),
            lastError: s.lastError
        };
    }
    return out;
}

// Test seam: the suites need a clean slate between cases.
function reset() {
    cache.clear();
    breakers.clear();
}

module.exports = {
    cacheGet, cacheSet, cacheStats,
    breakerBlock, recordSuccess, recordFailure, breakerStats,
    UPSTREAM_FAULTS, FAILURE_THRESHOLD, COOLDOWN_MS, CACHE_TTL_MS,
    reset
};
