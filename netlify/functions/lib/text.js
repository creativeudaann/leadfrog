// ============================================
// LeadFrog — Caption / text heuristics
// Powered by Udaan Creatives & Advisory
//
// Keyword-level analysis only. Anything that would need a language model or
// image understanding (grammar, visual quality, topic classification) is NOT
// faked here — the metric engine marks those unavailable instead.
// ============================================

const STOPWORDS = new Set([
    'the', 'and', 'for', 'you', 'your', 'our', 'with', 'this', 'that', 'from', 'are', 'was', 'were',
    'have', 'has', 'had', 'will', 'can', 'all', 'not', 'but', 'out', 'now', 'get', 'got', 'new',
    'more', 'most', 'they', 'them', 'their', 'there', 'here', 'when', 'what', 'who', 'why', 'how',
    'its', 'it\'s', 'i\'m', 'we\'re', 'don\'t', 'let\'s', 'about', 'into', 'over', 'just', 'like',
    'one', 'two', 'day', 'today', 'time', 'make', 'made', 'want', 'need', 'know', 'see', 'come',
    'been', 'being', 'every', 'some', 'any', 'also', 'than', 'then', 'too', 'very', 'much', 'many'
]);

const CTA_RE = /\b(dm|message us|comment below|comment|tag a|link in bio|shop now|book now|order now|order|call us|call now|sign ?up|subscribe|register|visit|swipe|save this|share this|click|whatsapp|inbox|enquire|enquiry|contact us)\b/i;
const CONTACT_RE = /[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d\s-]{7,}/;
const QUESTION_RE = /\?/;
const PROMO_RE = /\b(sale|discount|offer|off|buy|price|rs\.?|npr|deal|limited|hurry|book now|order now|shop now|promo|coupon)\b/i;
const VALUE_RE = /\b(how to|tips?|guide|learn|steps?|mistake|why|lesson|tutorial|checklist|explain|breakdown|framework|example)\b/i;
const EDU_RE = /\b(how to|tips?|guide|tutorial|steps?|learn|lesson|mistake|checklist|explain|do this|avoid)\b/i;
const HOOK_POWER_RE = /\b(stop|never|always|secret|mistake|nobody|everyone|truth|why|how|proven|instantly|finally|the one|before you)\b/i;

// Hashtags that signal reach-farming rather than a niche strategy.
const SPAM_TAGS = new Set([
    'like4like', 'l4l', 'follow4follow', 'f4f', 'followme', 'likeforlikes', 'likeforlike',
    'tagsforlikes', 'instagood', 'photooftheday', 'picoftheday', 'instadaily', 'bhfyp',
    'followforfollowback', 'viral', 'viralpost', 'trending', 'explore', 'explorepage',
    'love', 'happy', 'beautiful', 'instalike', 'instamood', 'igers', 'follow'
]);

const CITY_RE = /\b(kathmandu|lalitpur|bhaktapur|pokhara|biratnagar|butwal|chitwan|birgunj|dharan|nepalgunj|itahari|hetauda|janakpur|nepal|ktm)\b/i;

function words(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[#@][^\s]+/g, ' ')
        .replace(/[^a-z0-9ऀ-ॿ']+/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

function hashtags(text) {
    return (String(text || '').match(/#[^\s#]+/g) || []).map(t => t.slice(1).toLowerCase());
}

function keywordCounts(captions) {
    const counts = new Map();
    captions.forEach(c => {
        new Set(words(c)).forEach(w => counts.set(w, (counts.get(w) || 0) + 1));
    });
    return counts;
}

function topKeywords(captions, limit = 8) {
    return [...keywordCounts(captions).entries()]
        .filter(([, n]) => n > 1)
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([word, count]) => ({ word, count }));
}

// First line of a caption is the hook — it is what shows before "more".
function hookOf(caption) {
    return String(caption || '').split('\n').map(s => s.trim()).filter(Boolean)[0] || '';
}

function scoreHook(hook) {
    if (!hook) return 0;
    let score = 0;
    const len = hook.length;
    // 25–90 characters is the range that survives the "... more" cut
    if (len >= 25 && len <= 90) score += 45;
    else if (len >= 15 && len <= 130) score += 28;
    else score += 10;
    if (QUESTION_RE.test(hook)) score += 20;
    if (HOOK_POWER_RE.test(hook)) score += 20;
    if (/^\d|\b\d+\b/.test(hook)) score += 15; // numbers / listicles
    return Math.min(score, 100);
}

module.exports = {
    STOPWORDS, SPAM_TAGS,
    CTA_RE, CONTACT_RE, QUESTION_RE, PROMO_RE, VALUE_RE, EDU_RE, CITY_RE,
    words, hashtags, keywordCounts, topKeywords, hookOf, scoreHook
};
