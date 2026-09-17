// ============================================
// LeadFrog — Sections 1 & 15: Overview and Recommendations
// Powered by Udaan Creatives & Advisory
//
// Rule-based, derived only from metrics that were actually measured. A locked
// metric never produces advice — you cannot recommend a fix for a number you
// could not read.
// ============================================

function val(key, label, value, opts = {}) {
    return Object.assign({
        key, label, status: 'ok', value,
        unit: opts.unit || '', detail: opts.detail || '', score: null
    }, opts.extra || {});
}

const { locked } = require('./item');

// What to do when a given metric comes back weak. `quick` marks fixes that
// cost one working session.
const FIXES = {
    engagement_rate: { quick: false, text: 'Engagement is under the benchmark for this audience size. Rebuild the next 10 posts around the format and topic that already outperform (sections 6 and 9).' },
    engagement_trend: { quick: false, text: 'Recent posts are underperforming older ones. Go back to what worked in the best-performing posts rather than pushing new formats.' },
    conversation_rate: { quick: true, text: 'Close every caption with one direct question. Comments are weighted far more heavily than likes by every ranking system.' },
    posting_frequency: { quick: false, text: 'Publishing cadence is off target. Batch-produce a week of content in one session so the schedule survives a busy week.' },
    posting_consistency: { quick: true, text: 'Posting is irregular. Fix two or three set days each week and schedule to them.' },
    days_since_last_post: { quick: true, text: 'The account has gone quiet. Post today — dormancy costs reach faster than a weak post does.' },
    hook_quality: { quick: true, text: 'Rewrite first lines: 25–90 characters, opening with a number, a question or a pattern-break. The hook is all most people ever read.' },
    caption_quality: { quick: true, text: 'Captions are thin. Use a three-part structure: hook, one useful idea, one instruction.' },
    cta_usage: { quick: true, text: 'Most captions ask for nothing. Add one instruction per post — DM, save, book or comment.' },
    hashtag_strategy: { quick: true, text: 'Hashtag use is off. Build three rotating sets of niche tags in the platform range instead of one repeated block.' },
    spam_hashtags: { quick: true, text: 'Drop the reach-farming tags. They pull bot traffic, which dilutes the engagement rate that buyers judge you on.' },
    best_format: { quick: false, text: 'Your best format is a small share of your output. Shift the mix toward it for the next month and re-audit.' },
    content_format_mix: { quick: false, text: 'The feed leans on a single format. Add a second so there is something to compare and the algorithm has more surfaces to distribute.' },
    posting_time_score: { quick: true, text: 'Posts mostly land outside the windows where this audience responds. Move them into the top three windows.' },
    profile_completeness: { quick: true, text: 'Finish the profile — photo, keyword-bearing name, bio with a CTA, contact detail and link. It is a 20-minute fix.' },
    bio_cta: { quick: true, text: 'The bio has no call to action. Add one line telling visitors exactly what to do next.' },
    followers_following_ratio: { quick: false, text: 'The follow ratio reads as follow-for-follow. Stop mass-following and let content earn the audience.' },
    promo_balance: { quick: false, text: 'The feed is heavily promotional. Move toward roughly 70% useful and 30% selling.' },
    searchable_name_bio: { quick: true, text: 'Put what you do and where in the name field — it is the only profile text in-app search indexes.' },
    relevant_hashtags: { quick: true, text: 'Your tags do not match the words in your name and bio. Align them so the tags reinforce what you are found for.' },
    website_link: { quick: true, text: 'Add a link. Profile traffic currently has nowhere to go.' },
    fake_followers: { quick: false, text: 'Engagement is far below the floor for this audience size — audit the follower base before spending on ads.' }
};

const scored = metrics => Object.values(metrics)
    .filter(m => m.status === 'ok' && Number.isFinite(m.score));

function weightOf(key) {
    const { WEIGHTS } = require('./metrics');
    return WEIGHTS[key] || 0.5;
}

// ── Section 1 ───────────────────────────────────────────────
function overviewSection({ metrics, overallScore, coverage, measuredCount, totalItems, sampleSize }) {
    const items = [];
    const list = scored(metrics);

    items.push(overallScore === null
        ? locked('overall_score', 'Overall Score',
            measuredCount > 0
                ? `Only ${coverage}% of the scoring model could be measured for this account — too thin to grade without implying more than was checked.`
                : 'Nothing measurable was returned for this account.')
        : val('overall_score', 'Overall Score', overallScore, {
            unit: '/100',
            detail: 'Weighted average of the metrics that could actually be measured.'
        }));

    items.push(val('data_coverage', 'Data Coverage', coverage, {
        unit: '%',
        detail: `${measuredCount} of ${totalItems} report lines measured. The rest state why they could not be.`
    }));

    items.push(val('posts_analyzed', 'Total Posts Analyzed', sampleSize, {
        detail: sampleSize ? 'Most recent posts available from the API.' : 'No public posts were returned.'
    }));

    items.push(val('audit_date', 'Audit Date', new Date().toISOString().slice(0, 10)));

    const strengths = list.filter(m => m.score >= 70).sort((a, b) => b.score - a.score).slice(0, 4);
    items.push(strengths.length
        ? val('top_strengths', 'Top Strengths', strengths.map(m => `${m.label} (${m.score})`).join(' | '), {
            extra: { list: strengths.map(m => ({ label: m.label, score: m.score, detail: m.detail })) }
        })
        : val('top_strengths', 'Top Strengths', 'None above 70/100 yet', { detail: 'Every measured area has room to improve.' }));

    const problems = list.filter(m => m.score < 50).sort((a, b) => a.score - b.score).slice(0, 4);
    items.push(problems.length
        ? val('major_problems', 'Major Problems', problems.map(m => `${m.label} (${m.score})`).join(' | '), {
            extra: { list: problems.map(m => ({ label: m.label, score: m.score, detail: m.detail })) }
        })
        : val('major_problems', 'Major Problems', 'None below 50/100', { detail: 'No measured area is failing.' }));

    // Priority = how weak it is, weighted by how much that metric matters.
    const priorities = list
        .filter(m => m.score < 65 && FIXES[m.key])
        .map(m => ({ m, urgency: (65 - m.score) * weightOf(m.key) }))
        .sort((a, b) => b.urgency - a.urgency)
        .slice(0, 3);
    items.push(priorities.length
        ? val('priority_recommendations', 'Priority Recommendations',
            priorities.map((p, i) => `${i + 1}. ${FIXES[p.m.key].text}`).join(' '), {
            extra: { list: priorities.map(p => ({ metric: p.m.label, score: p.m.score, action: FIXES[p.m.key].text })) }
        })
        : val('priority_recommendations', 'Priority Recommendations', 'Hold the current approach', {
            detail: 'Nothing measured is weak enough to prioritise over the rest.'
        }));

    return { id: 'overview', title: 'Overall Audit', items };
}

// ── Section 15 ──────────────────────────────────────────────
function recommendationSection({ platform, metrics, d }) {
    const items = [];
    const list = scored(metrics);
    const weak = list.filter(m => m.score < 60).sort((a, b) => a.score - b.score);
    const strong = list.filter(m => m.score >= 70).sort((a, b) => b.score - a.score);

    items.push(strong.length
        ? val('what_working', 'What Is Working', strong.slice(0, 5).map(m => m.label).join(', '), {
            extra: { list: strong.slice(0, 5).map(m => ({ label: m.label, score: m.score, detail: m.detail })) }
        })
        : val('what_working', 'What Is Working', 'Nothing scores above 70 yet'));

    items.push(weak.length
        ? val('what_not_working', 'What Is Not Working', weak.slice(0, 5).map(m => `${m.label} (${m.score})`).join(', '), {
            extra: { list: weak.slice(0, 5).map(m => ({ label: m.label, score: m.score, detail: m.detail })) }
        })
        : val('what_not_working', 'What Is Not Working', 'No measured area is below 60'));

    const quick = weak.filter(m => FIXES[m.key] && FIXES[m.key].quick).slice(0, 5);
    items.push(quick.length
        ? val('quick_wins', 'Quick Wins', quick.map(m => FIXES[m.key].text).join(' '), {
            extra: { list: quick.map(m => ({ metric: m.label, action: FIXES[m.key].text })) }
        })
        : val('quick_wins', 'Quick Wins', 'No one-session fixes outstanding'));

    // Stop doing — only from signals that were actually measured
    const stops = [];
    const spam = metrics.spam_hashtags;
    if (spam && spam.status === 'ok' && Number.isFinite(spam.score) && spam.score < 60) {
        stops.push('Stop the reach-farming and copy-paste hashtag blocks.');
    }
    const promo = metrics.promo_balance;
    if (promo && promo.status === 'ok' && Number.isFinite(promo.score) && promo.score < 60) {
        stops.push('Stop making most posts a sales post.');
    }
    const freq = metrics.posting_frequency;
    if (freq && freq.status === 'ok' && freq.value === 'Very high') {
        stops.push('Stop posting at this volume — output is outrunning quality.');
    }
    const mix = metrics.content_format_mix;
    if (mix && mix.status === 'ok' && Number.isFinite(mix.score) && mix.score < 55) {
        stops.push('Stop relying on a single format.');
    }
    const ratio = metrics.followers_following_ratio;
    if (ratio && ratio.status === 'ok' && Number.isFinite(ratio.score) && ratio.score < 40) {
        stops.push('Stop mass-following to grow.');
    }
    items.push(stops.length
        ? val('stop_doing', 'Stop Doing', stops.join(' '), { extra: { list: stops } })
        : val('stop_doing', 'Stop Doing', 'Nothing measured warrants stopping'));

    const starts = weak.filter(m => FIXES[m.key]).slice(0, 5).map(m => FIXES[m.key].text);
    items.push(starts.length
        ? val('start_doing', 'Start Doing', starts.join(' '), { extra: { list: starts } })
        : val('start_doing', 'Start Doing', 'Current approach is sound on every measured axis'));

    items.push(strong.length
        ? val('continue_doing', 'Continue Doing', strong.slice(0, 4).map(m => `${m.label} — hold this`).join(' | '), {
            extra: { list: strong.slice(0, 4).map(m => m.label) }
        })
        : val('continue_doing', 'Continue Doing', 'Nothing yet scores high enough to protect'));

    // Recommended pillars come from measured keyword clusters, never invented
    const topic = metrics.best_topic;
    const topics = topic && topic.topics ? topic.topics : null;
    items.push(topics && topics.length
        ? val('recommended_pillars', 'Recommended Content Pillars',
            topics.slice(0, 3).map(t => t.word).join(', '), {
            detail: 'Keyword clusters that already earn the most interactions. Turn each into a repeatable series.',
            extra: { list: topics.slice(0, 3) }
        })
        : locked('recommended_pillars', 'Recommended Content Pillars',
            'Not enough caption text to identify what already works.',
            'Publish captions with consistent themes, then re-audit.'));

    const best = metrics.best_format;
    const ranking = best && best.ranking ? best.ranking : null;
    items.push(ranking && ranking.length
        ? val('recommended_formats', 'Recommended Formats',
            ranking.slice(0, 2).map(r => r.type).join(' then '), {
            detail: `${ranking[0].type} earns ${Math.round(ranking[0].avg)} interactions on average in this sample.`,
            extra: { ranking }
        })
        : locked('recommended_formats', 'Recommended Formats', 'Media type is not exposed for these posts.'));

    const cadence = require('./metrics').CADENCE[platform] || require('./metrics').CADENCE.default;
    const perWeek = metrics.posts_per_week;
    items.push(val('recommended_frequency', 'Recommended Posting Frequency', `${cadence.ideal} posts/week`, {
        detail: perWeek && perWeek.status === 'ok'
            ? `Currently ${perWeek.value}/week. Target range ${cadence.min}–${cadence.max}.`
            : `Target range ${cadence.min}–${cadence.max} for ${platform}.`
    }));

    const windows = metrics.top_windows;
    items.push(windows && windows.status === 'ok'
        ? val('recommended_time', 'Recommended Posting Time', windows.value, {
            detail: 'Your own best-performing windows, already in local time — schedule straight to these.'
        })
        : locked('recommended_time', 'Recommended Posting Time', 'Needs at least 8 dated posts to find a pattern.'));

    // 30-day plan, assembled from what this audit actually found
    const plan = [];
    const profileFix = metrics.profile_completeness;
    plan.push('Week 1 — ' + (profileFix && profileFix.status === 'ok' && profileFix.score < 100
        ? `Fix the profile: ${profileFix.detail} Then set the publishing schedule.`
        : 'Lock the publishing schedule and batch-produce two weeks of content.'));

    const w2 = [];
    if (ranking && ranking.length) w2.push(`publish ${Math.max(2, Math.round(cadence.ideal / 2))} ${ranking[0].type}s`);
    if (windows && windows.status === 'ok') w2.push(`post inside ${windows.value.split(' | ')[0]}`);
    if (quick.length) w2.push(quick[0].label.toLowerCase() + ' fix applied to every caption');
    plan.push('Week 2 — ' + (w2.length ? w2.join(', ') + '.' : `hit ${cadence.ideal} posts at consistent times.`));

    const w3 = [];
    if (topics && topics.length) w3.push(`build a series around "${topics[0].word}"`);
    w3.push('ask one direct question in every caption to lift comments');
    plan.push('Week 3 — ' + w3.join(', ') + '.');

    plan.push('Week 4 — Re-run this audit. Growth and engagement trend become measurable against week 1, so you can see what the changes actually did.');

    items.push(val('action_plan_30_day', '30-Day Action Plan', plan.join(' '), { extra: { list: plan } }));

    return { id: 'recommendations', title: 'Final Recommendations', items };
}

module.exports = { overviewSection, recommendationSection, FIXES };
