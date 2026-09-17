// ============================================
// LeadFrog — Section 16: Action Brief
// Powered by Udaan Creatives & Advisory
//
// Section 15 says what is weak. This one says what to do about it, in a
// sentence that carries its own evidence: not "shift the format mix" but
// "Reels earn 4.1x what your images do — take them from 27% of output to 50%".
//
// Same contract as the rest of the report: every number here was measured on
// this account. A line with no measurement behind it is locked, never softened
// into a generic tip. Advice invented to fill a gap is worth less than a blank,
// because a blank is at least honest about what it knows.
// ============================================

const { locked } = require('./item');

function val(key, label, value, opts = {}) {
    return Object.assign({
        key, label, status: 'ok', value,
        unit: opts.unit || '', detail: opts.detail || '', score: null
    }, opts.extra || {});
}

// "4.1x" reads better than "4.1000000000000005x", and "3x" better than "3.0x".
function times(n) {
    if (!Number.isFinite(n)) return null;
    const s = n.toFixed(1);
    return (s.endsWith('.0') ? s.slice(0, -2) : s) + '×';
}

const FORMAT_WORDS = {
    reel: 'Reels', carousel: 'carousels', image: 'static posts',
    video: 'videos', short: 'Shorts', unknown: 'untyped posts'
};
const word = t => FORMAT_WORDS[t] || t + 's';

// ── Format: which one to make more of, and by how much ──────
function formatAction(metrics, d, fmt) {
    const best = metrics.best_format;
    const ranking = best && best.status === 'ok' && Array.isArray(best.ranking) ? best.ranking : null;

    // One format in the sample is not a comparison, and a single post is not a
    // measurement of that format.
    const usable = ranking ? ranking.filter(r => r.count >= 2) : [];
    if (usable.length < 2) {
        return locked('action_format', 'Format To Prioritise',
            ranking && ranking.length === 1
                ? `Only ${word(ranking[0].type)} appear more than once in this sample, so there is nothing to compare them against.`
                : 'Needs at least two content formats with two or more posts each before one can be called better.',
            'Publish a few posts in a second format, then re-audit.');
    }

    const top = usable[0];
    const bottom = usable[usable.length - 1];
    const ratio = bottom.avg > 0 ? top.avg / bottom.avg : null;
    const total = d.dated.length || 1;
    const share = (top.count / total) * 100;
    const target = Math.min(60, Math.max(40, Math.round(share * 1.8 / 5) * 5));

    const headline = ratio && ratio >= 1.15
        ? `${word(top.type)} earn ${times(ratio)} what your ${word(bottom.type)} do`
        : `${word(top.type)} are your strongest format`;

    const extraPerWeek = Math.max(1, Math.round(((target - share) / 100) * (d.cadence.ideal || 4)));

    return val('action_format', 'Format To Prioritise', `${headline} — take them from ${Math.round(share)}% of output to ${target}%`, {
        detail: `${fmt(top.avg)} average interactions on ${top.count} ${word(top.type)} against ${fmt(bottom.avg)} on ${bottom.count} ${word(bottom.type)}. ` +
            `That is roughly ${extraPerWeek} more ${word(top.type).replace(/s$/, '')}${extraPerWeek === 1 ? '' : 's'} a week at the target cadence.`,
        extra: { ranking: usable, ratio: ratio || null, currentShare: Math.round(share), targetShare: target }
    });
}

// ── Timing: the slot to move into, and the one to leave ──────
function timingAction(metrics, d, fmt) {
    const windows = metrics.top_windows;
    if (!windows || windows.status !== 'ok' || !Array.isArray(windows.windows) || !windows.windows.length) {
        return locked('action_timing', 'When To Publish',
            'Needs at least 8 dated posts before a posting pattern can be separated from coincidence.',
            'Publish consistently for a few weeks, then re-audit.');
    }

    // Same reliability gate the timing section uses: a window only earns a
    // recommendation once enough posts sit in it to mean anything.
    const { reliableWindows } = require('./metrics');
    const { pool, basis, enough } = reliableWindows(d.dated, d.tz);
    if (!enough || pool.length < 2) {
        return locked('action_timing', 'When To Publish',
            'No posting window holds enough posts to separate a pattern from coincidence.',
            'Post more consistently, then re-audit.');
    }

    const best = pool[0];
    const worst = pool[pool.length - 1];
    const inBest = metrics.posts_in_best_window;
    const share = inBest && inBest.status === 'ok' ? Number(inBest.value) : null;

    const gap = worst.avg > 0 ? times(best.avg / worst.avg) : null;
    const move = share !== null && share < 60
        ? ` Only ${share}% of your posts land in your top three windows — move the rest.`
        : ' Most of your output already lands there; hold the schedule.';

    return val('action_timing', 'When To Publish', `Publish in ${best.window}, not ${worst.window}`, {
        detail: `${fmt(best.avg)} average interactions across ${best.count} posts there, against ${fmt(worst.avg)} on ${worst.count} posts in your weakest` +
            `${gap ? ` — a ${gap} difference` : ''}. Measured by ${basis}.${move}`,
        extra: { windows: windows.windows, worst: { window: worst.window, avg: Math.round(worst.avg), count: worst.count } }
    });
}

// ── Cadence: the gap, expressed as posts, not as a score ─────
function cadenceAction(metrics, d) {
    const perWeek = metrics.posts_per_week;
    if (!perWeek || perWeek.status !== 'ok') {
        return locked('action_cadence', 'How Often To Publish',
            'Needs at least two dated posts to measure the current cadence.');
    }

    const current = parseFloat(perWeek.value);
    const target = d.cadence.ideal;
    const delta = target - current;

    if (Math.abs(delta) < 0.75) {
        return val('action_cadence', 'How Often To Publish', `Hold at ${current} posts a week`, {
            detail: `That is on target for this platform (${d.cadence.min}–${d.cadence.max} a week). Cadence is not your problem — spend the effort on format and timing instead.`
        });
    }

    if (delta > 0) {
        const monthly = Math.round(delta * 4.3);
        return val('action_cadence', 'How Often To Publish', `Go from ${current} to ${target} posts a week`, {
            detail: `A gap of ${delta.toFixed(1)} posts a week — about ${monthly} more posts a month. ` +
                `Batch-produce them in one session so the schedule survives a busy week.`,
            extra: { current, target, monthlyGap: monthly }
        });
    }

    return val('action_cadence', 'How Often To Publish', `Cut from ${current} to ${target} posts a week`, {
        detail: `Output is running ${Math.abs(delta).toFixed(1)} posts a week above the range where this platform rewards it (${d.cadence.min}–${d.cadence.max}). ` +
            `Volume is costing you quality per post.`,
        extra: { current, target }
    });
}

// ── Topic: what the audience already rewards ─────────────────
function topicAction(metrics, d, fmt) {
    const topic = metrics.best_topic;
    const topics = topic && topic.status === 'ok' && Array.isArray(topic.topics) ? topic.topics : null;
    if (!topics || !topics.length) {
        return locked('action_topic', 'What To Post About',
            'Not enough repeated caption vocabulary to tell which subjects earn more than others.',
            'Write captions around consistent themes, then re-audit.');
    }

    const { mean } = require('./metrics');
    const baseline = mean(d.dated.map(p => p.engagement));
    const top = topics[0];
    const lift = baseline > 0 ? top.avg / baseline : null;

    const others = topics.slice(1, 3).map(t => `"${t.word}"`).join(' and ');

    return val('action_topic', 'What To Post About', `Build a repeating series on "${top.word}"`, {
        detail: `Posts mentioning it average ${fmt(top.avg)} interactions across ${top.count} posts` +
            `${lift && lift >= 1.1 ? `, ${times(lift)} your ${fmt(baseline)} baseline` : ''}. ` +
            `${others ? `${others} are the next strongest. ` : ''}` +
            `This is keyword clustering on your own captions, not topic classification — treat it as a lead, not a verdict.`,
        extra: { topics: topics.slice(0, 5), baseline: Math.round(baseline) }
    });
}

// ── Comments: the cheapest lever on ranking ──────────────────
function commentAction(metrics, d, fmt) {
    const conv = metrics.conversation_rate;
    if (!conv || conv.status !== 'ok') {
        return locked('action_comments', 'How To Lift Comments',
            'No like or comment counts were returned for this account.');
    }

    const rate = parseFloat(conv.value);
    const avgComments = metrics.average_comments && metrics.average_comments.status === 'ok'
        ? metrics.average_comments.value : null;

    if (rate >= 3.5) {
        return val('action_comments', 'How To Lift Comments', `Hold the current approach — ${rate}% of interactions are comments`, {
            detail: `That is strong. ${avgComments ? `You average ${avgComments} comments a post. ` : ''}Whatever is prompting replies, keep doing it.`
        });
    }

    const target = (rate + Math.max(1, rate)).toFixed(1);
    return val('action_comments', 'How To Lift Comments', `Close every caption with one direct question`, {
        detail: `Comments are ${rate}% of your interactions${avgComments ? ` (${avgComments} a post)` : ''}. ` +
            `Doubling that to roughly ${target}% is the cheapest ranking lever you have — every platform weights a comment far above a like. ` +
            `Ask something answerable in four words.`,
        extra: { current: rate, target: Number(target) }
    });
}

// ── The single highest-leverage move ─────────────────────────
function headlineAction(items, metrics) {
    // Rank the actions that were actually measurable by how far the underlying
    // metric sits below target. No measurement, no headline.
    const candidates = [
        { key: 'action_format', metric: 'best_format' },
        { key: 'action_timing', metric: 'posting_time_score' },
        { key: 'action_cadence', metric: 'posting_frequency' },
        { key: 'action_comments', metric: 'conversation_rate' }
    ];

    const ranked = candidates
        .map(c => {
            const action = items.find(i => i.key === c.key);
            const m = metrics[c.metric];
            if (!action || action.status !== 'ok') return null;
            if (!m || m.status !== 'ok' || !Number.isFinite(m.score)) return null;
            return { action, metric: m, urgency: 100 - m.score };
        })
        .filter(Boolean)
        .sort((a, b) => b.urgency - a.urgency);

    if (!ranked.length) {
        return locked('action_headline', 'Start Here',
            'No single action could be ranked — too little of the account was measurable to say which move matters most.');
    }

    const first = ranked[0];
    return val('action_headline', 'Start Here', first.action.value, {
        detail: `${first.metric.label} is the weakest measured lever on this account at ${first.metric.score}/100. ` +
            `Fix this one before the rest — the others compound off it.`,
        extra: { drivenBy: first.metric.label, score: first.metric.score }
    });
}

// ── The week, as a checklist ─────────────────────────────────
function weekAction(items, d) {
    const get = k => items.find(i => i.key === k);
    const steps = [];

    const cadence = get('action_cadence');
    const format = get('action_format');
    const timing = get('action_timing');
    const topic = get('action_topic');
    const comments = get('action_comments');

    if (format && format.status === 'ok' && format.ranking) {
        const top = format.ranking[0];
        const n = Math.max(1, Math.round((d.cadence.ideal || 4) / 2));
        steps.push(`Produce ${n} ${word(top.type)} in one sitting.`);
    }
    if (topic && topic.status === 'ok' && topic.topics && topic.topics.length) {
        steps.push(`Build them around "${topic.topics[0].word}".`);
    }
    if (timing && timing.status === 'ok' && timing.windows && timing.windows.length) {
        steps.push(`Schedule into ${timing.windows.slice(0, 2).map(w => w.window).join(' and ')}.`);
    }
    if (comments && comments.status === 'ok') {
        steps.push('End every caption with one answerable question.');
    }
    if (cadence && cadence.status === 'ok' && cadence.current !== undefined && cadence.current < cadence.target) {
        steps.push(`Hold ${cadence.target} posts a week for four weeks.`);
    }
    steps.push('Re-audit on day 30 — growth and engagement trend only become measurable against today.');

    if (steps.length <= 1) {
        return locked('action_this_week', 'This Week', 'Too little was measurable to build a week from.');
    }

    return val('action_this_week', 'This Week', steps.join(' '), { extra: { list: steps } });
}

// ── Section 16 ──────────────────────────────────────────────
function actionSection({ platform, metrics, d }) {
    const { formatNumber } = require('./metrics');
    const fmt = formatNumber;

    const items = [
        formatAction(metrics, d, fmt),
        timingAction(metrics, d, fmt),
        cadenceAction(metrics, d),
        topicAction(metrics, d, fmt),
        commentAction(metrics, d, fmt)
    ];

    // Headline and checklist are derived from the five above, so they go last
    // and then move to the front — the reader wants the verdict first.
    const headline = headlineAction(items, metrics);
    const week = weekAction(items, d);

    return {
        id: 'actions',
        title: 'Action Brief — What To Do Next',
        items: [headline].concat(items, [week])
    };
}

module.exports = { actionSection };
