// Metric engine tests. Run: node tests/metrics.test.js
const assert = require('assert');
const { analyze } = require('../netlify/functions/lib/metrics.js');

const DAY = 24 * 60 * 60 * 1000;
let passed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log('  PASS  ' + name);
    } catch (err) {
        console.log('  FAIL  ' + name + '\n        ' + err.message);
        process.exitCode = 1;
    }
}

const EXPECTED_SECTIONS = [
    'overview', 'profile', 'growth', 'activity', 'engagement', 'content', 'quality',
    'seo', 'timing', 'audience', 'community', 'reach', 'conversion', 'competitors', 'recommendations',
    'actions'
];

function makePosts(count, { followers = 12000, erPct = 3, gapDays = 2, start = 0 } = {}) {
    const per = (followers * erPct) / 100;
    return Array.from({ length: count }, (_, i) => ({
        id: 'p' + i,
        type: i % 3 === 0 ? 'reel' : i % 3 === 1 ? 'carousel' : 'image',
        likes: Math.round(per * 0.9 * (1 + (i % 5) * 0.05)),
        comments: Math.round(per * 0.1),
        views: null,
        timestamp: new Date(Date.now() - (start + i * gapDays) * DAY).toISOString(),
        permalink: 'https://instagram.com/p/x' + i,
        caption: 'How to brand a Nepali business in 2025\nWe broke down 3 branding mistakes. DM us to book a shoot. Ready?\n#udaan #branding #kathmandu'
    }));
}

const profile = {
    username: 'udaancreatives',
    name: 'Udaan Creatives Advisory',
    bio: 'Branding studio in Kathmandu. We build brands that sell. DM us at hello@udaan.com to book a call.',
    website: 'https://udaan.com',
    avatar: 'https://cdn/x.jpg',
    followers: 12000,
    following: 800,
    postCount: 240,
    isPrivate: false
};

console.log('\nReport structure');
const report = analyze({ platform: 'instagram', profile, posts: makePosts(20), history: [] });

test('all 15 sections are present and in order', () => {
    assert.deepStrictEqual(report.sections.map(s => s.id), EXPECTED_SECTIONS);
});

test('every item declares key, label and status', () => {
    report.sections.forEach(s => {
        assert.ok(s.items.length, s.id + ' has no items');
        s.items.forEach(i => {
            assert.ok(i.key, s.id + ': item without key');
            assert.ok(i.label, s.id + ':' + i.key + ' has no label');
            assert.ok(i.status === 'ok' || i.status === 'unavailable', s.id + ':' + i.key + ' bad status');
            if (i.status === 'unavailable') {
                assert.ok(i.reason, s.id + ':' + i.key + ' locked without a reason');
                assert.strictEqual(i.value, null, s.id + ':' + i.key + ' locked but carries a value');
                assert.strictEqual(i.score, null, s.id + ':' + i.key + ' locked but carries a score');
            } else {
                assert.ok(i.value !== null && i.value !== undefined, s.id + ':' + i.key + ' measured without a value');
            }
        });
    });
});

test('the report covers the full spec (100+ line items)', () => {
    assert.ok(report.totalItems >= 100, 'only ' + report.totalItems + ' items');
});

test('no NaN or undefined anywhere in the payload', () => {
    assert.ok(!/NaN|undefined/.test(JSON.stringify(report)), 'found NaN/undefined');
});

console.log('\nHealthy Instagram account');

test('overall score is an integer in range', () => {
    assert.ok(Number.isInteger(report.overallScore), 'got ' + report.overallScore);
    assert.ok(report.overallScore >= 0 && report.overallScore <= 100);
});

test('3% engagement on a 12k account scores well', () => {
    const m = report.metrics.engagement_rate;
    assert.strictEqual(m.status, 'ok');
    assert.ok(Math.abs(parseFloat(m.value) - 3) < 0.35, 'ER was ' + m.value);
    assert.ok(m.score >= 70, 'score ' + m.score);
});

test('cadence and consistency are measured', () => {
    assert.ok(Math.abs(parseFloat(report.metrics.posts_per_week.value) - 3.5) < 0.4, report.metrics.posts_per_week.value);
    assert.ok(report.metrics.posting_consistency.score >= 90, report.metrics.posting_consistency.score);
});

test('likes, comments, best and worst post are reported', () => {
    ['average_likes', 'average_comments', 'best_post', 'worst_post'].forEach(k => {
        assert.strictEqual(report.metrics[k].status, 'ok', k);
    });
    assert.ok(report.metrics.best_post.permalink, 'best post has no permalink');
});

test('hook, CTA and promo balance are measured from captions', () => {
    assert.ok(report.metrics.hook_quality.score > 0, 'hook score ' + report.metrics.hook_quality.score);
    assert.ok(report.metrics.cta_usage.value >= 90, 'CTA usage ' + report.metrics.cta_usage.value);
    assert.strictEqual(report.metrics.promo_balance.status, 'ok');
});

test('per-format performance lines exist for present and absent formats', () => {
    assert.strictEqual(report.metrics.reel_performance.status, 'ok');
    assert.strictEqual(report.metrics.carousel_performance.status, 'ok');
    assert.strictEqual(report.metrics.short_performance.status, 'unavailable');
    assert.ok(/None of this format/.test(report.metrics.short_performance.reason));
});

test('growth is unavailable on a first audit, never guessed', () => {
    const m = report.metrics.growth_rate;
    assert.strictEqual(m.status, 'unavailable');
    assert.ok(/two measurements/.test(m.reason));
});

test('owner-only and AI-only metrics stay locked', () => {
    ['reach', 'impressions', 'ctr', 'conversion_rate', 'response_time', 'audience_age',
     'visual_quality', 'branding_consistency', 'spelling_grammar', 'subtitle_usage',
     'link_clicks', 'community_score'].forEach(k => {
        assert.strictEqual(report.metrics[k].status, 'unavailable', k + ' leaked a value');
    });
});

test('every locked card carries one of the two approved lock labels', () => {
    const allowed = ['Account Insights access required', 'Unavailable from public profile'];
    report.sections.forEach(s => s.items.filter(i => i.status === 'unavailable').forEach(i => {
        assert.ok(allowed.includes(i.lockLabel), s.id + ':' + i.key + ' had lockLabel ' + JSON.stringify(i.lockLabel));
    }));
});

test('the metrics that must never be estimated say Insights access is required', () => {
    ['reach', 'impressions', 'average_saves', 'average_shares', 'story_analytics', 'profile_visits',
     'link_clicks', 'ctr', 'audience_age', 'audience_gender', 'audience_location',
     'dm_response_time'].forEach(k => {
        assert.strictEqual(report.metrics[k].lockLabel, 'Account Insights access required',
            k + ' had ' + JSON.stringify(report.metrics[k].lockLabel));
    });
});

test('follower growth is withheld, not estimated, until a snapshot exists', () => {
    ['growth_rate', 'monthly_growth'].forEach(k => {
        assert.strictEqual(report.metrics[k].status, 'unavailable');
        assert.strictEqual(report.metrics[k].lockLabel, 'Unavailable from public profile');
    });
});

test('locked items do not drag the overall score', () => {
    assert.ok(report.overallScore > 50, 'overall was ' + report.overallScore);
});

test('coverage reflects the measured share of the scoring model', () => {
    assert.ok(report.coverage > 60 && report.coverage < 100, 'coverage ' + report.coverage);
});

console.log('\nSection 1 — overview');

test('overview reports score, coverage, sample and date', () => {
    const o = report.sections[0];
    assert.deepStrictEqual(o.items.map(i => i.key), [
        'overall_score', 'data_coverage', 'posts_analyzed', 'audit_date',
        'top_strengths', 'major_problems', 'priority_recommendations'
    ]);
    assert.strictEqual(o.items[2].value, 20);
});

test('strengths and problems are drawn from measured metrics only', () => {
    const strengths = report.metrics.top_strengths;
    assert.strictEqual(strengths.status, 'ok');
    (strengths.list || []).forEach(s => assert.ok(s.score >= 70, s.label + ' is not a strength'));
});

console.log('\nSection 15 — recommendations');

test('recommendations cover every requested line', () => {
    const r = report.sections[14];
    assert.deepStrictEqual(r.items.map(i => i.key), [
        'what_working', 'what_not_working', 'quick_wins', 'stop_doing', 'start_doing',
        'continue_doing', 'recommended_pillars', 'recommended_formats',
        'recommended_frequency', 'recommended_time', 'action_plan_30_day'
    ]);
});

test('the 30-day plan is built from this audit, in 4 weeks', () => {
    const plan = report.metrics.action_plan_30_day;
    assert.strictEqual(plan.status, 'ok');
    assert.strictEqual((plan.list || []).length, 4);
    assert.ok(/Week 4/.test(plan.value));
});

test('recommended frequency matches the platform target', () => {
    assert.strictEqual(report.metrics.recommended_frequency.value, '5 posts/week');
});

console.log('\nSecond audit, with a stored snapshot');
const withHistory = analyze({
    platform: 'instagram', profile, posts: makePosts(20),
    history: [{ followers: 11000, created_at: new Date(Date.now() - 30 * DAY).toISOString() }]
});

test('growth becomes measurable at roughly +9%/month', () => {
    assert.strictEqual(withHistory.metrics.growth_rate.status, 'ok');
    assert.ok(Math.abs(parseFloat(withHistory.metrics.monthly_growth.value) - 9.09) < 0.3, withHistory.metrics.monthly_growth.value);
});

test('coverage rises once growth is available', () => {
    assert.ok(withHistory.coverage > report.coverage);
});

console.log('\nCompetitor comparison');
const withCompetitors = analyze({
    platform: 'instagram', profile, posts: makePosts(20), history: [],
    competitors: [{
        profile: { username: 'rivalstudio', followers: 30000, following: 500 },
        posts: makePosts(15, { followers: 30000, erPct: 1.5, gapDays: 1 }).map(p =>
            Object.assign({}, p, { type: 'reel', caption: 'Wedding photography packages in Pokhara. Book now.\n#wedding #pokhara' }))
    }]
});

test('with competitors supplied the section fills in', () => {
    ['competitor_followers', 'competitor_engagement', 'competitor_formats',
     'brand_vs_competitor', 'content_gaps', 'opportunities'].forEach(k => {
        assert.strictEqual(withCompetitors.metrics[k].status, 'ok', k + ' stayed locked');
    });
    assert.ok(/rivalstudio/.test(withCompetitors.metrics.competitor_followers.value));
});

test('content gaps name tags the competitor uses and we do not', () => {
    assert.ok(/wedding|pokhara/.test(JSON.stringify(withCompetitors.metrics.content_gaps)), 'no gap detected');
});

test('without competitors the section says so instead of guessing', () => {
    assert.strictEqual(report.metrics.competitor_followers.status, 'unavailable');
    assert.ok(/competitor handles/.test(report.metrics.competitor_followers.unlock));
});

console.log('\nAccount with no public posts');
const empty = analyze({
    platform: 'instagram',
    profile: Object.assign({}, profile, { followers: 0, following: null, bio: null, website: null, avatar: null, name: null }),
    posts: [], history: []
});

test('every post-derived line is unavailable, none invented', () => {
    ['engagement_rate', 'engagement_trend', 'posts_per_week', 'posting_consistency',
     'days_since_last_post', 'conversation_rate', 'best_format', 'best_time',
     'caption_quality', 'hashtag_strategy', 'followers_following_ratio'].forEach(k => {
        assert.strictEqual(empty.metrics[k].status, 'unavailable', k + ' invented data');
    });
});

test('the structure survives an empty account', () => {
    assert.deepStrictEqual(empty.sections.map(s => s.id), EXPECTED_SECTIONS);
    assert.ok(empty.coverage < 20, 'coverage ' + empty.coverage);
    assert.ok(!/NaN|undefined/.test(JSON.stringify(empty)));
});

console.log('\nDeclining account');
const declining = analyze({
    platform: 'instagram', profile,
    posts: makePosts(6, { erPct: 1 }).concat(makePosts(6, { erPct: 4, start: 30 })),
    history: []
});

test('a falling trend is reported as negative', () => {
    const m = declining.metrics.engagement_trend;
    assert.strictEqual(m.direction, 'down');
    assert.ok(parseFloat(m.value) < -50, 'got ' + m.value);
});

console.log('\nYouTube channel');
const yt = analyze({
    platform: 'youtube',
    profile: { username: 'chan', name: 'Chan Reviews', bio: 'Weekly gear reviews from Kathmandu', website: 'https://x.com', avatar: 'a', followers: 5000, following: null, postCount: 50, isPrivate: false },
    posts: Array.from({ length: 10 }, (_, i) => ({
        id: 'v' + i, type: i % 2 ? 'short' : 'video',
        likes: 400, comments: 60, views: 10000,
        timestamp: new Date(Date.now() - i * 5 * DAY).toISOString(),
        caption: 'Episode ' + i + ' #vlog'
    })),
    history: []
});

test('YouTube engagement uses views as the base', () => {
    const m = yt.metrics.engagement_rate;
    assert.strictEqual(m.basis, 'views');
    assert.ok(Math.abs(parseFloat(m.value) - 4.6) < 0.1, 'got ' + m.value);
});

test('average views is measured where view counts exist', () => {
    assert.strictEqual(yt.metrics.average_views.status, 'ok');
    assert.strictEqual(yt.metrics.video_views.status, 'ok');
});

console.log('\n' + passed + ' assertions passed' + (process.exitCode ? ', SOME FAILED' : ', 0 failed'));
