// ============================================
// LeadFrog — Data Providers
// Powered by Udaan Creatives & Advisory
//
// One job: turn a (platform, username) pair into a normalized shape:
//
//   { profile: { username, name, bio, website, avatar, followers, following,
//                postCount, isPrivate, verified, url },
//     posts:   [ { id, type, likes, comments, views, timestamp, caption, permalink } ],
//     source:  'instagram_graph' | 'rapidapi' | 'youtube_data_api' }
//
// If a platform has no configured, lawful way to read public data, it says so.
// It never returns invented numbers.
// ============================================

const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS || 7000);

// A synchronous Netlify function is killed at 10 seconds, and an audit that
// takes 11 is worth exactly as much as one that fails outright. A per-call
// timeout does not bound that: one account is a profile lookup plus up to four
// feed pages, so the ceiling is five times the per-call limit. A measured run
// against a live Instagram account took 15.8s and would have 502'd in
// production.
//
// So the whole account fetch runs against a single deadline. Each call gets
// whatever is left of it, and paging stops when there is not enough left to be
// worth another round trip — the audit then proceeds on the posts it actually
// got. A smaller sample is still a real measurement, and the report states its
// size on every page; a timeout is nothing at all.
const ACCOUNT_BUDGET_MS = Number(process.env.PROVIDER_ACCOUNT_BUDGET_MS || 8000);

// Not enough time left for a request plus parsing — stop rather than start a
// page that will be aborted halfway.
const PAGE_FLOOR_MS = 1800;

// Lambda-style runtimes hand one request at a time to a container, so a single
// module-level deadline is not shared between concurrent audits. Competitors
// are fetched in sequence, each through fetchProfile, so each gets its own.
let deadlineAt = 0;

function remainingMs() {
    return deadlineAt ? Math.max(0, deadlineAt - Date.now()) : FETCH_TIMEOUT_MS;
}

class ProviderError extends Error {
    constructor(message, { status = 502, code = 'provider_error', unlock = null } = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.unlock = unlock;
    }
}

async function getJson(url, options = {}) {
    const controller = new AbortController();
    // Whichever is tighter: the per-call ceiling, or what is left of the budget
    // for this account. The floor keeps a nearly-spent budget from aborting a
    // call so fast that a healthy provider looks broken.
    const allowed = Math.max(1200, Math.min(FETCH_TIMEOUT_MS, remainingMs()));
    const timer = setTimeout(() => controller.abort(), allowed);
    try {
        const res = await fetch(url, Object.assign({ signal: controller.signal }, options));
        const text = await res.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
        return { res, body, text };
    } catch (err) {
        if (err.name === 'AbortError') {
            throw new ProviderError('The upstream API did not respond in time.', { status: 504, code: 'upstream_timeout' });
        }
        throw new ProviderError(`Could not reach the upstream API: ${err.message}`, { status: 502, code: 'upstream_unreachable' });
    } finally {
        clearTimeout(timer);
    }
}

function firstUrlIn(text) {
    const m = String(text || '').match(/https?:\/\/[^\s)]+/);
    return m ? m[0] : null;
}

// ── Instagram ───────────────────────────────────────────────
// Preferred: Instagram Graph API `business_discovery`. It is the only
// first-party, ToS-compliant way to read a *third party's* public Business or
// Creator account. Requires (one-time setup):
//   1. A Facebook Page + an Instagram Business/Creator account you own
//   2. A Meta app with Instagram Graph API added
//   3. A long-lived page token with instagram_basic + pages_read_engagement
//   4. App Review for Instagram Public Content Access before public launch
// Env: IG_USER_ID (your own IG business account id), IG_ACCESS_TOKEN
//
// Fallback: a RapidAPI scraper (RAPIDAPI_KEY + RAPIDAPI_IG_HOST). Works
// without Meta approval, but it is third-party scraping — check the terms
// before you rely on it commercially.
async function instagram(username) {
    if (process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN) {
        return instagramGraph(username);
    }
    if (process.env.RAPIDAPI_KEY) {
        return instagramRapidApi(username);
    }
    throw new ProviderError('Instagram analysis is not configured on this deployment.', {
        status: 503,
        code: 'provider_unconfigured',
        unlock: 'Set IG_USER_ID + IG_ACCESS_TOKEN (Instagram Graph API), or RAPIDAPI_KEY.'
    });
}

async function instagramGraph(username) {
    const version = process.env.META_API_VERSION || 'v21.0';
    const limit = Number(process.env.POST_SAMPLE_SIZE || 30);
    const fields =
        `business_discovery.username(${encodeURIComponent(username)})` +
        `{username,name,biography,website,followers_count,follows_count,media_count,profile_picture_url,` +
        `media.limit(${limit}){id,media_type,media_product_type,like_count,comments_count,timestamp,caption,permalink}}`;
    const url = `https://graph.facebook.com/${version}/${process.env.IG_USER_ID}` +
        `?fields=${fields}&access_token=${encodeURIComponent(process.env.IG_ACCESS_TOKEN)}`;

    const { res, body } = await getJson(url);
    if (!res.ok || !body) {
        const err = body && body.error ? body.error : {};
        // 110 / 803: the handle does not resolve to a public business account.
        if (err.code === 110 || err.code === 803 || res.status === 400) {
            throw new ProviderError(
                `Instagram has no public Business or Creator account called @${username}. Personal accounts cannot be audited from outside.`,
                { status: 404, code: 'account_not_found' }
            );
        }
        if (res.status === 401 || res.status === 403 || err.code === 190) {
            throw new ProviderError('The Instagram access token is expired or missing permissions.', {
                status: 503, code: 'provider_auth', unlock: 'Refresh IG_ACCESS_TOKEN (long-lived page token).'
            });
        }
        throw new ProviderError(err.message || `Instagram Graph API returned ${res.status}.`, { status: 502 });
    }

    const d = body.business_discovery;
    if (!d) {
        throw new ProviderError(`No public data returned for @${username}.`, { status: 404, code: 'account_not_found' });
    }

    const media = (d.media && d.media.data) || [];
    return {
        source: 'instagram_graph',
        profile: {
            username: d.username || username,
            name: d.name || null,
            bio: d.biography || null,
            website: d.website || null,
            avatar: d.profile_picture_url || null,
            followers: Number(d.followers_count) || 0,
            following: Number.isFinite(Number(d.follows_count)) ? Number(d.follows_count) : null,
            postCount: Number(d.media_count) || media.length,
            isPrivate: false, // business_discovery only ever resolves public accounts
            verified: null,
            url: `https://www.instagram.com/${d.username || username}/`
        },
        posts: media.map(m => ({
            id: m.id,
            type: mapInstagramType(m),
            likes: Number(m.like_count) || 0,
            comments: Number(m.comments_count) || 0,
            views: null,
            timestamp: m.timestamp,
            caption: m.caption || '',
            permalink: m.permalink || null
        }))
    };
}

function mapInstagramType(m) {
    if (m.media_product_type === 'REELS') return 'reel';
    if (m.media_type === 'CAROUSEL_ALBUM') return 'carousel';
    if (m.media_type === 'VIDEO') return 'video';
    if (m.media_type === 'IMAGE') return 'image';
    return 'unknown';
}

// Shared helpers for the RapidAPI hosts below.
function rapidHeaders(host) {
    return { 'x-rapidapi-key': process.env.RAPIDAPI_KEY, 'x-rapidapi-host': host };
}

function rapidGuard(res, label, body) {
    // A 403 from these hosts means either of two very different things, and the
    // operator needs to know which: a key that is not subscribed, or a plan
    // whose allowance is spent. The free Instagram plan answers an exhausted
    // quota with 403 and "reached requests limit" rather than 429, and being
    // told to "check RAPIDAPI_KEY" when the key is fine sends you looking in
    // the wrong place.
    const said = String((body && (body.error || body.message)) || '').toLowerCase();
    const quotaSpent = res.status === 429 || /limit|quota|exceed/.test(said);

    if (quotaSpent) {
        throw new ProviderError(`The ${label} scraper allowance on this RapidAPI plan is used up.`, {
            status: 503,
            code: 'provider_quota',
            unlock: 'Wait for the plan window to reset, or upgrade the RapidAPI subscription for this endpoint.'
        });
    }

    if (res.status === 401 || res.status === 403) {
        throw new ProviderError(`The ${label} scraper rejected the RapidAPI key or subscription.`, {
            status: 503, code: 'provider_auth', unlock: 'Subscribe to this endpoint on RapidAPI and check RAPIDAPI_KEY.'
        });
    }
}

const sampleSize = () => Number(process.env.POST_SAMPLE_SIZE || 30);

// RapidAPI Instagram scraper: /profile gives the account, /feed gives the media.
// The feed pages 12 at a time and is walked with next_max_id.
async function instagramRapidApi(username) {
    const host = process.env.RAPIDAPI_IG_HOST || 'instagram-api-fast-reliable-data-scraper.p.rapidapi.com';
    const headers = rapidHeaders(host);

    const info = await getJson(`https://${host}/profile?username=${encodeURIComponent(username)}`, { headers });
    rapidGuard(info.res, 'Instagram', info.body);
    if (info.res.status === 404 || (info.body && info.body.error && !info.body.pk)) {
        throw new ProviderError(`No Instagram account called @${username}.`, { status: 404, code: 'account_not_found' });
    }
    if (!info.res.ok || !info.body || !info.body.pk) {
        throw new ProviderError(`Instagram lookup failed (upstream ${info.res.status}).`, { status: 502 });
    }

    const d = info.body;
    const isPrivate = Boolean(d.is_private);
    const posts = isPrivate ? [] : await instagramFeed(host, headers, d.pk);

    return {
        source: 'rapidapi_instagram',
        profile: {
            username: d.username || username,
            name: d.full_name || null,
            bio: d.biography || null,
            website: d.external_url || (d.bio_links && d.bio_links[0] && d.bio_links[0].url) || null,
            avatar: d.hd_profile_pic_url_info && d.hd_profile_pic_url_info.url ? d.hd_profile_pic_url_info.url : d.profile_pic_url || null,
            followers: Number(d.follower_count) || 0,
            following: Number.isFinite(Number(d.following_count)) ? Number(d.following_count) : null,
            postCount: Number(d.media_count) || 0,
            isPrivate,
            verified: Boolean(d.is_verified),
            url: `https://www.instagram.com/${d.username || username}/`
        },
        posts,
        // This endpoint returns no play counts, so views stay unmeasured rather than guessed.
        notes: isPrivate ? [] : ['Instagram does not expose play counts on this endpoint, so view-based metrics stay locked.']
    };
}

async function instagramFeed(host, headers, userId) {
    const want = sampleSize();
    const out = [];
    let cursor = null;

    // 12 items per page; stop at the sample size, when the feed ends, after
    // 4 pages so one audit can never fan out into an unbounded crawl, or when
    // the time budget runs out — whichever comes first.
    for (let page = 0; page < 4 && out.length < want && remainingMs() > PAGE_FLOOR_MS; page++) {
        const url = `https://${host}/feed?user_id=${encodeURIComponent(userId)}` +
            (cursor ? `&next_max_id=${encodeURIComponent(cursor)}` : '');
        const { res, body } = await getJson(url, { headers });
        rapidGuard(res, 'Instagram', body);
        const items = (body && body.items) || [];
        if (!res.ok || !items.length) break;

        items.forEach(m => out.push({
            id: m.code || m.id || null,
            type: instagramTypeOf(m),
            likes: Number(m.like_count) || 0,
            comments: Number(m.comment_count) || 0,
            views: null,
            // Present on pinned posts only: a pinned post is served at the top
            // of the feed whatever its date, so the engine keeps it out of the
            // posting timeline.
            pinned: Array.isArray(m.timeline_pinned_user_ids) && m.timeline_pinned_user_ids.length > 0,
            timestamp: m.taken_at ? new Date(Number(m.taken_at) * 1000).toISOString() : null,
            caption: (m.caption && m.caption.text) || '',
            permalink: m.code ? `https://www.instagram.com/p/${m.code}/` : null
        }));

        if (!body.more_available || !body.next_max_id) break;
        cursor = body.next_max_id;
    }
    return out.slice(0, want);
}

function instagramTypeOf(m) {
    if (m.product_type === 'clips') return 'reel';
    if (m.media_type === 8 || m.carousel_media_count) return 'carousel';
    if (m.media_type === 2) return 'video';
    if (m.media_type === 1) return 'image';
    return 'unknown';
}

// ── TikTok ──────────────────────────────────────────────────
// RapidAPI scraper. TikTok is the one platform here that publishes play, share
// and save counts on public videos, so those three are genuinely measurable.
async function tiktok(username) {
    if (!process.env.RAPIDAPI_KEY) {
        throw new ProviderError('TikTok analysis is not configured on this deployment.', {
            status: 503, code: 'provider_unconfigured', unlock: 'Set RAPIDAPI_KEY and subscribe to the TikTok scraper.'
        });
    }
    const host = process.env.RAPIDAPI_TT_HOST || 'tiktok-api23.p.rapidapi.com';
    const headers = rapidHeaders(host);
    const clean = String(username).replace(/^@/, '');

    const infoUrl = `https://${host}/api/user/info?uniqueId=${encodeURIComponent(clean)}`;
    let info = await getJson(infoUrl, { headers });
    rapidGuard(info.res, 'TikTok', info.body);

    // This scraper intermittently answers 200 with an empty payload for an
    // account that exists. One retry separates a blip from a handle that
    // genuinely is not there — reporting "no such account" for a flaky upstream
    // is the same lie as inventing the numbers would be.
    if (!info.res.ok || !info.body || !info.body.userInfo || !info.body.userInfo.user) {
        await new Promise(r => setTimeout(r, 700));
        info = await getJson(infoUrl, { headers });
        rapidGuard(info.res, 'TikTok', info.body);
    }

    const userInfo = info.body && info.body.userInfo;
    if (!info.res.ok || !userInfo || !userInfo.user) {
        throw new ProviderError(`No TikTok account called @${clean}.`, { status: 404, code: 'account_not_found' });
    }

    const u = userInfo.user;
    const stats = userInfo.stats || {};
    const isPrivate = Boolean(u.privateAccount);
    const posts = isPrivate ? [] : await tiktokPosts(host, headers, u.secUid, u.uniqueId || clean);

    return {
        source: 'rapidapi_tiktok',
        profile: {
            username: u.uniqueId || clean,
            name: u.nickname || null,
            bio: u.signature || null,
            website: (u.bioLink && u.bioLink.link) || null,
            avatar: u.avatarLarger || u.avatarMedium || null,
            followers: Number(stats.followerCount) || 0,
            following: Number.isFinite(Number(stats.followingCount)) ? Number(stats.followingCount) : null,
            postCount: Number(stats.videoCount) || posts.length,
            isPrivate,
            verified: Boolean(u.verified),
            url: `https://www.tiktok.com/@${u.uniqueId || clean}`
        },
        posts
    };
}

async function tiktokPosts(host, headers, secUid, handle) {
    if (!secUid) return [];
    const want = sampleSize();
    const out = [];
    let cursor = '0';

    for (let page = 0; page < 3 && out.length < want && remainingMs() > PAGE_FLOOR_MS; page++) {
        const url = `https://${host}/api/user/posts?secUid=${encodeURIComponent(secUid)}&count=35&cursor=${encodeURIComponent(cursor)}`;
        const { res, body } = await getJson(url, { headers });
        rapidGuard(res, 'TikTok', body);
        const data = body && body.data;
        const list = (data && data.itemList) || [];
        if (!res.ok || !list.length) break;

        list.forEach(v => {
            const s = v.stats || {};
            out.push({
                id: v.id,
                type: (v.video && Number(v.video.duration) > 60) ? 'video' : 'short',
                likes: Number(s.diggCount) || 0,
                comments: Number(s.commentCount) || 0,
                views: Number(s.playCount) || null,
                shares: Number(s.shareCount) || 0,
                saves: Number(s.collectCount) || 0,
                timestamp: v.createTime ? new Date(Number(v.createTime) * 1000).toISOString() : null,
                caption: v.desc || '',
                permalink: `https://www.tiktok.com/@${handle}/video/${v.id}`
            });
        });

        if (!data.hasMore || !data.cursor) break;
        cursor = String(data.cursor);
    }
    return out.slice(0, want);
}

// ── Facebook Pages ──────────────────────────────────────────
// RapidAPI page scraper. It returns the Page profile only — no post feed — so
// every post-derived metric in the report stays locked for Facebook.
async function facebook(page) {
    if (!process.env.RAPIDAPI_KEY) {
        throw new ProviderError('Facebook analysis is not configured on this deployment.', {
            status: 503, code: 'provider_unconfigured', unlock: 'Set RAPIDAPI_KEY and subscribe to the Facebook Pages scraper.'
        });
    }
    const host = process.env.RAPIDAPI_FB_HOST || 'facebook-pages-scraper2.p.rapidapi.com';
    const headers = rapidHeaders(host);
    const clean = String(page).replace(/^@/, '');
    const link = `https://www.facebook.com/${clean}`;

    const { res, body } = await getJson(
        `https://${host}/get_facebook_pages_details?link=${encodeURIComponent(link)}`, { headers });
    rapidGuard(res, 'Facebook', body);

    const d = Array.isArray(body) ? body[0] : body;
    if (!res.ok || !d || (!d.title && !d.user_id)) {
        throw new ProviderError(`No public Facebook Page found at facebook.com/${clean}.`, {
            status: 404, code: 'account_not_found'
        });
    }

    const followers = Number(d.followers_count) || Number(d.likes_count) || 0;
    const category = Array.isArray(d.category) ? d.category.filter(Boolean).join(', ') : d.category || null;

    return {
        source: 'rapidapi_facebook',
        profile: {
            username: clean,
            name: d.title || null,
            bio: [d.bio, d.about_me_text_content || d.description].filter(Boolean).join('\n') || null,
            website: d.website || null,
            avatar: typeof d.image === 'string' ? d.image : null,
            followers,
            following: null,
            postCount: 0,
            isPrivate: false,
            verified: null,
            url: d.url || link,
            category
        },
        posts: [],
        notes: ['This Facebook endpoint returns the Page profile only. Post-level metrics need a Page access token from an admin.']
    };
}

// ── YouTube ─────────────────────────────────────────────────
// Official YouTube Data API v3. Fully public, no OAuth needed for read-only
// channel/video statistics. Free quota: 10,000 units/day (this audit costs
// ~5 units). Env: YOUTUBE_API_KEY
async function youtube(handle) {
    const key = process.env.YOUTUBE_API_KEY;
    if (!key) {
        throw new ProviderError('YouTube analysis is not configured on this deployment.', {
            status: 503, code: 'provider_unconfigured', unlock: 'Set YOUTUBE_API_KEY (YouTube Data API v3).'
        });
    }
    const api = 'https://www.googleapis.com/youtube/v3';
    const clean = handle.replace(/^@/, '');
    const parts = 'snippet,statistics,contentDetails';

    let channel = null;
    if (/^UC[\w-]{22}$/.test(handle)) {
        const r = await getJson(`${api}/channels?part=${parts}&id=${encodeURIComponent(handle)}&key=${key}`);
        channel = pickChannel(r);
    }
    if (!channel) {
        const r = await getJson(`${api}/channels?part=${parts}&forHandle=@${encodeURIComponent(clean)}&key=${key}`);
        channel = pickChannel(r);
    }
    if (!channel) {
        const r = await getJson(`${api}/channels?part=${parts}&forUsername=${encodeURIComponent(clean)}&key=${key}`);
        channel = pickChannel(r);
    }
    if (!channel) {
        throw new ProviderError(`No YouTube channel found for "${handle}".`, { status: 404, code: 'account_not_found' });
    }

    const uploads = channel.contentDetails &&
        channel.contentDetails.relatedPlaylists &&
        channel.contentDetails.relatedPlaylists.uploads;

    let posts = [];
    if (uploads) {
        const limit = Math.min(Number(process.env.POST_SAMPLE_SIZE || 30), 50);
        const list = await getJson(`${api}/playlistItems?part=contentDetails&playlistId=${uploads}&maxResults=${limit}&key=${key}`);
        const ids = ((list.body && list.body.items) || [])
            .map(i => i.contentDetails && i.contentDetails.videoId)
            .filter(Boolean);
        if (ids.length) {
            const vids = await getJson(`${api}/videos?part=snippet,statistics,contentDetails&id=${ids.join(',')}&key=${key}`);
            posts = ((vids.body && vids.body.items) || []).map(v => ({
                id: v.id,
                type: isShort(v.contentDetails && v.contentDetails.duration) ? 'short' : 'video',
                likes: Number(v.statistics && v.statistics.likeCount) || 0,
                comments: Number(v.statistics && v.statistics.commentCount) || 0,
                views: Number(v.statistics && v.statistics.viewCount) || 0,
                timestamp: v.snippet && v.snippet.publishedAt,
                caption: [v.snippet && v.snippet.title, v.snippet && v.snippet.description].filter(Boolean).join('\n'),
                permalink: `https://www.youtube.com/watch?v=${v.id}`
            }));
        }
    }

    const s = channel.statistics || {};
    const sn = channel.snippet || {};
    return {
        source: 'youtube_data_api',
        profile: {
            username: (sn.customUrl || clean).replace(/^@/, ''),
            name: sn.title || null,
            bio: sn.description || null,
            website: firstUrlIn(sn.description),
            avatar: (sn.thumbnails && sn.thumbnails.high && sn.thumbnails.high.url) || null,
            followers: s.hiddenSubscriberCount ? 0 : Number(s.subscriberCount) || 0,
            following: null,
            postCount: Number(s.videoCount) || posts.length,
            isPrivate: false,
            verified: null,
            url: sn.customUrl ? `https://www.youtube.com/${sn.customUrl}` : `https://www.youtube.com/channel/${channel.id}`
        },
        posts,
        notes: s.hiddenSubscriberCount ? ['This channel hides its subscriber count, so engagement is measured against views.'] : []
    };
}

function pickChannel(r) {
    if (!r.res.ok) {
        if (r.res.status === 403) {
            throw new ProviderError('The YouTube API key was rejected or the daily quota is exhausted.', {
                status: 503, code: 'provider_auth', unlock: 'Check YOUTUBE_API_KEY and its quota in Google Cloud Console.'
            });
        }
        return null;
    }
    return r.body && r.body.items && r.body.items[0] ? r.body.items[0] : null;
}

// ISO-8601 duration under 60s → treated as a Short.
function isShort(duration) {
    if (!duration) return false;
    const m = duration.match(/^PT(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!m) return false;
    return (Number(m[1] || 0) * 60 + Number(m[2] || 0)) <= 60;
}

// ── Platforms with no lawful public-data path ───────────────
// Each needs the account owner to authorize, so they are only auditable once
// the client connects the account. Saying that beats guessing.
const OWNER_CONNECT = {
    linkedin: 'LinkedIn only exposes page data to admins via the Marketing Developer Platform.',
    twitter: 'X/Twitter API v2 user + tweet metrics require a paid Basic tier subscription.',
    pinterest: 'Pinterest analytics require the account owner to authorize the app.',
    threads: 'The Threads API only returns data for the authenticated account owner.'
};

const PROVIDERS = { instagram, youtube, tiktok, facebook };

function isConfigured(platform) {
    if (platform === 'instagram') {
        return Boolean((process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN) || process.env.RAPIDAPI_KEY);
    }
    if (platform === 'tiktok' || platform === 'facebook') return Boolean(process.env.RAPIDAPI_KEY);
    if (platform === 'youtube') return Boolean(process.env.YOUTUBE_API_KEY);
    return false;
}

const {
    cacheGet, cacheSet, breakerBlock, recordSuccess, recordFailure
} = require('./resilience');

// `budgetMs` caps how long this one account may take. The caller sets it
// because only the caller knows what else still has to happen in the request:
// a competitor is worth a few seconds, the audited account is worth the rest.
async function fetchProfile(platform, username, { budgetMs } = {}) {
    const provider = PROVIDERS[platform];
    if (!provider) {
        throw new ProviderError(
            OWNER_CONNECT[platform] || `The platform "${platform}" is not supported.`,
            { status: 501, code: 'platform_unsupported', unlock: 'Ask the client to connect this account so we can read its Insights.' }
        );
    }

    // Competitor handles repeat far more than profile handles do — several
    // agencies auditing against the same three big local brands is the normal
    // case, not the edge one — so the cache pays for itself there first.
    const key = `${platform}:${String(username).toLowerCase()}`;
    const hit = cacheGet(key);
    if (hit) return Object.assign({}, hit, { cached: true });

    const blocked = breakerBlock(platform);
    if (blocked) {
        throw new ProviderError(
            `${platform} lookups are paused for ${blocked.retryInSec}s — the data provider has been failing` +
            `${blocked.lastError ? ` (${blocked.lastError})` : ''}. Retrying now would cost a paid request for a known failure.`,
            { status: 503, code: 'provider_down', unlock: 'Try again shortly, or audit a different platform in the meantime.' }
        );
    }

    deadlineAt = Date.now() + Math.max(1500, Number(budgetMs) || ACCOUNT_BUDGET_MS);
    try {
        const result = await provider(username);
        recordSuccess(platform);
        // Errors are deliberately not cached. This TikTok endpoint answers 200
        // with an empty body often enough that we retry it once inside the
        // provider — caching that as "no such account" would turn a blip into
        // a fifteen-minute lie.
        cacheSet(key, result);
        return result;
    } catch (err) {
        if (err instanceof ProviderError && recordFailure(platform, err.code, err.message)) {
            console.warn(`[resilience] ${platform} circuit opened after repeated failures: ${err.message}`);
        }
        throw err;
    } finally {
        deadlineAt = 0;
    }
}

module.exports = { fetchProfile, isConfigured, ProviderError, OWNER_CONNECT, PROVIDERS };
