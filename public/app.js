/* ========================================
   LeadFrog — Application Logic
   Powered by Udaan Creatives & Advisory
   ======================================== */

// ── Supabase Configuration ──
const SUPABASE_URL = 'https://yzstpthgeuxhenxfdkla.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6c3RwdGhnZXV4aGVueGZka2xhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5OTI1NzMsImV4cCI6MjA5MzU2ODU3M30.h4YvMliEWaGVp0g7pNTYQPly_j-OANZ3CVLYyoRWgKs';

let supabaseClient = null;
// The signed-in session, kept current by onAuthStateChange below.
let currentSession = null;
try {
    if (window.supabase && SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY') {
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    }
} catch (e) {
    console.warn('Supabase not initialized:', e.message);
}

// ── Agency accounts ──
// The team that runs LeadFrog is never metered by it. Kept in step with
// AGENCY_EMAILS in netlify/functions/analyze.js — the copy there is the one
// that decides, checked against the email Supabase returns for the token. This
// copy only skips the client-side courtesy limits, so editing it in devtools
// buys nothing.
const AGENCY_EMAILS = ['creative.udaann@gmail.com'];

// Is the Google provider switched on for this Supabase project? Answered by
// the project's own public settings endpoint. Cached for the page's lifetime —
// the answer only changes when someone edits the dashboard, and the button is
// not worth a round trip per click.
//
// Unreachable is treated as enabled: a network blip should not hide a working
// button, and the OAuth redirect gives its own error if it really is off.
let googleEnabled = null;
async function googleProviderEnabled() {
    if (googleEnabled !== null) return googleEnabled;
    try {
        const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
            headers: { apikey: SUPABASE_ANON_KEY }
        });
        if (!res.ok) return true;
        const settings = await res.json();
        googleEnabled = Boolean(settings && settings.external && settings.external.google);
        return googleEnabled;
    } catch {
        return true;
    }
}

function isAgencyAccount(email) {
    return AGENCY_EMAILS.includes(String(email || '').trim().toLowerCase());
}

// ── Authorized Platforms ──
const AUTHORIZED_PLATFORMS = {
    instagram: {
        name: 'Instagram',
        icon: '📸',
        color: '#E4405F',
        supported: true,
        hosts: ['instagram.com', 'instagr.am'],
        profileUrl: u => `https://www.instagram.com/${encodeURIComponent(u)}/`
    },
    youtube: {
        name: 'YouTube',
        icon: '▶️',
        color: '#FF0000',
        supported: true,
        hosts: ['youtube.com', 'youtu.be'],
        profileUrl: u => /^UC[\w-]{22}$/.test(u)
            ? `https://www.youtube.com/channel/${u}`
            : `https://www.youtube.com/@${encodeURIComponent(u)}`
    },
    facebook: {
        name: 'Facebook',
        icon: '📘',
        color: '#1877F2',
        supported: true,
        hosts: ['facebook.com', 'fb.com'],
        profileUrl: u => `https://www.facebook.com/${encodeURIComponent(u)}`
    },
    tiktok: {
        name: 'TikTok',
        icon: '🎵',
        color: '#010101',
        supported: true,
        hosts: ['tiktok.com'],
        profileUrl: u => `https://www.tiktok.com/@${encodeURIComponent(u)}`
    },
    linkedin: {
        name: 'LinkedIn',
        icon: '💼',
        color: '#0A66C2',
        hosts: ['linkedin.com'],
        profileUrl: u => `https://www.linkedin.com/in/${encodeURIComponent(u)}`,
        requiresConnect: 'LinkedIn page analytics are admin-only through the Marketing Developer Platform.'
    },
    twitter: {
        name: 'Twitter / X',
        icon: '🐦',
        color: '#1DA1F2',
        hosts: ['twitter.com', 'x.com'],
        profileUrl: u => `https://x.com/${encodeURIComponent(u)}`,
        requiresConnect: 'X/Twitter metrics need a paid API tier before we can read them.'
    },
    pinterest: {
        name: 'Pinterest',
        icon: '📌',
        color: '#BD081C',
        hosts: ['pinterest.com'],
        profileUrl: u => `https://www.pinterest.com/${encodeURIComponent(u)}/`,
        requiresConnect: 'Pinterest analytics require the account owner to authorize access.'
    },
    threads: {
        name: 'Threads',
        icon: '🧵',
        color: '#000000',
        hosts: ['threads.net', 'threads.com'],
        profileUrl: u => `https://www.threads.net/@${encodeURIComponent(u)}`,
        requiresConnect: 'The Threads API only returns data for the connected account.'
    }
};

// ── Rate Limiting (Client Side) ──
const RATE_LIMIT = {
    maxRequests: 5,
    windowMs: 60000,
    requests: []
};

function checkRateLimit() {
    const now = Date.now();
    RATE_LIMIT.requests = RATE_LIMIT.requests.filter(t => now - t < RATE_LIMIT.windowMs);
    if (RATE_LIMIT.requests.length >= RATE_LIMIT.maxRequests) {
        return false;
    }
    RATE_LIMIT.requests.push(now);
    return true;
}

// ── URL & Handle Validation ──
// Path segments that are routing, not handles: /in/name, /channel/UC…, /@user
const PATH_NOISE = new Set(['in', 'company', 'c', 'channel', 'user', 'p', 'reel', 'pub', 'profile.php']);
const HANDLE_RE = /^[A-Za-z0-9._-]{1,50}$/;

function validateSocialInput(input, selectedPlatformKey) {
    const platform = AUTHORIZED_PLATFORMS[selectedPlatformKey];
    if (!platform) {
        return { valid: false, error: 'Pick a platform first.' };
    }

    const raw = String(input || '').trim();
    let username = '';

    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
        // Anything with a scheme is parsed as a URL — never trusted as text.
        let parsed;
        try {
            parsed = new URL(raw);
        } catch {
            return { valid: false, error: 'That does not look like a valid URL. Try a plain @username instead.' };
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return { valid: false, error: 'Only http and https links are accepted.' };
        }
        // Match the real hostname, so evil.com/instagram.com/x cannot pass.
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
        const hostOk = platform.hosts.some(h => host === h || host.endsWith('.' + h));
        if (!hostOk) {
            return { valid: false, error: `That link is not a ${platform.name} URL. Switch platform or paste the handle on its own.` };
        }
        const segments = parsed.pathname.split('/').map(s => s.trim()).filter(Boolean);
        const handleSeg = segments.find(s => !PATH_NOISE.has(s.toLowerCase())) || '';
        username = decodeURIComponent(handleSeg).replace(/^@/, '');
    } else {
        username = raw.replace(/^@/, '');
    }

    if (!HANDLE_RE.test(username)) {
        return {
            valid: false,
            error: 'Enter a handle using letters, numbers, dots, dashes or underscores — or paste the full profile URL.'
        };
    }

    return {
        valid: true,
        platform: selectedPlatformKey,
        platformName: platform.name,
        platformIcon: platform.icon,
        platformColor: platform.color,
        supported: platform.supported === true,
        requiresConnect: platform.requiresConnect || null,
        username,
        // Built from a trusted template, so no user-supplied scheme can land in href.
        profileUrl: platform.profileUrl(username)
    };
}

// ── Section presentation ──
// Labels, values and reasons all come from the server. The client only decides
// how to draw them, so the report and the engine can never drift apart.
const SECTION_ICONS = {
    overview: '🧭',
    profile: '👤',
    growth: '🌱',
    activity: '📅',
    engagement: '💬',
    content: '🏆',
    quality: '✍️',
    seo: '#️⃣',
    timing: '🌍',
    audience: '👥',
    community: '🤝',
    reach: '📊',
    conversion: '💰',
    competitors: '⚔️',
    recommendations: '🚀'
};

// ── Helper Functions ──
function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

function formatNumber(num) {
    if (!Number.isFinite(num)) return '—';
    if (Math.abs(num) >= 1e6) return (num / 1e6).toFixed(1) + 'M';
    if (Math.abs(num) >= 1e3) return (num / 1e3).toFixed(1) + 'K';
    // Matches metrics.js: an average of 0.11 is not "0".
    if (!Number.isInteger(num) && Math.abs(num) < 10) return num.toFixed(1);
    return String(Math.round(num));
}

function getScoreColor(score) {
    if (score === null || score === undefined) return 'var(--text-muted, #94a3b8)';
    if (score >= 75) return '#10b981';
    if (score >= 50) return '#06b6d4';
    if (score >= 30) return '#f59e0b';
    return '#ef4444';
}

function getScoreGrade(score) {
    if (score === null || score === undefined) return 'Not measurable';
    if (score >= 90) return 'Exceptional';
    if (score >= 75) return 'Excellent';
    if (score >= 60) return 'Good';
    if (score >= 45) return 'Average';
    if (score >= 30) return 'Needs Work';
    return 'Critical';
}

// Escape before interpolating anything into innerHTML.
function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Optional competitor handles for section 14. Validated again on the server.
function readCompetitors() {
    const field = document.getElementById('competitorInput');
    if (!field) return [];
    return field.value
        .split(/[\s,]+/)
        .map(s => s.trim().replace(/^@/, ''))
        .filter(s => HANDLE_RE.test(s))
        .slice(0, 3);
}

// ── Main Analyze Function ──
async function analyzeProfile() {
    const urlInput = document.getElementById('profileUrlInput');
    const formError = document.getElementById('formError');
    const rateLimitWarning = document.getElementById('rateLimitWarning');
    const loadingOverlay = document.getElementById('loadingOverlay');
    const loadingText = document.getElementById('loadingText');

    // Reset errors
    formError.classList.remove('visible');
    rateLimitWarning.classList.remove('visible');

    const url = urlInput.value.trim();
    const activeBtn = document.querySelector('.platform-btn.active');
    const selectedPlatform = activeBtn ? activeBtn.getAttribute('data-platform') : 'instagram';

    if (!url) {
        showError('Please enter a username or profile URL.');
        return;
    }

    // Validate input against the selected platform (hostname-checked)
    const validation = validateSocialInput(url, selectedPlatform);
    if (!validation.valid) {
        showError(validation.error);
        return;
    }

    // Platforms we cannot read without the owner's permission: say so up front
    // rather than producing an audit built on nothing.
    if (!validation.supported) {
        showError(`${validation.platformName} cannot be audited from a public handle. ${validation.requiresConnect}`);
        return;
    }

    // ── Session (the serverless function verifies this token again) ──
    if (!supabaseClient) {
        showError('Account service is unavailable right now. Please try again later.');
        return;
    }

    const { data: sessionResult } = await supabaseClient.auth.getSession();
    const session = sessionResult && sessionResult.session;
    if (!session) {
        document.getElementById('authModal').style.display = 'flex';
        return;
    }
    const userId = session.user.id;

    // ── Tier & daily scan allowance ──
    // This gate is a courtesy: it saves a round trip and gives a better message
    // than a 429 would. The function enforces the same rules again against a
    // token it verifies itself, so nothing here is load-bearing for security.
    if (!isAgencyAccount(session.user.email)) {
        const limits = { free: 1, basic: 3, premium: 30 };
        let tier = 'free';
        const { data: profileRow } = await supabaseClient
            .from('profiles').select('tier, demo_used').eq('id', userId).maybeSingle();
        if (profileRow && profileRow.tier) tier = profileRow.tier;
        const maxScans = limits[tier] || 1;

        // Demo first, matching the order the function uses. A free user has an
        // allowance of exactly 1, so the daily-limit branch below would catch
        // them too — and tell them to come back in 24 hours for an audit that
        // is never coming back. Upgrading is the only thing that helps, so that
        // is what the message has to say.
        if (tier === 'free' && profileRow && profileRow.demo_used) {
            showError('Your free demo audit is used. Upgrade to Premium to continue analyzing profiles.');
            return;
        }

        // audit_runs, not audits: the function writes audit_runs itself, so it
        // is the same number the server will check a moment from now. Reading
        // `audits` here would show a smaller count than the server sees, and
        // send people into a limit they were just told they had not reached.
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { count, error: countError } = await supabaseClient
            .from('audit_runs')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId)
            .gte('created_at', since);

        if (countError) {
            console.warn('Could not read scan history:', countError.message);
        } else if ((count || 0) >= maxScans) {
            showError(`Limit reached — your ${tier.toUpperCase()} plan allows ${maxScans} audit${maxScans > 1 ? 's' : ''} per 24 hours.`);
            return;
        }
    }

    // Client-side throttle (comfort only — the function enforces the real one)
    if (!checkRateLimit()) {
        rateLimitWarning.classList.add('visible');
        return;
    }

    loadingOverlay.classList.add('visible');
    const loadingMessages = [
        `Fetching @${validation.username} from ${validation.platformName}...`,
        'Reading recent posts...',
        'Measuring engagement against size benchmarks...',
        'Checking cadence and posting windows...',
        'Building the health report...'
    ];
    loadingText.textContent = loadingMessages[0];
    let msgIndex = 0;
    const msgInterval = setInterval(() => {
        msgIndex = (msgIndex + 1) % loadingMessages.length;
        loadingText.textContent = loadingMessages[msgIndex];
    }, 1400);

    try {
        const response = await fetch('/.netlify/functions/analyze', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${session.access_token}`
            },
            body: JSON.stringify({
                platform: validation.platform,
                username: validation.username,
                competitors: readCompetitors()
            })
        });

        const result = await response.json().catch(() => null);

        if (!response.ok || !result || !result.ok) {
            // No fabricated fallback: an audit we could not measure is not an audit.
            const message = (result && result.error) || `The analysis service returned ${response.status}.`;
            const unlock = result && result.unlock ? ` ${result.unlock}` : '';
            showError(message + unlock);

            // The browser is holding a session the server will not accept. That
            // is the state where the nav says "Sign Out (you@example.com)" while
            // the page says to sign in, which reads as a bug in the page rather
            // than as a stale token. Clear it so the two agree, and put the
            // login in front of them.
            if (result && result.code === 'session_expired' && supabaseClient) {
                await supabaseClient.auth.signOut();
                document.getElementById('authModal').style.display = 'flex';
            }
            return;
        }

        const auditId = await storeAudit(userId, validation, result);
        renderDashboard(result, validation, auditId);
    } catch (err) {
        console.error('Analysis error:', err);
        showError('Could not reach the analysis service. Check your connection and try again.');
    } finally {
        clearInterval(msgInterval);
        loadingOverlay.classList.remove('visible');
    }
}

// Persist the audit so growth becomes measurable on the next run.
// Storage problems must never invalidate a report that is already on screen.
async function storeAudit(userId, validation, result) {
    if (!supabaseClient || result.overallScore === null) return;
    try {
        const { data: link, error: linkError } = await supabaseClient
            .from('social_links')
            .upsert(
                { user_id: userId, platform_name: validation.platform, handle_url: validation.username },
                { onConflict: 'user_id,platform_name,handle_url' }
            )
            .select('id')
            .single();

        if (linkError) throw linkError;
        if (!link) return;

        // The id comes back because a download has to be recorded against a
        // real audit row — the limit is counted from those records, so a
        // placeholder id would mean the count never rises and the limit never
        // bites.
        const { data: audit, error: auditError } = await supabaseClient.from('audits').upsert({
            user_id: userId,
            social_link_id: link.id,
            health_score: result.overallScore,
            raw_data: { metrics: result.metrics, coverage: result.coverage, dataSource: result.dataSource },
            updated_at: new Date().toISOString()
        }, { onConflict: 'social_link_id' })
            .select('id')
            .single();

        if (auditError) throw auditError;
        return audit ? audit.id : null;
    } catch (err) {
        console.warn('Audit stored on screen but not in the database:', err.message);
    }
}

function showError(message) {
    const formError = document.getElementById('formError');
    formError.textContent = message;
    formError.classList.add('visible');
}

// ── Dashboard Rendering ──
const DATA_SOURCE_LABELS = {
    instagram_graph: 'Instagram Graph API (official)',
    youtube_data_api: 'YouTube Data API v3 (official)',
    rapidapi_instagram: 'Instagram public data (third-party provider)',
    rapidapi_tiktok: 'TikTok public data (third-party provider)',
    rapidapi_facebook: 'Facebook Page public data (third-party provider)'
};

function renderDashboard(result, validation, auditId) {
    const dashboard = document.getElementById('dashboard');
    const profile = result.profile || {};
    const handle = profile.username || validation.username;

    // Track current audit for downloads. auditId is the real row id from
    // storeAudit, or null when the audit could not be stored (no score to save,
    // or the write failed) — trackDownload checks for that rather than sending
    // a made-up id into a UUID foreign key.
    currentAudit = {
        platform: validation.platform,
        username: handle,
        auditId: auditId || null
    };

    // Add premium-locked banner if applicable
    if (result.premiumLocked) {
        const banner = document.createElement('div');
        banner.className = 'premium-locked-banner';
        banner.innerHTML = '🔒 Some metrics are locked. <a href="#" onclick="document.getElementById(\'checkoutModal\').style.display=\'flex\'; return false;">Upgrade to Premium</a> to see them all.';
        dashboard.prepend(banner);
    }

    // Links are rebuilt from a trusted template — raw input never reaches href.
    const safeUrl = typeof profile.url === 'string' && /^https:\/\//i.test(profile.url)
        ? profile.url
        : validation.profileUrl;

    document.getElementById('profileAvatar').textContent = validation.platformIcon;

    const profileNameEl = document.getElementById('profileName');
    profileNameEl.textContent = profile.name ? `${profile.name} (@${handle})` : `@${handle}`;
    profileNameEl.href = safeUrl;

    document.getElementById('profilePlatform').textContent =
        `${validation.platformName} • ${formatNumber(profile.followers)} followers • ${formatNumber(profile.postCount)} posts`;

    const profileUrlEl = document.getElementById('profileUrl');
    profileUrlEl.textContent = `@${handle}`;
    profileUrlEl.href = safeUrl;

    // Overall score — null when nothing could be measured
    const overallScore = result.overallScore;
    const overallColor = getScoreColor(overallScore);
    const circumference = 2 * Math.PI * 15.9155;
    const ringFill = document.getElementById('overallRingFill');
    ringFill.style.stroke = overallColor;
    ringFill.style.strokeDasharray = circumference;
    setTimeout(() => {
        ringFill.style.strokeDashoffset = overallScore === null
            ? circumference
            : circumference - (overallScore / 100) * circumference;
    }, 100);

    document.getElementById('overallScoreValue').textContent = overallScore === null ? '—' : overallScore;
    document.getElementById('overallScoreValue').style.color = overallColor;
    document.getElementById('overallGrade').textContent = getScoreGrade(overallScore);

    renderPrintMasthead(result, validation, handle);
    renderProvenance(result);
    renderSections(result.sections || []);

    dashboard.classList.add('visible');
    setTimeout(() => dashboard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    setTimeout(() => {
        document.querySelectorAll('.audit-bar-fill').forEach(bar => {
            bar.style.width = bar.dataset.width + '%';
        });
    }, 300);
}

// Where the numbers came from, and how much of the report could be filled.
function renderProvenance(result) {
    let bar = document.getElementById('dataProvenance');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'dataProvenance';
        bar.className = 'data-provenance';
        const grid = document.getElementById('metricsGrid');
        grid.parentNode.insertBefore(bar, grid);
    }

    const source = DATA_SOURCE_LABELS[result.dataSource] || result.dataSource || 'Unknown source';
    const when = result.fetchedAt ? new Date(result.fetchedAt).toLocaleString() : 'just now';
    const notes = (result.notes || []).map(n => `<li>${escapeHtml(n)}</li>`).join('');
    const rivals = (result.competitorsCompared || []).map(c => '@' + c).join(', ');

    bar.innerHTML = `
    <div class="provenance-row">
      <span><strong>Source:</strong> ${escapeHtml(source)}</span>
      <span><strong>Sample:</strong> ${escapeHtml(result.sampleSize)} recent posts</span>
      <span><strong>Measured:</strong> ${escapeHtml(result.measuredCount)} of ${escapeHtml(result.totalItems)} report lines (${escapeHtml(result.coverage)}% of the scoring model)</span>
      ${rivals ? `<span><strong>Compared with:</strong> ${escapeHtml(rivals)}</span>` : ''}
      <span><strong>Fetched:</strong> ${escapeHtml(when)}</span>
    </div>
    ${notes ? `<ul class="provenance-notes">${notes}</ul>` : ''}
    <div class="provenance-foot">
      <p class="provenance-note">Locked lines state why they could not be measured — they are never estimated.</p>
      <button type="button" class="btn-link" id="toggleLocked">Hide locked lines</button>
    </div>
  `;

    const toggle = document.getElementById('toggleLocked');
    toggle.addEventListener('click', () => {
        const wrap = document.getElementById('auditSections');
        if (!wrap) return;
        const hidden = wrap.classList.toggle('hide-locked');
        toggle.textContent = hidden ? 'Show locked lines' : 'Hide locked lines';
    });
}

// Printed reports leave the browser, so the page has to say what it is, who it
// is about and when it was measured — the screen gets that from context, paper
// does not.
function renderPrintMasthead(result, validation, handle) {
    const el = document.getElementById('printMasthead');
    if (!el) return;

    const source = DATA_SOURCE_LABELS[result.dataSource] || result.dataSource || 'Unknown source';
    const measured = `${result.measuredCount} of ${result.totalItems} report lines measured (${result.coverage}% of the scoring model)`;

    el.innerHTML = `
    <div class="print-masthead-brand">🐸 LeadFrog — Social Media Health Report</div>
    <div class="print-masthead-sub">
      @${escapeHtml(handle)} · ${escapeHtml(validation.platformName)} ·
      ${escapeHtml(formatNumber(result.profile && result.profile.followers))} followers
    </div>
    <div class="print-masthead-meta">
      <span>Generated ${escapeHtml(new Date().toLocaleString())}</span>
      <span>${escapeHtml(measured)}</span>
      <span>Source: ${escapeHtml(source)}</span>
    </div>
    <div class="print-masthead-foot">
      Prepared by Udaan Creatives &amp; Advisory. Locked lines state why they could not be
      measured — they are never estimated.
    </div>`;
}

// Save as PDF is the browser's own print dialog: no library, no server render,
// and the reader picks paper or PDF.
function printReport() {
    const wrap = document.getElementById('auditSections');
    if (!wrap) return;
    // A printed audit that silently drops the locked lines would misrepresent
    // coverage, so unhide them for the print and put the screen back after.
    const wasHidden = wrap.classList.contains('hide-locked');
    wrap.classList.remove('hide-locked');
    const restore = () => {
        if (wasHidden) wrap.classList.add('hide-locked');
        window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);
    window.print();
    setTimeout(restore, 1000); // Safari/iOS never fire afterprint
}

// ── Report Download with Tier Limits ──
let currentAudit = null;

async function downloadReport() {
    if (!currentAudit) return;
    if (!supabaseClient) {
        alert('Account service unavailable. Try again later.');
        return;
    }

    const { data: sessionData } = await supabaseClient.auth.getSession();
    const session = sessionData && sessionData.session;
    if (!session) {
        // Looked up here, not closed over: the modal reference in the binding
        // block below is scoped to DOMContentLoaded and is not visible from
        // this function.
        document.getElementById('authModal').style.display = 'flex';
        return;
    }

    const userId = session.user.id;
    const downloadBtn = document.getElementById('downloadReportBtn');
    if (downloadBtn) downloadBtn.disabled = true;

    try {
        // Check tier and download limits. The agency sends these PDFs out as
        // its own sales collateral, so it is not metered on them.
        const { data: profile } = await supabaseClient
            .from('profiles')
            .select('tier')
            .eq('id', userId)
            .single();

        const tier = isAgencyAccount(session.user.email) ? 'premium' : (profile?.tier || 'free');
        const limits = { free: 1, basic: 10, premium: null }; // null = unmetered
        const limit = limits[tier];

        if (limit !== null) {
            const now = new Date();
            const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
            const { count } = await supabaseClient
                .from('report_downloads')
                .select('*', { count: 'exact', head: true })
                .eq('user_id', userId)
                .gte('downloaded_at', monthStart);

            if ((count || 0) >= limit) {
                alert(`You've reached your ${limit} download${limit > 1 ? 's' : ''} per month. Upgrade to download more.`);
                return;
            }
        }

        const element = document.getElementById('dashboard');
        const filename = `leadfrog-audit-${currentAudit.platform}-${currentAudit.username}.pdf`;

        if (typeof html2pdf === 'undefined') {
            // Nothing was produced, so nothing is counted against the allowance.
            alert('The PDF builder has not finished loading. Use "Print / Save as PDF" for now, or try again in a moment.');
            return;
        }

        await html2pdf().set({
            margin: 10,
            filename,
            image: { type: 'jpeg', quality: 0.98 },
            html2canvas: { scale: 2, backgroundColor: '#ffffff' },
            jsPDF: { orientation: 'portrait', unit: 'mm', format: 'a4' }
        }).from(element).save();

        await trackDownload(userId, currentAudit.auditId, filename);
    } catch (err) {
        console.error('Download error:', err);
        alert('Could not download report. Try again later.');
    } finally {
        if (downloadBtn) downloadBtn.disabled = false;
    }
}

// The allowance is counted from these rows, so a download that fails to record
// is a download that was free. It is recorded even when there is no audit row to
// point at — an unstored audit still produced a file.
async function trackDownload(userId, auditId, filename) {
    if (!supabaseClient) return;
    try {
        const { error } = await supabaseClient.from('report_downloads').insert({
            user_id: userId,
            audit_id: auditId || null,
            filename
        });
        if (error) throw error;
    } catch (e) {
        console.warn('Download delivered but not recorded against the allowance:', e.message);
    }
}

function renderSections(sections) {

    const grid = document.getElementById('metricsGrid');
    grid.classList.add('audit-mode');
    grid.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'audit-sections';
    wrap.id = 'auditSections';

    sections.forEach((section, index) => {
        const measured = section.items.filter(i => i.status === 'ok').length;
        const el = document.createElement('section');
        el.className = 'audit-section';
        el.dataset.section = section.id;
        el.style.animation = `fade-in-up 0.4s ease-out ${Math.min(index, 8) * 0.05}s both`;

        const head = document.createElement('header');
        head.className = 'audit-section-head';
        head.innerHTML = `
      <span class="audit-section-icon">${SECTION_ICONS[section.id] || '📄'}</span>
      <h3>${index + 1}. ${escapeHtml(section.title)}</h3>
      <span class="audit-section-meta">${measured}/${section.items.length} measured</span>`;
        el.appendChild(head);

        const list = document.createElement('div');
        list.className = 'audit-items';
        section.items.forEach(item => list.appendChild(createItemCard(item)));
        el.appendChild(list);
        wrap.appendChild(el);
    });

    grid.appendChild(wrap);
}

function createItemCard(item) {
    const card = document.createElement('article');
    const isPremiumLocked = item.status !== 'ok' && item.lockLabel === 'Premium feature';
    card.className = 'audit-item ' + (item.status === 'ok' ? 'audit-item--ok' : (isPremiumLocked ? 'audit-item--locked audit-item--premium-locked' : 'audit-item--locked'));
    card.dataset.item = item.key;

    if (item.status !== 'ok') {
        const lockLabel = item.lockLabel || 'Unavailable from public profile';
        card.innerHTML = `
      <div class="audit-item-head">
        <span class="audit-item-label">${escapeHtml(item.label)}</span>
        <span class="audit-item-lock" title="Not measurable from public data">${isPremiumLocked ? '⭐' : '🔒'}</span>
      </div>
      <p class="audit-item-locklabel">${escapeHtml(lockLabel)}</p>
      <p class="audit-item-reason">${escapeHtml(item.reason || 'No data available.')}</p>
      ${item.unlock ? `<p class="audit-item-unlock">${escapeHtml(item.unlock)}</p>` : ''}`;
        return card;
    }

    const hasScore = Number.isFinite(item.score);
    const color = hasScore ? getScoreColor(item.score) : 'var(--text-primary)';

    card.innerHTML = `
    <div class="audit-item-head">
      <span class="audit-item-label">${escapeHtml(item.label)}</span>
      ${hasScore ? `<span class="audit-item-score" style="color:${color}">${item.score}</span>` : ''}
    </div>
    <div class="audit-item-value" style="color:${color}">
      ${escapeHtml(item.value)}${item.unit ? ` <span class="audit-item-unit">${escapeHtml(item.unit)}</span>` : ''}
    </div>
    ${hasScore ? `<div class="audit-bar"><div class="audit-bar-fill" data-width="${item.score}" style="background:linear-gradient(90deg, ${color}, ${color}88);"></div></div>` : ''}
    ${item.detail ? `<p class="audit-item-detail">${escapeHtml(item.detail)}</p>` : ''}
    ${renderExtras(item)}`;

    return card;
}

// Optional payloads the engine attaches to certain items.
function renderExtras(item) {
    let html = '';

    if (Array.isArray(item.checks)) {
        html += `<div class="audit-chips">${item.checks.map(c =>
            `<span class="chip ${c.pass ? 'chip--pass' : 'chip--fail'}">${c.pass ? '✅' : '❌'} ${escapeHtml(c.label)}</span>`
        ).join('')}</div>`;
    }

    if (Array.isArray(item.ranking)) {
        html += `<div class="audit-rows">${item.ranking.map(r =>
            `<div class="audit-row"><span>${escapeHtml(r.type)} (${escapeHtml(r.count)})</span><span>${escapeHtml(formatNumber(r.avg))} avg</span></div>`
        ).join('')}</div>`;
    }

    if (Array.isArray(item.windows)) {
        html += `<div class="audit-rows">${item.windows.map(w =>
            `<div class="audit-row"><span>${escapeHtml(w.window)}</span><span>${escapeHtml(formatNumber(w.avg))} avg • ${escapeHtml(w.count)} posts</span></div>`
        ).join('')}</div>`;
    }

    if (Array.isArray(item.topics)) {
        html += `<div class="audit-rows">${item.topics.map(t =>
            `<div class="audit-row"><span>${escapeHtml(t.word)} (${escapeHtml(t.count)})</span><span>${escapeHtml(formatNumber(t.avg))} avg</span></div>`
        ).join('')}</div>`;
    }

    if (Array.isArray(item.list) && item.list.length) {
        html += `<ul class="audit-list">${item.list.map(entry => {
            if (typeof entry === 'string') return `<li>${escapeHtml(entry)}</li>`;
            if (entry.action) return `<li><strong>${escapeHtml(entry.metric || '')}</strong> ${escapeHtml(entry.action)}</li>`;
            if (entry.label) return `<li><strong>${escapeHtml(entry.label)}</strong>${Number.isFinite(entry.score) ? ` (${entry.score})` : ''}${entry.detail ? ` — ${escapeHtml(entry.detail)}` : ''}</li>`;
            return `<li>${escapeHtml(JSON.stringify(entry))}</li>`;
        }).join('')}</ul>`;
    }

    if (item.permalink && /^https:\/\//i.test(item.permalink)) {
        html += `<a class="audit-link" href="${escapeHtml(item.permalink)}" target="_blank" rel="noopener noreferrer">Open post →</a>`;
    }

    return html;
}

function resetAnalyzer() {
    const dashboard = document.getElementById('dashboard');
    dashboard.classList.remove('visible');
    document.getElementById('profileUrlInput').value = '';
    document.getElementById('analyzer').scrollIntoView({ behavior: 'smooth' });
}

// ── Contact Form ──
async function submitContact(event) {
    event.preventDefault();

    const name = document.getElementById('contactName').value.trim();
    const email = document.getElementById('contactEmail').value.trim();
    const phone = document.getElementById('contactPhone').value.trim();
    const message = document.getElementById('contactMessage').value.trim();
    const successEl = document.getElementById('contactSuccess');
    const submitBtn = document.getElementById('contactSubmitBtn');

    if (!name || !email || !phone || !message) return;

    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';

    try {
        if (supabaseClient) {
            await supabaseClient.from('feedback').insert({ name, email, phone, message });
        } else {
            await new Promise(r => setTimeout(r, 1000));
        }

        // Send seamlessly to Netlify Forms for guaranteed Email alert
        const formData = new FormData(document.getElementById('contactForm'));
        fetch('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(formData).toString()
        }).catch(err => console.warn("Netlify form silent submission failed:", err));

        successEl.classList.add('visible');
        document.getElementById('contactForm').reset();
    } catch (err) {
        console.error('Contact form error:', err);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Message →';
    }
}


// ── Navigation & Event Binding ──
document.addEventListener('DOMContentLoaded', () => {
    console.log('LeadFrog app.js initialized');

    // ── Bind Analyze Button ──
    const analyzeBtn = document.getElementById('analyzeBtn');
    if (analyzeBtn) {
        analyzeBtn.addEventListener('click', () => analyzeProfile());
    }

    // ── Bind Platform Selection ──
    const platformBtns = document.querySelectorAll('.platform-btn');
    platformBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            platformBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Auto update placeholder based on platform
            const platform = btn.getAttribute('data-platform');
            const input = document.getElementById('profileUrlInput');
            if (platform === 'instagram') input.placeholder = 'Paste Instagram Profile URL...';
            else if (platform === 'facebook') input.placeholder = 'Paste Facebook Page URL...';
            else if (platform === 'tiktok') input.placeholder = 'Paste TikTok Profile URL...';
        });
    });

    // ── Auth Modal Logic ──
    const authModal = document.getElementById('authModal');
    const closeAuthModal = document.getElementById('closeAuthModal');
    const authForm = document.getElementById('authForm');
    const authEmail = document.getElementById('authEmail');
    const authPassword = document.getElementById('authPassword');
    const authSubmitBtn = document.getElementById('authSubmitBtn');
    const authMessage = document.getElementById('authMessage');
    const authToggleLink = document.getElementById('authToggleLink');
    const authToggleText = document.getElementById('authToggleText');
    const authTitle = document.getElementById('authTitle');

    let isSignUp = false;

    if (closeAuthModal) closeAuthModal.addEventListener('click', () => authModal.style.display = 'none');

    // Bind Navbar Login Button — it doubles as Sign Out once a session exists,
    // otherwise a signed-in user has no way back out.
    const navLoginBtn = document.getElementById('navLoginBtn');
    if (navLoginBtn) {
        navLoginBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            if (currentSession && supabaseClient) {
                await supabaseClient.auth.signOut();
                return;
            }
            authModal.style.display = 'flex';
        });
    }

    function syncAuthUi(session) {
        currentSession = session || null;
        if (!navLoginBtn) return;
        navLoginBtn.textContent = currentSession
            ? `Sign Out (${currentSession.user.email || 'account'})`
            : 'Sign In';
    }

    if (supabaseClient) {
        supabaseClient.auth.getSession().then(({ data }) => syncAuthUi(data && data.session));
        // Fires after the Google redirect lands back on the site, so the modal
        // closes and the nav updates without a manual refresh.
        supabaseClient.auth.onAuthStateChange((_event, session) => {
            syncAuthUi(session);
            if (session) authModal.style.display = 'none';
        });
    }

    // ── Google sign-in ──
    // Supabase handles the OAuth round trip; the provider must be enabled in
    // Supabase → Authentication → Providers → Google, with this site's URL in
    // the redirect allow-list.
    //
    // signInWithOAuth does not check whether the provider is actually enabled.
    // It builds the authorize URL and navigates there, so when the provider is
    // off the visitor is thrown off the site onto a raw Supabase error page —
    //
    //     {"code":404,"error_code":"validation_failed",
    //      "msg":"Unsupported provider: provider is not enabled"}
    //
    // — with no way back except the back button, and nothing on our side to
    // catch it, because by then the page is gone. Asking /auth/v1/settings
    // first costs one small request and keeps that failure inside the modal,
    // next to the email form that does work.
    const googleSignInBtn = document.getElementById('googleSignInBtn');
    if (googleSignInBtn) {
        googleSignInBtn.addEventListener('click', async () => {
            if (!supabaseClient) {
                authMessage.textContent = 'Account service is unavailable right now.';
                authMessage.style.color = '#ef4444';
                return;
            }
            googleSignInBtn.disabled = true;
            try {
                if (!(await googleProviderEnabled())) {
                    authMessage.textContent = 'Google sign-in is not available yet — please use email below.';
                    authMessage.style.color = '#ef4444';
                    googleSignInBtn.disabled = false;
                    return;
                }
                const { error } = await supabaseClient.auth.signInWithOAuth({
                    provider: 'google',
                    options: { redirectTo: window.location.origin + window.location.pathname }
                });
                if (error) throw error;
                // The browser is navigating to Google at this point.
            } catch (err) {
                console.error(err);
                authMessage.textContent = 'Google sign-in failed: ' + err.message;
                authMessage.style.color = '#ef4444';
                googleSignInBtn.disabled = false;
            }
        });
    }

    if (authToggleLink) {
        authToggleLink.addEventListener('click', (e) => {
            e.preventDefault();
            isSignUp = !isSignUp;
            authTitle.textContent = isSignUp ? 'Create Account' : 'Log In';
            authSubmitBtn.textContent = isSignUp ? 'Sign Up' : 'Login';
            authToggleText.textContent = isSignUp ? 'Already have an account?' : "Don't have an account?";
            authToggleLink.textContent = isSignUp ? 'Log In' : 'Sign Up';
            authMessage.textContent = '';
        });
    }

    if (authForm) {
        authForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = authEmail.value.trim();
            const password = authPassword.value;
            if (!email || !password) return;

            authSubmitBtn.disabled = true;
            authSubmitBtn.textContent = 'Processing...';
            try {
                let error;
                if (isSignUp) {
                    const res = await supabaseClient.auth.signUp({
                        email,
                        password,
                        options: { emailRedirectTo: window.location.origin }
                    });
                    error = res.error;
                    if (!error) {
                        if (res.data.session) {
                            // Email confirmation is OFF globally -> Auto login success
                            authModal.style.display = 'none';
                            analyzeProfile();
                        } else {
                            // Email confirmation is ON globally -> verification needed
                            authMessage.textContent = '✅ Success! Please check your email to verify.';
                            authMessage.style.color = 'var(--accent-green)';
                        }
                    }
                } else {
                    const res = await supabaseClient.auth.signInWithPassword({ email, password });
                    error = res.error;
                    if (!error) {
                        authModal.style.display = 'none';
                        analyzeProfile(); // Auto-start the scan once logged in
                    }
                }

                if (error) throw error;
            } catch (err) {
                console.error(err);
                authMessage.textContent = 'Error: ' + err.message;
                authMessage.style.color = '#ef4444';
            } finally {
                authSubmitBtn.disabled = false;
                authSubmitBtn.textContent = isSignUp ? 'Sign Up' : 'Login';
            }
        });
    }

    // ── Checkout Modal (Fonepay) Logic ──
    const checkoutModal = document.getElementById('checkoutModal');
    const closeCheckoutModal = document.getElementById('closeCheckoutModal');
    const checkoutForm = document.getElementById('checkoutForm');
    const checkoutMessage = document.getElementById('checkoutMessage');
    const checkoutSubmitBtn = document.getElementById('checkoutSubmitBtn');
    let currentCheckoutTier = 'basic';

    if (closeCheckoutModal) closeCheckoutModal.addEventListener('click', () => checkoutModal.style.display = 'none');

    document.querySelectorAll('.checkout-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            if (!supabaseClient) return showError('Database is disconnected.');

            // Check if logged in before letting them checkout
            supabaseClient.auth.getSession().then(({ data }) => {
                if (!data.session) {
                    authModal.style.display = 'flex';
                } else {
                    currentCheckoutTier = btn.getAttribute('data-tier');
                    document.getElementById('checkoutTierName').textContent = currentCheckoutTier.charAt(0).toUpperCase() + currentCheckoutTier.slice(1);
                    document.getElementById('checkoutPrice').textContent = currentCheckoutTier === 'premium' ? 'NPR 1000' : 'NPR 500';
                    checkoutMessage.textContent = '';
                    checkoutModal.style.display = 'flex';
                }
            });
        });
    });

    if (checkoutForm) {
        checkoutForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const txId = document.getElementById('transactionId').value.trim();
            if (!txId) return;

            checkoutSubmitBtn.disabled = true;
            checkoutSubmitBtn.textContent = 'Submitting...';
            try {
                const { data: sessionData } = await supabaseClient.auth.getSession();
                const userId = sessionData.session.user.id;

                const { error } = await supabaseClient.from('pending_payments').insert({
                    user_id: userId,
                    target_tier: currentCheckoutTier,
                    transaction_id: txId
                });

                if (error) throw error;

                checkoutMessage.textContent = '✅ Payment submitted for verification! Your tier will upgrade shortly.';
                checkoutMessage.style.color = 'var(--accent-green)';
                document.getElementById('transactionId').value = '';
                setTimeout(() => checkoutModal.style.display = 'none', 3000);
            } catch (err) {
                console.error(err);
                checkoutMessage.textContent = 'Error: ' + err.message;
                checkoutMessage.style.color = '#ef4444';
            } finally {
                checkoutSubmitBtn.disabled = false;
                checkoutSubmitBtn.textContent = 'Verify Payment';
            }
        });
    }

    // ── Bind Print / Save as PDF ──
    const printReportBtn = document.getElementById('printReportBtn');
    if (printReportBtn) {
        printReportBtn.addEventListener('click', () => printReport());
    }

    // ── Bind Download Report ──
    const downloadReportBtn = document.getElementById('downloadReportBtn');
    if (downloadReportBtn) {
        downloadReportBtn.addEventListener('click', () => downloadReport());

        // Fetched from jsDelivr, not cdnjs: the Content-Security-Policy in
        // netlify.toml allows jsdelivr and nothing else for scripts, so a cdnjs
        // URL is silently blocked in production and the button never works.
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.1/dist/html2pdf.bundle.min.js';
        script.onerror = () => console.warn('html2pdf failed to load — the download button will fall back to a message.');
        document.head.appendChild(script);
    }

    // ── Bind Reset Button ──
    const resetBtn = document.getElementById('resetBtn');
    if (resetBtn) {
        resetBtn.addEventListener('click', () => resetAnalyzer());
    }

    // ── Bind Contact Form ──
    const contactForm = document.getElementById('contactForm');
    if (contactForm) {
        contactForm.addEventListener('submit', (e) => submitContact(e));
    }


    // ── Mobile toggle ──
    const mobileToggle = document.getElementById('mobileToggle');
    const navLinks = document.getElementById('navLinks');

    if (mobileToggle && navLinks) {
        mobileToggle.addEventListener('click', () => {
            navLinks.classList.toggle('active');
            const spans = mobileToggle.querySelectorAll('span');
            if (navLinks.classList.contains('active')) {
                spans[0].style.transform = 'rotate(45deg) translate(5px, 5px)';
                spans[1].style.opacity = '0';
                spans[2].style.transform = 'rotate(-45deg) translate(5px, -5px)';
            } else {
                spans[0].style.transform = '';
                spans[1].style.opacity = '';
                spans[2].style.transform = '';
            }
        });

        // Close mobile nav on link click
        navLinks.querySelectorAll('a').forEach(link => {
            link.addEventListener('click', () => {
                navLinks.classList.remove('active');
                const spans = mobileToggle.querySelectorAll('span');
                spans.forEach(s => { s.style.transform = ''; s.style.opacity = ''; });
            });
        });
    }

    // Scroll effects for navbar
    const navbar = document.getElementById('navbar');
    if (navbar) {
        window.addEventListener('scroll', () => {
            if (window.scrollY > 50) {
                navbar.classList.add('scrolled');
            } else {
                navbar.classList.remove('scrolled');
            }
        });
    }

    // Intersection Observer for scroll animations
    const animatedElements = document.querySelectorAll('.animate-on-scroll');
    if (animatedElements.length > 0) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('in-view');
                    observer.unobserve(entry.target);
                }
            });
        }, { threshold: 0.05, rootMargin: '0px 0px 0px 0px' });

        animatedElements.forEach(el => observer.observe(el));
    }

    // Enter key support for analyzer
    const urlInput = document.getElementById('profileUrlInput');
    if (urlInput) {
        urlInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                analyzeProfile();
            }
        });
    }
});
