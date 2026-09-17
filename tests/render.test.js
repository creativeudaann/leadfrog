// Client-side tests: input validation + the section renderer, run against a
// minimal DOM shim. Run: node tests/render.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { analyze } = require('../netlify/functions/lib/metrics.js');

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

// ── Minimal DOM ─────────────────────────────────────────────
function makeElement(tag) {
    const el = {
        tagName: tag,
        children: [],
        dataset: {},
        style: {},
        _html: '',
        textContent: '',
        href: '',
        value: '',
        classes: new Set(),
        get innerHTML() { return this._html; },
        set innerHTML(v) { this._html = String(v); this.children = []; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        insertBefore(child) { this.children.push(child); child.parentNode = this; return child; },
        addEventListener() {},
        scrollIntoView() {},
        querySelectorAll() { return []; },
        getAttribute() { return null; }
    };
    el.classList = {
        add: c => el.classes.add(c),
        remove: c => el.classes.delete(c),
        contains: c => el.classes.has(c),
        toggle: c => (el.classes.has(c) ? (el.classes.delete(c), false) : (el.classes.add(c), true))
    };
    el.parentNode = null;
    return el;
}

function makeDocument() {
    const byId = new Map();
    return {
        _byId: byId,
        getElementById(id) {
            if (!byId.has(id)) {
                const el = makeElement('div');
                el.parentNode = makeElement('div');
                byId.set(id, el);
            }
            return byId.get(id);
        },
        createElement: makeElement,
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {}
    };
}

// Load app.js as a script and hand back the functions under test
function loadApp() {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const doc = makeDocument();
    const factory = new Function('document', 'window', 'console', 'setTimeout',
        src + '\n;return { renderDashboard, renderSections, createItemCard, validateSocialInput, escapeHtml, __doc: document };');
    return factory(doc, { location: { origin: 'https://leadfrog.test' } }, console, fn => fn());
}

const app = loadApp();

// ── Input validation ────────────────────────────────────────
console.log('\nInput validation');

test('a bare handle is accepted and cleaned', () => {
    const v = app.validateSocialInput('@udaancreatives', 'instagram');
    assert.strictEqual(v.valid, true);
    assert.strictEqual(v.username, 'udaancreatives');
    assert.strictEqual(v.profileUrl, 'https://www.instagram.com/udaancreatives/');
});

test('a real profile URL is parsed', () => {
    const v = app.validateSocialInput('https://www.instagram.com/udaancreatives/?hl=en', 'instagram');
    assert.strictEqual(v.valid, true);
    assert.strictEqual(v.username, 'udaancreatives');
});

test('a lookalike host is rejected', () => {
    const v = app.validateSocialInput('https://evil.com/instagram.com/udaancreatives', 'instagram');
    assert.strictEqual(v.valid, false);
    assert.ok(/not a Instagram URL|not a .* URL/.test(v.error), v.error);
});

test('a javascript: payload cannot become a link', () => {
    const v = app.validateSocialInput('javascript:alert(1)', 'instagram');
    assert.strictEqual(v.valid, false, 'javascript: was accepted');
});

test('data: URLs are rejected', () => {
    assert.strictEqual(app.validateSocialInput('data:text/html,<script>x</script>', 'instagram').valid, false);
});

test('LinkedIn /in/ and YouTube /channel/ routing segments are stripped', () => {
    assert.strictEqual(app.validateSocialInput('https://www.linkedin.com/in/udaan-advisory/', 'linkedin').username, 'udaan-advisory');
    assert.strictEqual(app.validateSocialInput('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', 'youtube').username, 'UCabcdefghijklmnopqrstuv');
});

test('owner-connect platforms are flagged as unsupported, with the reason', () => {
    const v = app.validateSocialInput('@udaan-advisory', 'linkedin');
    assert.strictEqual(v.valid, true);
    assert.strictEqual(v.supported, false);
    assert.ok(/admin-only/i.test(v.requiresConnect), v.requiresConnect);
});

test('the scraper-backed platforms are marked supported', () => {
    ['instagram', 'youtube', 'tiktok', 'facebook'].forEach(p => {
        assert.strictEqual(app.validateSocialInput('@someshop', p).supported, true, p + ' should be supported');
    });
});

test('escapeHtml neutralises markup', () => {
    assert.strictEqual(app.escapeHtml('<img src=x onerror=alert(1)>'),
        '&lt;img src=x onerror=alert(1)&gt;');
});

// ── Rendering ───────────────────────────────────────────────
console.log('\nSection rendering');

const DAY = 24 * 60 * 60 * 1000;
const report = analyze({
    platform: 'instagram',
    profile: {
        username: 'udaancreatives', name: 'Udaan Creatives',
        bio: 'Branding studio in Kathmandu. DM us to book a call.',
        website: 'https://udaan.com', avatar: 'https://cdn/x.jpg',
        followers: 12000, following: 800, postCount: 240, isPrivate: false,
        url: 'https://www.instagram.com/udaancreatives/'
    },
    posts: Array.from({ length: 12 }, (_, i) => ({
        id: 'p' + i, type: i % 2 ? 'reel' : 'carousel', likes: 320, comments: 40,
        timestamp: new Date(Date.now() - i * 2 * DAY).toISOString(),
        permalink: 'https://www.instagram.com/p/x' + i,
        caption: 'How to grow a studio\nThree lessons. DM us to book.\n#branding #kathmandu'
    })),
    history: []
});

const validation = {
    username: 'udaancreatives', platformName: 'Instagram', platformIcon: '📸',
    platform: 'instagram', profileUrl: 'https://www.instagram.com/udaancreatives/'
};

test('renderDashboard runs end to end without throwing', () => {
    app.renderDashboard(Object.assign({}, report, {
        profile: { username: 'udaancreatives', name: 'Udaan Creatives', followers: 12000, postCount: 240, url: 'https://www.instagram.com/udaancreatives/' },
        dataSource: 'instagram_graph',
        fetchedAt: new Date().toISOString(),
        notes: ['@rival is private, so it is not in the comparison.'],
        competitorsCompared: []
    }), validation);
});

test('all 16 sections are drawn into the grid', () => {
    const grid = app.__doc.getElementById('metricsGrid');
    const wrap = grid.children[0];
    assert.strictEqual(wrap.children.length, 16, 'drew ' + wrap.children.length + ' sections');
});

test('a measured item renders its value, score bar and detail', () => {
    const card = app.createItemCard(report.metrics.engagement_rate);
    assert.ok(/audit-item--ok/.test(card.className), card.className);
    assert.ok(card.innerHTML.includes('Engagement Rate'));
    assert.ok(card.innerHTML.includes('audit-bar-fill'));
    assert.ok(!/undefined|NaN|\[object/.test(card.innerHTML), card.innerHTML.slice(0, 200));
});

test('a locked item renders the reason and never a value', () => {
    const card = app.createItemCard(report.metrics.reach);
    assert.ok(/audit-item--locked/.test(card.className), card.className);
    assert.ok(card.innerHTML.includes('Insights API'));
    assert.ok(!card.innerHTML.includes('audit-item-value'), 'locked card drew a value');
});

test('extras render: profile checks, format ranking, plan list', () => {
    assert.ok(app.createItemCard(report.metrics.profile_completeness).innerHTML.includes('chip--'));
    assert.ok(app.createItemCard(report.metrics.best_format).innerHTML.includes('audit-row'));
    assert.ok(app.createItemCard(report.metrics.action_plan_30_day).innerHTML.includes('<li>'));
});

test('no card leaks undefined or NaN into the markup', () => {
    Object.values(report.metrics).forEach(item => {
        const html = app.createItemCard(item).innerHTML;
        assert.ok(!/undefined|NaN|\[object Object\]/.test(html), item.key + ': ' + html.slice(0, 160));
    });
});

test('a hostile value is escaped, not executed', () => {
    const card = app.createItemCard({
        key: 'x', label: '<img src=x onerror=alert(1)>', status: 'ok',
        value: '"><script>alert(1)</script>', unit: '', detail: '<b>bold</b>', score: 50
    });
    assert.ok(!card.innerHTML.includes('<script>'), 'script tag survived');
    assert.ok(!card.innerHTML.includes('<img src=x'), 'img tag survived');
    assert.ok(card.innerHTML.includes('&lt;script&gt;'));
});

console.log('\n' + passed + ' assertions passed' + (process.exitCode ? ', SOME FAILED' : ', 0 failed'));
