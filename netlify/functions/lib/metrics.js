// ============================================
// LeadFrog — Metric Engine
// Powered by Udaan Creatives & Advisory
//
// Produces the full 15-section audit. Every line item of the report exists in
// the output; each one is either measured (status "ok") or explicitly marked
// unavailable with the reason and what would unlock it. Nothing is invented.
// ============================================

const T = require('./text');

const DAY = 24 * 60 * 60 * 1000;

// A report is read in the market it is sold in. "Post at 18:00 UTC" is useless
// advice to a Kathmandu agency — that is 23:45 their time, and they will either
// mis-schedule it or stop reading. Nepal Time is UTC+05:45, one of the three
// :45 offsets on earth, so this cannot be hand-waved as "about six hours".
const TIMEZONES = {
    npt: { offset: 345, label: 'NPT' },   // Nepal
    ist: { offset: 330, label: 'IST' },   // India
    utc: { offset: 0, label: 'UTC' }
};

function resolveTimezone(name) {
    const key = String(name || process.env.REPORT_TIMEZONE || 'npt').toLowerCase();
    return TIMEZONES[key] || TIMEZONES.npt;
}

// Weekday × 3-hour buckets in the reader's own timezone. Shared by the timing
// section and the action brief so the two can never disagree about which window
// is best.
// A 30-post sample spread over 56 weekday×3-hour buckets leaves most buckets
// holding one post. Ranking those and calling the top one "your best time" is
// noise presented as a finding — the single loudest way this kind of tool loses
// an expert reader. So every window carries its sample size, and a window is
// only allowed to carry a recommendation once MIN_WINDOW_POSTS posts sit in it.
const MIN_WINDOW_POSTS = 3;

function postingWindows(dated, tz) {
    const local = ms => new Date(ms + tz.offset * 60000);
    const slot = hr => {
        const from = String(hr * 3).padStart(2, '0');
        const to = String((hr * 3 + 3) % 24).padStart(2, '0');
        return `${from}:00–${to}:00 ${tz.label}`;
    };

    const buckets = {};   // weekday × 3-hour
    const byHour = {};    // 3-hour, pooled across weekdays
    const byDay = {};     // weekday

    dated.forEach(p => {
        const dt = local(p.time);
        const day = dt.getUTCDay();
        const hr = Math.floor(dt.getUTCHours() / 3);
        (buckets[`${day}-${hr}`] = buckets[`${day}-${hr}`] || []).push(p.engagement);
        (byHour[hr] = byHour[hr] || []).push(p.engagement);
        (byDay[day] = byDay[day] || []).push(p.engagement);
    });

    const ranked = Object.entries(buckets)
        .map(([key, vals]) => {
            const [dy, hr] = key.split('-').map(Number);
            return { key, window: `${DAY_NAMES[dy]} ${slot(hr)}`, avg: mean(vals), count: vals.length };
        })
        .sort((a, b) => b.avg - a.avg);

    const hours = Object.entries(byHour)
        .map(([hr, vals]) => ({ key: `h${hr}`, window: `${slot(Number(hr))}, any day`, avg: mean(vals), count: vals.length }))
        .sort((a, b) => b.avg - a.avg);

    const days = Object.entries(byDay)
        .map(([dy, vals]) => ({ day: DAY_NAMES[Number(dy)], avg: mean(vals), count: vals.length }))
        .sort((a, b) => b.avg - a.avg);

    return { ranked, hours, days };
}

// Drops to a coarser bucket rather than reporting a finer one it cannot support,
// and says which it used. Returns enough:false when even the coarse view is too
// thin — at which point the honest answer is that there is no pattern yet.
function reliableWindows(dated, tz) {
    const { ranked, hours, days } = postingWindows(dated, tz);

    const fine = ranked.filter(w => w.count >= MIN_WINDOW_POSTS);
    if (fine.length >= 2) {
        return { pool: fine, days, basis: 'weekday and time of day', granular: true, enough: true };
    }

    const coarse = hours.filter(w => w.count >= MIN_WINDOW_POSTS);
    if (coarse.length >= 2) {
        return {
            pool: coarse, days, granular: false, enough: true,
            basis: 'time of day, pooled across weekdays — too few posts per weekday to split them'
        };
    }

    return { pool: [], days, basis: null, granular: false, enough: false };
}


// ── Benchmarks ──────────────────────────────────────────────
const ER_BANDS = {
    instagram: [
        [10000, { poor: 0.8, ok: 1.8, good: 3.5, great: 6.0 }],
        [100000, { poor: 0.6, ok: 1.2, good: 2.5, great: 4.5 }],
        [1000000, { poor: 0.4, ok: 0.9, good: 1.8, great: 3.2 }],
        [Infinity, { poor: 0.3, ok: 0.7, good: 1.3, great: 2.5 }]
    ],
    tiktok: [
        [10000, { poor: 2.0, ok: 4.0, good: 8.0, great: 15.0 }],
        [100000, { poor: 1.5, ok: 3.5, good: 6.5, great: 12.0 }],
        [Infinity, { poor: 1.0, ok: 2.5, good: 5.0, great: 9.0 }]
    ],
    youtube: [[Infinity, { poor: 1.0, ok: 3.0, good: 6.0, great: 10.0 }]],
    facebook: [[Infinity, { poor: 0.1, ok: 0.3, good: 0.8, great: 1.5 }]],
    linkedin: [[Infinity, { poor: 0.5, ok: 1.5, good: 3.0, great: 5.5 }]],
    twitter: [[Infinity, { poor: 0.2, ok: 0.5, good: 1.2, great: 2.5 }]],
    default: [[Infinity, { poor: 0.5, ok: 1.0, good: 2.0, great: 4.0 }]]
};

// Engagement measured against views, for the platforms that publish a play
// count on every post. A per-follower rate is meaningless for an account that
// posts nine times a day: the followers are not the audience of any one post.
const ER_BY_VIEW = {
    tiktok: { poor: 2.5, ok: 5.0, good: 9.0, great: 15.0 },
    youtube: { poor: 1.0, ok: 3.0, good: 6.0, great: 10.0 },
    default: { poor: 1.5, ok: 3.5, good: 6.5, great: 11.0 }
};

const CADENCE = {

    instagram: { min: 2, ideal: 5, max: 14 },
    tiktok: { min: 3, ideal: 10, max: 28 },
    youtube: { min: 0.5, ideal: 2, max: 7 },
    facebook: { min: 2, ideal: 5, max: 14 },
    linkedin: { min: 1, ideal: 3, max: 10 },
    twitter: { min: 3, ideal: 10, max: 35 },
    default: { min: 2, ideal: 4, max: 14 }
};

const HASHTAGS = {
    instagram: { min: 3, ideal: 8, max: 20 },
    tiktok: { min: 2, ideal: 4, max: 8 },
    linkedin: { min: 1, ideal: 3, max: 5 },
    twitter: { min: 1, ideal: 2, max: 3 },
    default: { min: 1, ideal: 4, max: 12 }
};

// Only these feed the overall score. Composite display scores carry no weight
// so their components are never counted twice.
const WEIGHTS = {
    engagement_rate: 2.0,
    engagement_trend: 1.0,
    growth_rate: 1.5,
    posting_frequency: 1.0,
    posting_consistency: 1.0,
    days_since_last_post: 1.0,
    conversation_rate: 0.8,
    best_format: 0.8,
    content_format_mix: 0.5,
    posting_time_score: 0.6,
    caption_quality: 0.8,
    hook_quality: 0.8,
    hashtag_strategy: 0.6,
    followers_following_ratio: 0.5,
    profile_completeness: 1.2
};

const { locked, UNLOCK_OWNER, UNLOCK_AI, UNLOCK_INPUT } = require('./item');

// Share of the scoring model that must be measurable before an overall grade
// is published at all.
const MIN_SCORING_COVERAGE = 25;

// ── Primitives ──────────────────────────────────────────────
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function lerp(v, a, b, sa, sb) {
    return b === a ? sb : sa + ((v - a) / (b - a)) * (sb - sa);
}

function scoreLadder(value, band) {
    const { poor, ok: okv, good, great } = band;
    if (value <= 0) return 0;
    if (value < poor) return clamp(lerp(value, 0, poor, 0, 25), 0, 25);
    if (value < okv) return clamp(lerp(value, poor, okv, 25, 50), 25, 50);
    if (value < good) return clamp(lerp(value, okv, good, 50, 75), 50, 75);
    if (value < great) return clamp(lerp(value, good, great, 75, 100), 75, 100);
    return 100;
}

function scoreRange(value, { min, ideal, max }) {
    if (value <= 0) return 0;
    if (value < min) return clamp(lerp(value, 0, min, 0, 45), 0, 45);
    if (value < ideal) return clamp(lerp(value, min, ideal, 45, 100), 45, 100);
    if (value <= max) return clamp(lerp(value, ideal, max, 100, 70), 70, 100);
    return clamp(lerp(value, max, max * 3, 70, 30), 30, 70);
}

function bandFor(platform, followers) {
    const table = ER_BANDS[platform] || ER_BANDS.default;
    for (const [ceiling, band] of table) if (followers < ceiling) return band;
    return table[table.length - 1][1];
}

const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

function median(list) {
    if (!list.length) return 0;
    const s = [...list].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function formatNumber(n) {
    if (!Number.isFinite(n)) return '—';
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    // Averages under 10 are the ones that matter on a small account. Rounding
    // 0.11 comments per post down to "0" contradicts the conversation rate two
    // lines below it, so keep a decimal where rounding would lose the signal.
    if (!Number.isInteger(n) && Math.abs(n) < 10) return n.toFixed(1);
    return String(Math.round(n));
}

// ── Item builders ───────────────────────────────────────────
function val(key, label, value, opts = {}) {
    return Object.assign({
        key, label, status: 'ok', value,
        unit: opts.unit || '',
        detail: opts.detail || '',
        score: Number.isFinite(opts.score) ? Math.round(clamp(opts.score, 0, 100)) : null
    }, opts.extra || {});
}


// ── Derived stats ───────────────────────────────────────────
function derive(platform, profile, posts, tz) {
    const followers = Number(profile.followers) || 0;
    const dated = posts
        .filter(p => p && p.timestamp)
        .map(p => Object.assign({}, p, {
            time: new Date(p.timestamp).getTime(),
            engagement: (p.likes || 0) + (p.comments || 0)
        }))
        .filter(p => Number.isFinite(p.time))
        .sort((a, b) => b.time - a.time);

    const captions = dated.map(p => (p.caption || '').trim());
    const byType = {};
    dated.forEach(p => {
        const t = p.type || 'unknown';
        (byType[t] = byType[t] || []).push(p);
    });

    // A pinned post sits at the top of the feed however old it is. It is a real
    // post, so it belongs in engagement and content averages — but it is not a
    // point on the posting timeline: one pinned launch post from last year
    // otherwise reads as a 400-day gap and wrecks cadence, consistency and
    // trend. Where the provider cannot tell, nothing is excluded.
    const pinnedKnown = dated.some(p => typeof p.pinned === 'boolean');
    const pinnedPosts = dated.filter(p => p.pinned === true);
    const timeline = dated.filter(p => p.pinned !== true);

    const gaps = [];
    for (let i = 0; i < timeline.length - 1; i++) gaps.push((timeline[i].time - timeline[i + 1].time) / DAY);

    const anyViews = dated.some(p => Number(p.views) > 0);
    const viewCounts = dated.map(p => Number(p.views)).filter(v => Number.isFinite(v) && v > 0);

    // A few platforms (TikTok) publish share and save counts on public videos.
    // Where they arrive they are real measurements; where they do not, the
    // matching report lines stay locked rather than being approximated.
    const shareCounts = dated.map(p => Number(p.shares)).filter(Number.isFinite);
    const saveCounts = dated.map(p => Number(p.saves)).filter(Number.isFinite);

    return {
        followers,
        dated,
        timeline,
        pinnedKnown,
        pinnedPosts,
        captions,
        byType,
        gaps,
        // Views are the denominator wherever the platform publishes them across
        // the sample — TikTok and YouTube do, Instagram's public endpoint does
        // not.
        usesViews: viewCounts.length >= Math.max(3, Math.ceil(dated.length / 2)),
        hasViews: anyViews,
        viewCounts,
        shareCounts,
        saveCounts,
        engagements: dated.map(p => p.engagement),
        band: bandFor(platform, followers),
        viewBand: ER_BY_VIEW[platform] || ER_BY_VIEW.default,
        cadence: CADENCE[platform] || CADENCE.default,
        tagTarget: HASHTAGS[platform] || HASHTAGS.default,
        tz: tz || resolveTimezone()
    };
}

// ── Section 2: Profile ──────────────────────────────────────
function profileSection(profile, d) {
    const bio = (profile.bio || '').trim();
    const items = [];

    items.push(profile.avatar
        ? val('profile_photo', 'Profile Photo', 'Present', { detail: 'A profile picture is set.' })
        : val('profile_photo', 'Profile Photo', 'Missing', { score: 0, detail: 'No profile picture — the first trust signal a visitor looks for.' }));

    const handle = profile.username || '';
    const handleIssues = [];
    if (handle.length > 20) handleIssues.push('long');
    if ((handle.match(/[._]/g) || []).length > 2) handleIssues.push('heavy punctuation');
    if (/\d{3,}/.test(handle)) handleIssues.push('digit run');
    items.push(val('username', 'Username', '@' + handle, {
        detail: handleIssues.length
            ? `Harder to recall or type (${handleIssues.join(', ')}).`
            : 'Short and typeable.'
    }));

    items.push(profile.name
        ? val('display_name', 'Display Name', profile.name, {
            detail: T.words(profile.name).length
                ? 'Contains searchable words, which is what the name field is indexed on.'
                : 'Consider adding what you do — the name field is searchable, the bio is not.'
        })
        : val('display_name', 'Display Name', 'Missing', { score: 0, detail: 'The name field is the main searchable text on the profile.' }));

    if (bio) {
        const lines = bio.split('\n').filter(s => s.trim()).length;
        const bioScore = clamp(
            (bio.length >= 60 ? 45 : bio.length >= 30 ? 30 : 12) +
            (lines >= 2 ? 20 : 5) +
            (T.CTA_RE.test(bio) ? 20 : 0) +
            (T.words(bio).length >= 4 ? 15 : 0), 0, 100);
        items.push(val('bio_quality', 'Bio Quality', bio.length, {
            unit: 'chars', score: bioScore,
            detail: `${lines} line${lines === 1 ? '' : 's'}, ${T.words(bio).length} keyword-bearing words.`
        }));
    } else {
        items.push(val('bio_quality', 'Bio Quality', 'Empty', { score: 0, detail: 'No bio — nothing tells a visitor what you do.' }));
    }

    items.push(val('bio_cta', 'Bio CTA', T.CTA_RE.test(bio) ? 'Present' : 'Missing', {
        score: T.CTA_RE.test(bio) ? 100 : 0,
        detail: T.CTA_RE.test(bio) ? 'The bio tells visitors what to do next.' : 'Add one instruction: DM, book, call or shop.'
    }));

    items.push(profile.website
        ? val('website_link', 'Website Link', profile.website)
        : val('website_link', 'Website Link', 'Missing', { score: 0, detail: 'No link — profile traffic has nowhere to go.' }));

    const contact = bio.match(T.CONTACT_RE);
    items.push(contact
        ? val('contact_info', 'Contact Information', contact[0], { detail: 'Contact details are visible in the bio.' })
        : val('contact_info', 'Contact Information', 'Not in bio', {
            score: 30,
            detail: 'No email or phone in the bio text. Action buttons are not exposed by the public API, so add it to the bio to be sure.'
        }));

    const city = bio.match(T.CITY_RE);
    items.push(city
        ? val('location', 'Location', city[0], { detail: 'Detected from the bio text.' })
        : locked('location', 'Location', 'No location in the bio, and the public API does not expose the profile address field.',
            'Add the city to the bio — it is what local searches match on.'));

    items.push(val('account_visibility', 'Account Public/Private', profile.isPrivate ? 'Private' : 'Public', {
        score: profile.isPrivate ? 0 : 100,
        detail: profile.isPrivate ? 'A private account cannot be discovered or audited.' : 'Publicly visible.'
    }));

    items.push(locked('highlights', 'Highlights', 'Story highlights are not returned by the public API.', UNLOCK_OWNER));
    items.push(d.pinnedKnown
        ? val('pinned_posts', 'Pinned Posts', d.pinnedPosts.length ? `${d.pinnedPosts.length} pinned` : 'None', {
            score: d.pinnedPosts.length ? 100 : 40,
            detail: d.pinnedPosts.length
                ? `Pinned: ${d.pinnedPosts.map(p => new Date(p.time).toISOString().slice(0, 10)).join(', ')}. Counted in engagement, excluded from cadence and trend.`
                : 'Nothing pinned — the top of the feed is doing no work for a first-time visitor.'
        })
        : locked('pinned_posts', 'Pinned Posts', 'Pinned-post flags are not returned by this platform’s public API.', UNLOCK_OWNER));

    const checks = [
        { label: 'Profile photo', pass: Boolean(profile.avatar) },
        { label: 'Display name', pass: Boolean(profile.name && profile.name.trim()) },
        { label: 'Bio of 30+ characters', pass: bio.length >= 30 },
        { label: 'Contact or CTA in bio', pass: Boolean(bio && (T.CTA_RE.test(bio) || T.CONTACT_RE.test(bio))) },
        { label: 'Website link', pass: Boolean(profile.website) },
        { label: 'Publicly visible', pass: profile.isPrivate !== true }
    ];
    const passed = checks.filter(c => c.pass).length;
    items.push(val('profile_completeness', 'Profile Completeness Score', `${passed}/${checks.length}`, {
        score: (passed / checks.length) * 100,
        detail: passed === checks.length ? 'Fully set up.' : `Missing: ${checks.filter(c => !c.pass).map(c => c.label).join(', ')}.`,
        extra: { checks }
    }));

    return { id: 'profile', title: 'Profile Audit', items };
}

// ── Section 3: Growth ───────────────────────────────────────
function growthSection(profile, d, history) {
    const items = [];
    const followers = d.followers;

    items.push(followers > 0
        ? val('total_followers', 'Total Followers', formatNumber(followers), { extra: { raw: followers } })
        : locked('total_followers', 'Total Followers', 'Follower count is not public for this account.', UNLOCK_OWNER));

    items.push(Number.isFinite(profile.following) && profile.following !== null
        ? val('total_following', 'Total Following', formatNumber(profile.following), { extra: { raw: profile.following } })
        : locked('total_following', 'Total Following', 'This platform does not expose a following count.', UNLOCK_OWNER));

    const snaps = (history || [])
        .filter(h => h && Number(h.followers) > 0 && h.created_at)
        .map(h => ({ followers: Number(h.followers), t: new Date(h.created_at).getTime() }))
        .filter(h => Number.isFinite(h.t))
        .sort((a, b) => a.t - b.t);

    if (snaps.length && followers > 0) {
        const first = snaps[0];
        const days = Math.max((Date.now() - first.t) / DAY, 1);
        if (days >= 3) {
            const delta = followers - first.followers;
            const pct = (delta / first.followers) * 100;
            const monthly = pct * (30 / days);
            items.push(val('growth_rate', 'Follower Growth Rate', (pct >= 0 ? '+' : '') + pct.toFixed(2), {
                unit: '%', score: clamp(40 + monthly * 12, 0, 100),
                detail: `${formatNumber(delta)} followers over ${Math.round(days)} days since the first audit.`
            }));
            items.push(val('monthly_growth', 'Monthly Growth', (monthly >= 0 ? '+' : '') + monthly.toFixed(2), {
                unit: '%/mo', detail: 'Normalized to a 30-day window.'
            }));
        } else {
            const why = 'The first measurement is less than 3 days old.';
            items.push(locked('growth_rate', 'Follower Growth Rate', why, 'Re-run in a few days.'));
            items.push(locked('monthly_growth', 'Monthly Growth', why, 'Re-run in a few days.'));
        }
    } else {
        const why = 'Growth needs two measurements — this is the first one on record.';
        items.push(locked('growth_rate', 'Follower Growth Rate', why, 'Re-run this audit in 7 days.'));
        items.push(locked('monthly_growth', 'Monthly Growth', why, 'Re-run this audit in 7 days.'));
    }

    if (followers > 0 && profile.following > 0) {
        const ratio = followers / profile.following;
        items.push(val('followers_following_ratio', 'Followers vs Following Ratio', ratio.toFixed(2), {
            unit: ':1', score: scoreLadder(ratio, { poor: 0.5, ok: 1.5, good: 5, great: 20 }),
            detail: ratio < 1
                ? 'Following more accounts than follow back reads as follow-for-follow.'
                : 'A healthy earned-audience ratio.'
        }));
    } else {
        items.push(locked('followers_following_ratio', 'Followers vs Following Ratio', 'Following count is not available on this platform.', UNLOCK_OWNER));
    }

    if (snaps.length >= 3) {
        const mid = Math.floor(snaps.length / 2);
        const rate = (a, b) => {
            const days = Math.max((b.t - a.t) / DAY, 1);
            return ((b.followers - a.followers) / a.followers) * 100 * (30 / days);
        };
        const early = rate(snaps[0], snaps[mid]);
        const late = rate(snaps[mid], snaps[snaps.length - 1]);
        items.push(val('growth_trend', 'Growth Trend', late > early ? 'Accelerating' : late < early ? 'Slowing' : 'Steady', {
            detail: `Earlier period ${early.toFixed(2)}%/mo vs recent ${late.toFixed(2)}%/mo.`
        }));
    } else {
        items.push(locked('growth_trend', 'Growth Trend', 'A trend needs at least 3 audits on record.', 'Keep auditing weekly.'));
    }

    return { id: 'growth', title: 'Account Growth', items };
}

// ── Section 4: Posting activity ─────────────────────────────
function activitySection(d) {
    const items = [];
    const { dated, timeline, gaps, cadence } = d;
    const pinnedNote = d.pinnedPosts && d.pinnedPosts.length
        ? ` ${d.pinnedPosts.length} pinned post${d.pinnedPosts.length === 1 ? '' : 's'} excluded — a pin is not a publishing date.`
        : '';

    items.push(val('total_recent_posts', 'Total Recent Posts', dated.length, {
        detail: `Posts in the analysed sample.${pinnedNote}`
    }));

    if (timeline.length >= 2) {
        const spanDays = Math.max((timeline[0].time - timeline[timeline.length - 1].time) / DAY, 1);
        const perWeek = ((timeline.length - 1) / spanDays) * 7;
        items.push(val('posts_per_week', 'Posts per Week', perWeek.toFixed(1), {
            unit: 'posts/wk', detail: `${timeline.length} posts across ${Math.round(spanDays)} days.${pinnedNote}`
        }));
        items.push(val('posting_frequency', 'Posting Frequency', perWeek >= cadence.min && perWeek <= cadence.max ? 'On target' : perWeek < cadence.min ? 'Too infrequent' : 'Very high', {
            score: scoreRange(perWeek, cadence),
            detail: `Target for this platform is about ${cadence.ideal} posts a week.`
        }));

        const gapMean = mean(gaps);
        const cv = gapMean > 0 ? Math.sqrt(mean(gaps.map(g => (g - gapMean) ** 2))) / gapMean : 0;
        items.push(val('posting_consistency', 'Posting Consistency', cv.toFixed(2), {
            unit: 'variation', score: clamp(100 - cv * 60, 0, 100),
            detail: cv < 0.5 ? 'Reliable rhythm.' : 'Irregular — the audience cannot predict when you post.'
        }));
        items.push(val('average_gap', 'Average Gap Between Posts', gapMean.toFixed(1), { unit: 'days' }));
        items.push(val('longest_gap', 'Longest Posting Gap', Math.max(...gaps).toFixed(0), {
            unit: 'days', detail: 'The longest silence in the sample.'
        }));
    } else {
        ['posts_per_week:Posts per Week', 'posting_frequency:Posting Frequency', 'posting_consistency:Posting Consistency',
         'average_gap:Average Gap Between Posts', 'longest_gap:Longest Posting Gap'].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, 'Needs at least 2 dated posts.'));
        });
    }

    if (timeline.length) {
        const daysSince = (Date.now() - timeline[0].time) / DAY;
        items.push(val('last_post_date', 'Last Post Date', new Date(timeline[0].time).toISOString().slice(0, 10)));
        items.push(val('days_since_last_post', 'Days Since Last Post', daysSince < 1 ? '<1' : Math.round(daysSince), {
            unit: 'days',
            score: clamp(100 - Math.max(0, daysSince - 7 / (d.cadence.ideal || 4)) * (100 / 30), 0, 100),
            detail: daysSince <= 3 ? 'Actively posting.' : 'Dormant accounts lose reach fast.'
        }));
    } else {
        items.push(locked('last_post_date', 'Last Post Date', 'No dated posts available.'));
        items.push(locked('days_since_last_post', 'Days Since Last Post', 'No dated posts available.'));
    }

    return { id: 'activity', title: 'Posting Activity', items };
}

// ── Section 5: Engagement ───────────────────────────────────
function engagementSection(d) {
    const items = [];
    const { dated, followers, band, usesViews } = d;

    if (dated.length) {
        items.push(val('average_likes', 'Average Likes', formatNumber(mean(dated.map(p => p.likes || 0))), { unit: 'per post' }));
        items.push(val('average_comments', 'Average Comments', formatNumber(mean(dated.map(p => p.comments || 0))), { unit: 'per post' }));
    } else {
        items.push(locked('average_likes', 'Average Likes', 'No posts returned for this account.'));
        items.push(locked('average_comments', 'Average Comments', 'No posts returned for this account.'));
    }

    items.push(d.shareCounts.length
        ? val('average_shares', 'Average Shares', formatNumber(mean(d.shareCounts)), {
            unit: 'per post', detail: `Public share counts across ${d.shareCounts.length} posts.`
        })
        : locked('average_shares', 'Average Shares', 'This platform does not publish share counts — only the account owner’s Insights API returns them.', UNLOCK_OWNER));

    items.push(d.saveCounts.length
        ? val('average_saves', 'Average Saves', formatNumber(mean(d.saveCounts)), {
            unit: 'per post', detail: `Public save counts across ${d.saveCounts.length} posts.`
        })
        : locked('average_saves', 'Average Saves', 'This platform does not publish save counts — only the owner’s Insights API returns them.', UNLOCK_OWNER));

    items.push(d.viewCounts.length
        ? val('average_views', 'Average Views', formatNumber(mean(d.viewCounts)), {
            unit: 'per video', detail: `Measured across ${d.viewCounts.length} posts that expose a view count.`
        })
        : locked('average_views', 'Average Views', 'View counts are not exposed for these posts.', UNLOCK_OWNER));

    // Where the platform publishes a view count across the sample, views are
    // the denominator. A per-follower rate on an account that posts several
    // times a day measures posting volume, not how the posts did — NBA's 27M
    // followers against 9k likes a post reads as 0.02%, which says nothing.
    // Both rates are reported; the benchmarkable one carries the score.
    const rateAgainst = basis => median(dated
        .map(p => {
            const den = basis === 'views' ? Number(p.views) || 0 : followers;
            return den > 0 ? (p.engagement / den) * 100 : null;
        })
        .filter(r => r !== null));

    const erBand = usesViews ? d.viewBand : band;

    if (dated.length && (usesViews || followers > 0)) {
        const er = rateAgainst(usesViews ? 'views' : 'followers');
        items.push(val('engagement_rate', usesViews ? 'Engagement Rate (per view)' : 'Engagement Rate', er.toFixed(2), {
            unit: '%', score: scoreLadder(er, erBand),
            detail: `Median per post, measured against ${usesViews ? 'views' : 'followers'}. Healthy at this size: ${erBand.ok}–${erBand.good}%.`,
            extra: { benchmark: erBand, basis: usesViews ? 'views' : 'followers' }
        }));
    } else {
        items.push(locked('engagement_rate', 'Engagement Rate', 'Needs both a follower count and public posts.', UNLOCK_OWNER));
    }

    if (dated.length && usesViews && followers > 0) {
        items.push(val('engagement_rate_per_follower', 'Engagement Rate (per follower)', rateAgainst('followers').toFixed(2), {
            unit: '%',
            detail: 'Median interactions per post against the follower count. Reported for reference: on a high-volume account it tracks posting frequency rather than performance, so it is not scored.',
            extra: { basis: 'followers' }
        }));
    } else {
        items.push(locked('engagement_rate_per_follower', 'Engagement Rate (per view)',
            'This platform publishes no view count on public posts, so engagement can only be measured against followers — the line above.',
            UNLOCK_OWNER));
    }

    const likes = dated.reduce((a, p) => a + (p.likes || 0), 0);
    const comments = dated.reduce((a, p) => a + (p.comments || 0), 0);
    if (likes + comments > 0) {
        const rate = (comments / (likes + comments)) * 100;
        items.push(val('conversation_rate', 'Conversation Rate', rate.toFixed(2), {
            unit: '%', score: scoreLadder(rate, { poor: 0.5, ok: 1.5, good: 3.5, great: 7 }),
            detail: `${formatNumber(comments)} comments against ${formatNumber(likes)} likes.`
        }));
    } else {
        items.push(locked('conversation_rate', 'Conversation Rate', 'No like or comment counts were returned.'));
    }

    // Trend compares recent posts against older ones, so a pinned post — which
    // has been collecting interactions since whenever it was published — has no
    // place in either half.
    const trendline = d.timeline.map(p => p.engagement);
    if (trendline.length >= 6) {
        const half = Math.floor(trendline.length / 2);
        const recent = mean(trendline.slice(0, half));
        const older = mean(trendline.slice(half));
        if (older > 0) {
            const delta = ((recent - older) / older) * 100;
            items.push(val('engagement_trend', 'Engagement Trend', (delta >= 0 ? '+' : '') + delta.toFixed(1), {
                unit: '%', score: clamp(60 + delta * 0.8, 0, 100),
                detail: `Latest ${half} posts average ${formatNumber(recent)} interactions vs ${formatNumber(older)} before.`,
                extra: { direction: delta >= 0 ? 'up' : 'down' }
            }));
        } else {
            items.push(locked('engagement_trend', 'Engagement Trend', 'Older posts have no interactions to compare against.'));
        }
    } else {
        items.push(locked('engagement_trend', 'Engagement Trend', 'Needs at least 6 dated posts.'));
    }

    if (dated.length >= 2) {
        const sorted = [...dated].sort((a, b) => b.engagement - a.engagement);
        const describe = p => `${p.type} • ${formatNumber(p.engagement)} interactions • ${new Date(p.time).toISOString().slice(0, 10)}`;
        items.push(val('best_post', 'Best-performing Post', describe(sorted[0]), {
            detail: (sorted[0].caption || '').split('\n')[0].slice(0, 120) || 'No caption.',
            extra: { permalink: sorted[0].permalink || null }
        }));
        items.push(val('worst_post', 'Lowest-performing Post', describe(sorted[sorted.length - 1]), {
            detail: (sorted[sorted.length - 1].caption || '').split('\n')[0].slice(0, 120) || 'No caption.',
            extra: { permalink: sorted[sorted.length - 1].permalink || null }
        }));
    } else {
        items.push(locked('best_post', 'Best-performing Post', 'Needs at least 2 posts.'));
        items.push(locked('worst_post', 'Lowest-performing Post', 'Needs at least 2 posts.'));
    }

    return { id: 'engagement', title: 'Engagement', items };
}

// ── Section 6: Content performance ──────────────────────────
const FORMAT_LABELS = {
    reel: 'Reels Performance',
    carousel: 'Carousel Performance',
    image: 'Static Post Performance',
    video: 'Video Performance',
    short: 'Shorts Performance'
};

function contentSection(d) {
    const items = [];
    const { dated, byType, engagements } = d;
    const avgAll = mean(engagements);

    const ranked = Object.keys(byType).filter(t => t !== 'unknown')
        .map(t => ({ type: t, avg: mean(byType[t].map(p => p.engagement)), count: byType[t].length }))
        .sort((a, b) => b.avg - a.avg);

    if (ranked.length) {
        const best = ranked[0];
        const share = (best.count / dated.length) * 100;
        items.push(val('best_format', 'Best Content Format', best.type, {
            score: clamp(40 + share * 0.6, 0, 100),
            detail: `${formatNumber(best.avg)} average interactions (${avgAll > 0 ? ((best.avg - avgAll) / avgAll * 100).toFixed(0) : '0'}% vs your average), but only ${share.toFixed(0)}% of your output.`,
            extra: { ranking: ranked }
        }));
    } else {
        items.push(locked('best_format', 'Best Content Format', 'Media type is not exposed for these posts.'));
    }

    ['reel', 'carousel', 'image', 'video', 'short'].forEach(type => {
        const key = type + '_performance';
        const label = FORMAT_LABELS[type];
        const group = byType[type];
        if (group && group.length) {
            const avg = mean(group.map(p => p.engagement));
            items.push(val(key, label, formatNumber(avg), {
                unit: 'avg interactions',
                detail: `${group.length} post${group.length === 1 ? '' : 's'} in the sample${avgAll > 0 ? `, ${((avg - avgAll) / avgAll * 100).toFixed(0)}% vs average` : ''}.`
            }));
        } else {
            items.push(locked(key, label, 'None of this format in the sample.', 'Publish a few and re-audit to compare.'));
        }
    });

    // Keyword clusters: an honest approximation of "topic", not AI classification.
    const withCaptions = dated.filter(p => (p.caption || '').trim());
    const keywords = T.topKeywords(withCaptions.map(p => p.caption), 12);
    if (keywords.length >= 2) {
        const scored = keywords.map(k => {
            const group = withCaptions.filter(p => T.words(p.caption).includes(k.word));
            return { word: k.word, count: group.length, avg: mean(group.map(p => p.engagement)) };
        }).filter(k => k.count >= 2).sort((a, b) => b.avg - a.avg);
        if (scored.length) {
            items.push(val('best_topic', 'Best Content Topic', scored[0].word, {
                detail: `Posts mentioning "${scored[0].word}" average ${formatNumber(scored[0].avg)} interactions across ${scored[0].count} posts. Keyword clustering, not AI topic classification.`,
                extra: { topics: scored.slice(0, 5) }
            }));
        } else {
            items.push(locked('best_topic', 'Best Content Topic', 'No keyword repeats often enough to form a topic group.'));
        }
    } else {
        items.push(locked('best_topic', 'Best Content Topic', 'Not enough caption text to cluster topics.'));
    }

    items.push(locked('best_pillar', 'Best Content Pillar', 'Content pillars are your own definition — the API has no concept of them.',
        'Send your pillar list with the audit request to map posts onto it.'));

    if (dated.length >= 3) {
        const sorted = [...dated].sort((a, b) => b.engagement - a.engagement);
        const line = p => `${new Date(p.time).toISOString().slice(0, 10)} • ${p.type} • ${formatNumber(p.engagement)}`;
        items.push(val('best_posts', 'Best-performing Posts', sorted.slice(0, 3).map(line).join(' | '), {
            extra: { posts: sorted.slice(0, 3).map(p => ({ permalink: p.permalink, engagement: p.engagement, type: p.type })) }
        }));
        items.push(val('worst_posts', 'Worst-performing Posts', sorted.slice(-3).reverse().map(line).join(' | '), {
            extra: { posts: sorted.slice(-3).map(p => ({ permalink: p.permalink, engagement: p.engagement, type: p.type })) }
        }));
    } else {
        items.push(locked('best_posts', 'Best-performing Posts', 'Needs at least 3 posts.'));
        items.push(locked('worst_posts', 'Worst-performing Posts', 'Needs at least 3 posts.'));
    }

    if (ranked.length) {
        const mix = ranked.map(r => `${r.type} ${Math.round((r.count / dated.length) * 100)}%`).join(', ');
        // A single-format account is fragile; 2–4 formats is the healthy spread.
        items.push(val('content_format_mix', 'Content Format Mix', mix, {
            score: clamp(35 + Math.min(ranked.length, 4) * 16, 0, 100),
            detail: ranked.length === 1 ? 'Only one format in use — nothing to compare against.' : `${ranked.length} formats in rotation.`
        }));
    } else {
        items.push(locked('content_format_mix', 'Content Format Mix', 'Media type is not exposed for these posts.'));
    }

    return { id: 'content', title: 'Content Performance', items };
}

// ── Section 7: Content quality ──────────────────────────────
function qualitySection(d) {
    const items = [];
    const captions = d.captions.filter(c => c.length);

    items.push(locked('visual_quality', 'Visual Quality', 'Judging imagery needs vision analysis of every post.', UNLOCK_AI));
    items.push(locked('branding_consistency', 'Branding Consistency', 'Colour, logo and template consistency need vision analysis.', UNLOCK_AI));

    if (!captions.length) {
        ['caption_quality:Caption Quality', 'average_caption_length:Average Caption Length', 'hook_quality:Hook Quality',
         'cta_usage:CTA Usage', 'question_usage:Question Usage', 'educational_value:Educational Value',
         'promo_balance:Promotional vs Valuable Balance'].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, 'Captions are not exposed for these posts.'));
        });
        items.push(locked('spelling_grammar', 'Spelling and Grammar', 'Needs a language model or grammar service.', UNLOCK_AI));
        items.push(locked('subtitle_usage', 'Subtitle Usage', 'Needs video frame analysis.', UNLOCK_AI));
        items.push(locked('content_quality_score', 'Content Quality Score', 'Nothing measurable to compose a score from.'));
        return { id: 'quality', title: 'Content Quality', items };
    }

    const bodyLengths = captions.map(c => c.replace(/#[^\s#]+/g, '').trim().length);
    const avgLen = mean(bodyLengths);
    const withCta = captions.filter(c => T.CTA_RE.test(c)).length;
    const withQ = captions.filter(c => T.QUESTION_RE.test(c)).length;
    const edu = captions.filter(c => T.EDU_RE.test(c)).length;
    const promo = captions.filter(c => T.PROMO_RE.test(c)).length;
    const value = captions.filter(c => T.VALUE_RE.test(c)).length;
    const hookScores = captions.map(c => T.scoreHook(T.hookOf(c)));
    const ctaShare = (withCta / captions.length) * 100;

    const captionScore = scoreRange(avgLen, { min: 40, ideal: 220, max: 900 }) * 0.5 +
        clamp(ctaShare * 1.5, 0, 100) * 0.35 +
        clamp((withQ / captions.length) * 250, 0, 100) * 0.15;

    items.push(val('caption_quality', 'Caption Quality', Math.round(captionScore), {
        unit: '/100', score: captionScore,
        detail: `Length, CTA presence and questions across ${captions.length} captions.`
    }));
    items.push(val('average_caption_length', 'Average Caption Length', Math.round(avgLen), {
        unit: 'chars', detail: 'Hashtags excluded. Around 150–300 characters reads best on feed platforms.'
    }));
    items.push(val('hook_quality', 'Hook Quality', Math.round(mean(hookScores)), {
        unit: '/100', score: mean(hookScores),
        detail: `First lines scored on length, questions, numbers and pattern-breaking words. ${hookScores.filter(s => s >= 70).length} of ${captions.length} are strong.`
    }));
    items.push(val('cta_usage', 'CTA Usage', Math.round(ctaShare), {
        unit: '%', score: clamp(ctaShare * 1.4, 0, 100),
        detail: `${withCta} of ${captions.length} captions ask for an action.`
    }));
    items.push(val('question_usage', 'Question Usage', Math.round((withQ / captions.length) * 100), {
        unit: '%', detail: `${withQ} captions ask a question — the cheapest way to lift comments.`
    }));
    items.push(val('educational_value', 'Educational Value', Math.round((edu / captions.length) * 100), {
        unit: '%', detail: `${edu} captions read as teaching content (how-to, tips, steps). Keyword heuristic, not comprehension.`
    }));

    const promoShare = (promo / captions.length) * 100;
    const valueShare = (value / captions.length) * 100;
    items.push(val('promo_balance', 'Promotional vs Valuable Content', `${Math.round(promoShare)}% promo / ${Math.round(valueShare)}% value`, {
        score: clamp(100 - Math.max(0, promoShare - 30) * 2, 0, 100),
        detail: promoShare > 40
            ? 'Heavily promotional. The usual working split is roughly 20–30% selling.'
            : 'Reasonable balance between selling and giving.'
    }));

    items.push(locked('spelling_grammar', 'Spelling and Grammar', 'Needs a language model or grammar service to judge reliably.', UNLOCK_AI));
    items.push(locked('subtitle_usage', 'Subtitle Usage', 'Detecting burned-in subtitles needs video frame analysis.', UNLOCK_AI));

    const composite = mean([captionScore, mean(hookScores), clamp(ctaShare * 1.4, 0, 100)]);
    items.push(val('content_quality_score', 'Content Quality Score', Math.round(composite), {
        unit: '/100',
        detail: 'Composite of caption, hook and CTA scores. Visual quality is not included — it is not measurable here.'
    }));

    return { id: 'quality', title: 'Content Quality', items };
}

// ── Section 8: Hashtags & SEO ───────────────────────────────
function seoSection(profile, d) {
    const items = [];
    const captions = d.captions.filter(c => c.length);
    const bio = (profile.bio || '').trim();

    if (captions.length) {
        const tagLists = captions.map(c => T.hashtags(c));
        const all = tagLists.reduce((a, b) => a.concat(b), []);
        const perPost = mean(tagLists.map(t => t.length));
        const unique = new Set(all);
        const target = d.tagTarget;

        items.push(val('average_hashtags', 'Average Hashtags per Post', perPost.toFixed(1), {
            unit: 'tags', detail: `Working range for this platform: ${target.min}–${target.max}.`
        }));

        const bioWords = new Set(T.words(bio).concat(T.words(profile.name || '')));
        const relevant = [...unique].filter(t => [...bioWords].some(w => t.includes(w) || w.includes(t)));
        items.push(unique.size
            ? val('relevant_hashtags', 'Relevant Hashtags', `${relevant.length}/${unique.size}`, {
                score: clamp((relevant.length / unique.size) * 200, 0, 100),
                detail: relevant.length
                    ? `Overlapping your bio/name keywords: ${relevant.slice(0, 6).join(', ')}. Keyword overlap only — true niche relevance needs a human eye.`
                    : 'No hashtag overlaps the words in your name or bio, so the tags are not reinforcing what you do.'
            })
            : locked('relevant_hashtags', 'Relevant Hashtags', 'No hashtags found in the sample.'));

        items.push(val('unique_hashtags', 'Unique Hashtags', unique.size, {
            detail: all.length ? `${unique.size} distinct tags across ${all.length} uses (${Math.round((unique.size / all.length) * 100)}% unique).` : 'No hashtags in the sample.'
        }));

        const spam = [...unique].filter(t => T.SPAM_TAGS.has(t));
        const repeatShare = all.length ? 1 - unique.size / all.length : 0;
        items.push(val('spam_hashtags', 'Repeated / Spam Hashtags', spam.length ? spam.slice(0, 6).join(', ') : (repeatShare > 0.7 ? 'Same set every post' : 'None detected'), {
            score: clamp(100 - spam.length * 15 - Math.max(0, repeatShare - 0.5) * 100, 0, 100),
            detail: spam.length
                ? 'Reach-farming tags attract bots, not customers.'
                : repeatShare > 0.7 ? 'The identical tag block on every post limits new reach.' : 'No obvious tag spam.'
        }));

        const kw = T.topKeywords(captions, 8);
        items.push(kw.length
            ? val('caption_keywords', 'Caption Keywords', kw.map(k => `${k.word} (${k.count})`).join(', '), {
                detail: 'What captions repeatedly talk about — this is what in-app search can match.'
            })
            : locked('caption_keywords', 'Caption Keywords', 'No keyword repeats often enough to matter.'));

        const tagScore = scoreRange(perPost, target) * 0.7 +
            clamp((all.length ? unique.size / all.length : 0) * 130, 0, 100) * 0.3;
        items.push(val('hashtag_strategy', 'Hashtag Strategy', perPost.toFixed(1), {
            unit: 'per post', score: tagScore,
            detail: `Volume against the platform range, weighted by how repetitive the set is.`
        }));
    } else {
        ['average_hashtags:Average Hashtags per Post', 'relevant_hashtags:Relevant Hashtags', 'unique_hashtags:Unique Hashtags',
         'spam_hashtags:Repeated / Spam Hashtags', 'caption_keywords:Caption Keywords', 'hashtag_strategy:Hashtag Strategy'].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, 'Captions are not exposed for these posts.'));
        });
    }

    const nameWords = T.words(profile.name || '');
    const bioWords = T.words(bio);
    const searchScore = clamp(nameWords.length * 25 + Math.min(bioWords.length, 6) * 8, 0, 100);
    items.push(val('searchable_name_bio', 'Search-friendly Name and Bio', nameWords.length ? nameWords.slice(0, 5).join(', ') : 'No keywords', {
        score: searchScore,
        detail: nameWords.length
            ? 'The name field is indexed by in-app search — these are the words you can be found by.'
            : 'The name field carries no descriptive keyword, so search cannot match you on what you do.'
    }));

    items.push(locked('location_tags', 'Location Tags', 'Post location tags are not returned by the public API.', UNLOCK_OWNER));

    const seoParts = items.filter(i => i.status === 'ok' && Number.isFinite(i.score)).map(i => i.score);
    items.push(seoParts.length
        ? val('social_seo_score', 'Social SEO Score', Math.round(mean(seoParts)), {
            unit: '/100', detail: 'Composite of hashtag strategy, tag relevance and name/bio searchability.'
        })
        : locked('social_seo_score', 'Social SEO Score', 'Nothing measurable to compose a score from.'));

    return { id: 'seo', title: 'Hashtag & SEO', items };
}

// ── Section 9: Posting time ─────────────────────────────────
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function timingSection(d) {
    const items = [];
    const { dated } = d;

    if (dated.length < 8) {
        ['best_day:Best Posting Day', 'best_time:Best Posting Time', 'top_windows:Top 3 Posting Windows',
         'worst_time:Worst Posting Time', 'posts_in_best_window:Posts Published During Best Time',
         'posting_time_score:Posting-Time Score'].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, 'Needs at least 8 dated posts to find a pattern.'));
        });
        return { id: 'timing', title: 'Posting Time', items };
    }

    const { pool, days, basis, enough } = reliableWindows(dated, d.tz);
    const bestDay = days[0];

    items.push(bestDay.count >= MIN_WINDOW_POSTS
        ? val('best_day', 'Best Posting Day', bestDay.day, {
            detail: `${formatNumber(bestDay.avg)} average interactions across ${bestDay.count} posts.`
        })
        : locked('best_day', 'Best Posting Day',
            `No weekday carries ${MIN_WINDOW_POSTS} posts in this sample, so the strongest day cannot be told apart from chance.`,
            'Re-audit once there are more posts to read.'));

    if (!enough) {
        const why = `These ${dated.length} posts spread too thin across the week — no 3-hour window holds ${MIN_WINDOW_POSTS} of them, ` +
            `so any "best time" here would be one or two posts pretending to be a pattern.`;
        ['best_time:Best Posting Time', 'top_windows:Top 3 Posting Windows', 'worst_time:Worst Posting Time',
         'posts_in_best_window:Posts Published During Best Time', 'posting_time_score:Posting-Time Score'].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, why, 'Post more consistently, then re-audit.'));
        });
        return { id: 'timing', title: 'Posting Time', items };
    }

    const best = pool[0];
    const worst = pool[pool.length - 1];
    const top = pool.slice(0, 3);

    items.push(val('best_time', 'Best Posting Time', best.window, {
        detail: `${formatNumber(best.avg)} average interactions across ${best.count} posts. Measured by ${basis}. Times are ${d.tz.label}, ready to schedule.`
    }));
    items.push(val('top_windows', 'Top 3 Posting Windows', top.map(t => t.window).join(' | '), {
        detail: `Each window carries at least ${MIN_WINDOW_POSTS} posts — thinner slots are left out rather than ranked on one post.`,
        extra: { windows: top.map(t => ({ window: t.window, avg: Math.round(t.avg), count: t.count })) }
    }));
    items.push(val('worst_time', 'Worst Posting Time', worst.window, {
        detail: `${formatNumber(worst.avg)} average interactions across ${worst.count} posts — avoid this slot.`
    }));

    const share = (top.reduce((a, b) => a + b.count, 0) / dated.length) * 100;
    items.push(val('posts_in_best_window', 'Posts Published During Best Time', Math.round(share), {
        unit: '%', detail: `${Math.round(share)}% of posts land in the three best-performing windows.`
    }));
    items.push(val('posting_time_score', 'Posting-Time Score', Math.round(clamp(share * 1.4, 0, 100)), {
        unit: '/100', score: clamp(share * 1.4, 0, 100),
        detail: 'How much of the output lands when this audience actually responds.'
    }));

    return { id: 'timing', title: 'Posting Time', items };
}

// ── Section 10: Audience quality ────────────────────────────
function audienceSection(d) {
    const items = [];

    items.push(locked('audience_location', 'Audience Location', 'Follower demographics come only from the owner’s Insights API.', UNLOCK_OWNER));
    items.push(locked('audience_age', 'Audience Age', 'Follower demographics come only from the owner’s Insights API.', UNLOCK_OWNER));
    items.push(locked('audience_gender', 'Audience Gender', 'Follower demographics come only from the owner’s Insights API.', UNLOCK_OWNER));
    items.push(locked('most_active_time', 'Most Active Time', 'Audience online-activity data is owner-only. The posting-window analysis is the public proxy.', UNLOCK_OWNER));
    items.push(locked('target_audience_match', 'Target Audience Match', 'Needs your definition of the target audience to compare against.', UNLOCK_INPUT));

    // Public proxy: an account with many followers but engagement far under the
    // floor for its size is the classic signature of bought followers.
    if (d.followers >= 1000 && d.dated.length >= 5) {
        const er = median(d.dated.map(p => (p.engagement / d.followers) * 100));
        const ratio = er / d.band.poor;
        const suspicious = ratio < 0.5;
        items.push(val('fake_followers', 'Fake / Suspicious Followers', suspicious ? 'Warning signs' : 'No signal', {
            score: clamp(ratio * 60, 0, 100),
            detail: suspicious
                ? `Engagement is ${er.toFixed(2)}%, far below the ${d.band.poor}% floor for this audience size — typical of inflated or disengaged followers.`
                : `Engagement of ${er.toFixed(2)}% is consistent with a real audience of this size.`
        }));
        const parts = [clamp(ratio * 60, 0, 100)];
        const ratioItem = d.followers > 0 && d.following > 0 ? d.followers / d.following : null;
        if (ratioItem) parts.push(scoreLadder(ratioItem, { poor: 0.5, ok: 1.5, good: 5, great: 20 }));
        items.push(val('audience_quality_score', 'Audience Quality Score', Math.round(mean(parts)), {
            unit: '/100',
            detail: 'Proxy built from engagement-versus-size and the follow ratio. Real demographic quality needs owner access.'
        }));
    } else {
        items.push(locked('fake_followers', 'Fake / Suspicious Followers', 'Needs 1,000+ followers and 5+ posts for the engagement-versus-size test.'));
        items.push(locked('audience_quality_score', 'Audience Quality Score', 'Not enough public signal to build a proxy.', UNLOCK_OWNER));
    }

    return { id: 'audience', title: 'Audience Quality', items };
}

// ── Section 11: Community management ────────────────────────
function communitySection() {
    const reason = 'Comment threads and inbox activity are not returned by public endpoints.';
    return {
        id: 'community',
        title: 'Community Management',
        items: [
            locked('comment_quality', 'Comment Quality', reason, UNLOCK_OWNER),
            locked('brand_replies', 'Brand Replies to Comments', reason, UNLOCK_OWNER),
            locked('response_time', 'Average Response Time', reason, UNLOCK_OWNER),
            locked('unanswered_questions', 'Unanswered Questions', reason, UNLOCK_OWNER),
            locked('dm_response_time', 'DM Response Time', 'Inbox data requires the account owner’s messaging permissions.', UNLOCK_OWNER),
            locked('negative_comment_handling', 'Negative Comment Handling', reason, UNLOCK_OWNER),
            locked('spam_comments', 'Spam Comment Level', reason, UNLOCK_OWNER),
            locked('community_score', 'Community Management Score', 'No component of this section is measurable from outside the account.', UNLOCK_OWNER)
        ]
    };
}

// ── Section 12: Reach & awareness ───────────────────────────
function reachSection(d) {
    const owner = 'Reach-side metrics are returned only by the account owner’s Insights API.';
    const items = [
        locked('reach', 'Reach', owner, UNLOCK_OWNER),
        locked('impressions', 'Impressions', owner, UNLOCK_OWNER),
        locked('profile_visits', 'Profile Visits', owner, UNLOCK_OWNER)
    ];

    items.push(d.viewCounts.length
        ? val('video_views', 'Video Views', formatNumber(mean(d.viewCounts)), {
            unit: 'avg', detail: `Public view counts on ${d.viewCounts.length} posts.`
        })
        : locked('video_views', 'Video Views', 'View counts are not public for these posts.', UNLOCK_OWNER));

    items.push(locked('accounts_reached', 'Accounts Reached', owner, UNLOCK_OWNER));
    items.push(locked('non_follower_reach', 'Non-follower Reach', owner, UNLOCK_OWNER));
    items.push(locked('story_analytics', 'Story Analytics', 'Stories expire in 24 hours and their views, taps and exits are never public.', UNLOCK_OWNER));
    items.push(locked('brand_mentions', 'Brand Mentions', 'Mentions need a monitoring service that indexes the whole platform.', 'Add a mention-monitoring source.'));
    items.push(locked('share_of_voice', 'Share of Voice', 'Needs mention volumes for you and your competitor set.', 'Add competitors and a mention source.'));

    return { id: 'reach', title: 'Reach & Awareness', items };
}

// ── Section 13: Conversion ──────────────────────────────────
function conversionSection() {
    const owner = 'Only the account owner’s Insights or website analytics report this.';
    return {
        id: 'conversion',
        title: 'Conversion',
        items: [
            locked('link_clicks', 'Link Clicks', owner, UNLOCK_OWNER),
            locked('ctr', 'Click-through Rate', owner, UNLOCK_OWNER),
            locked('inquiries', 'DMs / Inquiries', owner, UNLOCK_OWNER),
            locked('calls', 'Calls', owner, UNLOCK_OWNER),
            locked('bookings', 'Bookings', 'Comes from your booking system, not the platform.', UNLOCK_INPUT),
            locked('leads', 'Leads', 'Comes from your CRM.', UNLOCK_INPUT),
            locked('sales', 'Sales', 'Comes from your sales records.', UNLOCK_INPUT),
            locked('conversion_rate', 'Conversion Rate', 'Needs clicks on one side and outcomes on the other.', UNLOCK_INPUT),
            locked('website_traffic', 'Website Traffic from Social', 'Comes from your web analytics (GA4 referral data).', UNLOCK_INPUT),
            locked('cost_per_lead', 'Cost per Lead (paid)', 'Only applies with ad spend, and comes from Ads Manager.', UNLOCK_INPUT)
        ]
    };
}

// ── Assembly ────────────────────────────────────────────────
function analyze({ platform, profile, posts = [], history = [], competitors = [], timezone }) {
    const tz = resolveTimezone(timezone);
    const d = derive(platform, profile, posts, tz);

    const sections = [
        profileSection(profile, d),
        growthSection(profile, d, history),
        activitySection(d),
        engagementSection(d),
        contentSection(d),
        qualitySection(d),
        seoSection(profile, d),
        timingSection(d),
        audienceSection(d),
        communitySection(),
        reachSection(d),
        conversionSection(),
        require('./competitors').compareSection(platform, profile, d, competitors)
    ];

    // Flat map for scoring and for anything that wants a single metric
    const metrics = {};
    sections.forEach(s => s.items.forEach(i => { metrics[i.key] = i; }));

    let weighted = 0, availableWeight = 0, scorableWeight = 0;
    for (const [key, weight] of Object.entries(WEIGHTS)) {
        scorableWeight += weight;
        const m = metrics[key];
        if (m && m.status === 'ok' && Number.isFinite(m.score)) {
            weighted += m.score * weight;
            availableWeight += weight;
        }
    }

    const coverage = Math.round((availableWeight / scorableWeight) * 100);
    // A grade drawn from a fraction of the model would read as a verdict on the
    // whole account. Below a quarter of it, the score is withheld like any other
    // thing we could not measure.
    const overallScore = availableWeight > 0 && coverage >= MIN_SCORING_COVERAGE
        ? Math.round(weighted / availableWeight)
        : null;
    const measuredCount = Object.values(metrics).filter(m => m.status === 'ok').length;
    const totalItems = Object.keys(metrics).length;

    const { overviewSection, recommendationSection } = require('./recommendations');
    const { actionSection } = require('./actions');
    const overview = overviewSection({ metrics, overallScore, coverage, measuredCount, totalItems, sampleSize: d.dated.length });
    const recommendations = recommendationSection({ platform, metrics, d });
    // Section 16 turns the measurements above into instructions carrying their
    // own numbers. It reads `metrics`, so it has to be built after them.
    const actions = actionSection({ platform, metrics, d });

    // Sections 1, 15 and 16 are derived from the rest, so fold them in
    // afterwards. They carry no scores and cannot change the overall figure.
    [overview, recommendations, actions].forEach(s => s.items.forEach(i => { metrics[i.key] = i; }));

    return {
        overallScore,
        coverage,
        measuredCount,
        totalItems,
        sampleSize: d.dated.length,
        metrics,
        sections: [overview].concat(sections, [recommendations, actions])
    };
}

module.exports = {
    analyze, WEIGHTS, ER_BANDS, CADENCE, HASHTAGS,
    formatNumber, scoreLadder, scoreRange, mean, median, clamp, DAY_NAMES,
    postingWindows, reliableWindows, resolveTimezone, TIMEZONES, MIN_WINDOW_POSTS
};
