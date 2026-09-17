// ============================================
// LeadFrog — Locked report lines
// Powered by Udaan Creatives & Advisory
//
// Every section builds its own measured items, but they all withhold data the
// same way, so the rule lives here once: a line the platform keeps behind the
// owner's Insights is labelled as such, and anything a public profile simply
// does not carry says that instead. Nothing is ever estimated to fill a gap.
// ============================================

const UNLOCK_OWNER = 'Connect the account (OAuth) to unlock this.';
const UNLOCK_AI = 'Needs image/language analysis — not part of the public-data audit.';
const UNLOCK_INPUT = 'Provide this input to unlock it.';

const LOCK_OWNER = 'Account Insights access required';
const LOCK_PUBLIC = 'Unavailable from public profile';
const LOCK_PREMIUM = 'Premium feature';

const UNLOCK_PREMIUM = 'Upgrade to Premium to unlock this metric.';

function locked(key, label, reason, unlock) {
    return {
        key, label, status: 'unavailable', value: null, unit: '', score: null,
        reason, unlock: unlock || null,
        lockLabel: unlock === UNLOCK_OWNER ? LOCK_OWNER : (unlock === UNLOCK_PREMIUM ? LOCK_PREMIUM : LOCK_PUBLIC)
    };
}

// Premium-only lines. The split is deliberate: a free report still has to be
// worth reading, or the funnel leaks at the first screen and nobody gets far
// enough to see a price. So the free tier keeps every measured number about the
// account itself, plus `action_headline` — the single highest-leverage move,
// named and evidenced. What you pay for is the rest of the brief: the specific
// format ratio, the schedule, the topic, the week's plan, and the comparisons.
const PREMIUM_METRICS = new Set([
    'engagement_trend',            // Recent vs older engagement delta
    'growth_rate',                 // Follower growth % over time
    'growth_trend',                // Is growth accelerating?
    'best_topic',                  // Keyword cluster analysis
    'best_format',                 // Format performance ranking
    'brand_vs_competitor',         // Competitor comparison section
    'priority_recommendations',    // Personalised action items
    'action_plan_30_day',          // The 30-day plan

    // Section 16 — the prescriptive brief. `action_headline` stays free.
    'action_format',
    'action_timing',
    'action_cadence',
    'action_topic',
    'action_comments',
    'action_this_week'
]);

module.exports = { locked, UNLOCK_OWNER, UNLOCK_AI, UNLOCK_INPUT, UNLOCK_PREMIUM, LOCK_OWNER, LOCK_PUBLIC, LOCK_PREMIUM, PREMIUM_METRICS };
