// ============================================
// LeadFrog — Section 14: Competitor Comparison
// Powered by Udaan Creatives & Advisory
//
// Competitors are audited with the same public-data providers as the brand.
// With no competitor handles supplied, every item says so instead of guessing.
// ============================================

const T = require('./text');

const DAY = 24 * 60 * 60 * 1000;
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
    return String(Math.round(n));
}

function val(key, label, value, opts = {}) {
    return Object.assign({
        key, label, status: 'ok', value,
        unit: opts.unit || '', detail: opts.detail || '', score: null
    }, opts.extra || {});
}

const { locked } = require('./item');

const ADD_COMPETITORS = 'Add up to 3 competitor handles to the audit request.';

// Reduce one fetched competitor to the numbers the comparison needs.
function summarize(entry) {
    const followers = Number(entry.profile.followers) || 0;
    const posts = (entry.posts || [])
        .filter(p => p && p.timestamp)
        .map(p => ({
            time: new Date(p.timestamp).getTime(),
            engagement: (p.likes || 0) + (p.comments || 0),
            type: p.type || 'unknown',
            caption: p.caption || ''
        }))
        .filter(p => Number.isFinite(p.time))
        .sort((a, b) => b.time - a.time);

    const spanDays = posts.length >= 2 ? Math.max((posts[0].time - posts[posts.length - 1].time) / DAY, 1) : 0;
    const byType = {};
    posts.forEach(p => { (byType[p.type] = byType[p.type] || []).push(p.engagement); });
    const formats = Object.entries(byType)
        .map(([type, vals]) => ({ type, avg: mean(vals), count: vals.length }))
        .sort((a, b) => b.avg - a.avg);

    const captions = posts.map(p => p.caption).filter(Boolean);
    const tags = captions.reduce((a, c) => a.concat(T.hashtags(c)), []);

    return {
        username: entry.profile.username || entry.username,
        followers,
        postsPerWeek: spanDays ? ((posts.length - 1) / spanDays) * 7 : null,
        engagementRate: followers > 0 && posts.length ? median(posts.map(p => (p.engagement / followers) * 100)) : null,
        bestFormat: formats[0] || null,
        formats,
        keywords: T.topKeywords(captions, 8).map(k => k.word),
        hashtags: [...new Set(tags)],
        offers: captions.filter(c => T.PROMO_RE.test(c) || T.CTA_RE.test(c)).length,
        captionCount: captions.length
    };
}

function compareSection(platform, profile, d, competitors) {
    const items = [];
    const list = (competitors || []).filter(c => c && c.profile).map(summarize);

    if (!list.length) {
        [
            'competitor_followers:Competitor Followers',
            'competitor_frequency:Competitor Posting Frequency',
            'competitor_engagement:Competitor Engagement Rate',
            'competitor_formats:Competitor Best Formats',
            'competitor_topics:Competitor Best Topics',
            'competitor_offers:Competitor Offers and CTA',
            'brand_vs_competitor:Brand vs Competitor Comparison',
            'content_gaps:Content Gaps',
            'opportunities:Opportunities'
        ].forEach(pair => {
            const [key, label] = pair.split(':');
            items.push(locked(key, label, 'No competitor handles were supplied with this audit.', ADD_COMPETITORS));
        });
        return { id: 'competitors', title: 'Competitor Comparison', items };
    }

    const brandER = d.followers > 0 && d.dated.length
        ? median(d.dated.map(p => (p.engagement / d.followers) * 100))
        : null;
    const brandPerWeek = d.dated.length >= 2
        ? ((d.dated.length - 1) / Math.max((d.dated[0].time - d.dated[d.dated.length - 1].time) / DAY, 1)) * 7
        : null;

    items.push(val('competitor_followers', 'Competitor Followers',
        list.map(c => `@${c.username} ${formatNumber(c.followers)}`).join(' | '), {
        detail: `You: ${formatNumber(d.followers)}. ` + (
            d.followers > Math.max(...list.map(c => c.followers))
                ? 'You lead the set on audience size.'
                : `Largest in the set is @${list.slice().sort((a, b) => b.followers - a.followers)[0].username}.`)
    }));

    items.push(val('competitor_frequency', 'Competitor Posting Frequency',
        list.map(c => `@${c.username} ${c.postsPerWeek === null ? '—' : c.postsPerWeek.toFixed(1)}/wk`).join(' | '), {
        detail: brandPerWeek === null ? 'Your own cadence could not be measured.' : `You post ${brandPerWeek.toFixed(1)}/week.`
    }));

    const ers = list.filter(c => c.engagementRate !== null);
    items.push(ers.length
        ? val('competitor_engagement', 'Competitor Engagement Rate',
            ers.map(c => `@${c.username} ${c.engagementRate.toFixed(2)}%`).join(' | '), {
            detail: brandER === null
                ? 'Your own engagement rate could not be measured.'
                : `You: ${brandER.toFixed(2)}%. ${brandER >= mean(ers.map(c => c.engagementRate)) ? 'Above' : 'Below'} the set average of ${mean(ers.map(c => c.engagementRate)).toFixed(2)}%.`
        })
        : locked('competitor_engagement', 'Competitor Engagement Rate', 'No competitor exposed both followers and posts.'));

    items.push(val('competitor_formats', 'Competitor Best Formats',
        list.map(c => `@${c.username} ${c.bestFormat ? c.bestFormat.type : '—'}`).join(' | '), {
        detail: 'What earns them the most interactions per post.'
    }));

    items.push(val('competitor_topics', 'Competitor Best Topics',
        list.map(c => `@${c.username}: ${c.keywords.slice(0, 4).join(', ') || '—'}`).join(' | '), {
        detail: 'Most repeated caption keywords. Keyword clustering, not AI topic classification.'
    }));

    items.push(val('competitor_offers', 'Competitor Offers and CTA',
        list.map(c => `@${c.username} ${c.captionCount ? Math.round((c.offers / c.captionCount) * 100) : 0}% of posts`).join(' | '), {
        detail: 'Share of their captions carrying a promotion or a call to action.'
    }));

    const rows = [];
    rows.push(`Followers — you ${formatNumber(d.followers)} vs set avg ${formatNumber(mean(list.map(c => c.followers)))}`);
    if (brandER !== null && ers.length) {
        rows.push(`Engagement — you ${brandER.toFixed(2)}% vs set avg ${mean(ers.map(c => c.engagementRate)).toFixed(2)}%`);
    }
    if (brandPerWeek !== null) {
        const theirs = list.filter(c => c.postsPerWeek !== null).map(c => c.postsPerWeek);
        if (theirs.length) rows.push(`Cadence — you ${brandPerWeek.toFixed(1)}/wk vs set avg ${mean(theirs).toFixed(1)}/wk`);
    }
    items.push(val('brand_vs_competitor', 'Brand vs Competitor Comparison', rows.join(' | ')));

    // Gaps: what they lean on that you do not
    const myTags = new Set(d.captions.reduce((a, c) => a.concat(T.hashtags(c)), []));
    const myWords = new Set(T.topKeywords(d.captions, 20).map(k => k.word));
    const myFormats = new Set(Object.keys(d.byType));

    const tagGaps = [...new Set(list.reduce((a, c) => a.concat(c.hashtags), []))].filter(t => !myTags.has(t) && !T.SPAM_TAGS.has(t)).slice(0, 8);
    const topicGaps = [...new Set(list.reduce((a, c) => a.concat(c.keywords), []))].filter(w => !myWords.has(w)).slice(0, 8);
    const formatGaps = [...new Set(list.map(c => c.bestFormat && c.bestFormat.type).filter(Boolean))].filter(f => !myFormats.has(f));

    const gapParts = [];
    if (formatGaps.length) gapParts.push(`formats you never publish: ${formatGaps.join(', ')}`);
    if (topicGaps.length) gapParts.push(`topics they own: ${topicGaps.slice(0, 5).join(', ')}`);
    if (tagGaps.length) gapParts.push(`tags they use: ${tagGaps.slice(0, 5).map(t => '#' + t).join(' ')}`);
    items.push(gapParts.length
        ? val('content_gaps', 'Content Gaps', gapParts.join(' | '), { extra: { formatGaps, topicGaps, tagGaps } })
        : val('content_gaps', 'Content Gaps', 'None found', { detail: 'You already cover their formats, topics and tags.' }));

    const opportunities = [];
    if (formatGaps.length) opportunities.push(`Test ${formatGaps[0]} — it is their best-performing format and absent from your feed.`);
    if (brandER !== null && ers.length && brandER > mean(ers.map(c => c.engagementRate))) {
        opportunities.push('Your engagement beats the set average — say so in pitches, and post more often to convert that advantage into reach.');
    }
    if (brandPerWeek !== null) {
        const theirs = list.filter(c => c.postsPerWeek !== null).map(c => c.postsPerWeek);
        if (theirs.length && brandPerWeek < mean(theirs)) {
            opportunities.push(`They publish ${mean(theirs).toFixed(1)}/week against your ${brandPerWeek.toFixed(1)} — closing that gap is the cheapest lever.`);
        }
    }
    if (topicGaps.length) opportunities.push(`Cover "${topicGaps[0]}" — it recurs in their captions and never in yours.`);

    items.push(opportunities.length
        ? val('opportunities', 'Opportunities', opportunities.join(' | '), { extra: { list: opportunities } })
        : val('opportunities', 'Opportunities', 'No obvious gap against this set', { detail: 'Widen the competitor set to find more.' }));

    return { id: 'competitors', title: 'Competitor Comparison', items };
}

module.exports = { compareSection, summarize };
