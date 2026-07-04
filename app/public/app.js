/* Wisdom OS SPA — hash-routed, no framework. */
'use strict';

const app = document.getElementById('app');
let me = null;

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const md = (s) => marked.parse(String(s ?? ''), { breaks: true });

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  // 401 → bounce to login, except for auth endpoints and the router's own
  // /me probe (redirecting there would cancel navigation to #/register).
  if (res.status === 401 && !path.startsWith('/auth') && path !== '/me') {
    location.hash = '#/login';
    throw new Error('not_authenticated');
  }
  if (res.status === 401 && path === '/me') throw new Error('not_authenticated');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// POST to an SSE endpoint and dispatch events to handlers.
// Server events: session | delta | done | error.
async function apiStream(path, body, handlers) {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) location.hash = '#/login';
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const event = frame.match(/^event: (.+)$/m)?.[1];
      const data = frame.match(/^data: (.+)$/m)?.[1];
      if (event && data) handlers[event]?.(JSON.parse(data));
    }
  }
}

// While streaming, hide artifact markup: completed blocks become a note; an
// unclosed <artifact tag truncates the visible text with a "building…" hint.
function displayStream(acc) {
  let s = acc.replace(/<artifact[\s\S]*?<\/artifact>/g, '*[Artifact created — see artifact panel]*');
  const open = s.indexOf('<artifact');
  if (open >= 0) s = s.slice(0, open) + '\n\n*⏳ Building the artifact…*';
  return s;
}

// Animated wait indicator: flipping hourglass + rotating status phrases + elapsed
// seconds. Coach calls take 15-40s; without this the wait reads as a hang.
function startThinking(el, phrases) {
  let i = 0;
  let secs = 0;
  const render = () => {
    el.innerHTML = `<span class="hourglass">⏳</span> ${esc(phrases[i % phrases.length])} <span class="elapsed">${secs}s</span>`;
  };
  el.style.display = '';
  render();
  const timer = setInterval(() => {
    secs += 1;
    if (secs % 5 === 0) i += 1;
    render();
  }, 1000);
  return () => { clearInterval(timer); el.style.display = 'none'; el.innerHTML = ''; };
}

const COACH_PHRASES = [
  'Classifying your situation…', 'Reading the emotional signal…',
  'Choosing the smallest useful framework…', 'Challenging the premise…',
  'Writing the first response…', 'Still thinking — deep replies take up to a minute…',
];
const REPLY_PHRASES = [
  'Coach is thinking…', 'Pressure-testing the premise…', 'Asking "and then what?"…',
  'Updating the artifact…', 'Still thinking — almost there…',
];

const FRAMEWORK_NAMES = {
  'system-one-system-two': 'System 1/2 Checkpoint', 'mece': 'MECE', 'issue-trees': 'Issue Tree',
  'pyramid-principle': 'Pyramid Principle', 'two-by-two': '2×2 Matrix',
  'second-order-thinking': 'Second-Order', 'inversion': 'Inversion',
  'pre-mortem': 'Pre-Mortem', 'five-whys': 'Five Whys', 'decision-ledger': 'Decision Ledger',
};
const fwName = (slug) => FRAMEWORK_NAMES[slug] || slug;

function badges(c) {
  if (!c) return '';
  return `
    ${c.signal ? `<span class="badge signal-${esc(c.signal)}">${esc(c.signal)}</span>` : ''}
    ${c.category ? `<span class="badge">${esc(c.category)}</span>` : ''}
    ${c.stakes ? `<span class="badge stakes-${esc(c.stakes)}">${esc(c.stakes)} stakes</span>` : ''}
    ${(c.frameworks || []).map((f) => `<span class="badge">${esc(fwName(f))}</span>`).join('')}`;
}

// ---------- shell ----------
function shell(content, active) {
  const links = [
    ['#/', 'New Decision'], ['#/sessions', 'Sessions'], ['#/ledger', 'Ledger'],
    ['#/reviews', 'Reviews'], ['#/calibration', 'Calibration'], ['#/learn', 'Learn'], ['#/settings', 'Settings'],
  ];
  app.innerHTML = `
    <div class="topbar">
      <span class="brand">Wisdom OS</span>
      <nav>${links.map(([h, t]) => `<a href="${h}" class="${active === h ? 'active' : ''}">${t}</a>`).join('')}</nav>
      <button class="pause-btn" onclick="openPause()">⏸ Pause</button>
    </div>
    <main>${content}</main>`;
}

// ---------- auth views ----------
function renderAuth(mode) {
  const isReg = mode === 'register';
  app.innerHTML = `
    <main class="auth-wrap">
      <h1 class="center">Wisdom OS</h1>
      <p class="sub center">A beforeToolUse hook for your brain.</p>
      <div class="card">
        <h2>${isReg ? 'Register (invite only)' : 'Sign in'}</h2>
        <form id="auth-form">
          ${isReg ? `<label>Invite code</label><input type="text" name="inviteCode" required>
          <label>Name</label><input type="text" name="name" required>` : ''}
          <label>Email</label><input type="email" name="email" required>
          <label>Password${isReg ? ' (min 8 chars)' : ''}</label><input type="password" name="password" required minlength="${isReg ? 8 : 1}">
          <div class="error" id="auth-error"></div>
          <button class="btn" type="submit">${isReg ? 'Create account' : 'Sign in'}</button>
        </form>
        <p style="margin-top:.8rem">${isReg
          ? 'Have an account? <a href="#/login">Sign in</a>'
          : 'Have an invite code? <a href="#/register">Register</a>'} · <a href="#/learn">Browse the frameworks</a></p>
      </div>
    </main>`;
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      me = await api(`/auth/${isReg ? 'register' : 'login'}`, { method: 'POST', body });
      location.hash = '#/';
    } catch (err) {
      document.getElementById('auth-error').textContent = err.message.replace(/_/g, ' ');
    }
  };
}

// ---------- home ----------
async function renderHome() {
  const reviews = await api('/reviews').catch(() => []);
  shell(`
    <h1>What are you deciding / stuck on?</h1>
    <p class="sub">One honest sentence is enough. The coach will classify it, pick the smallest useful framework, and challenge the premise.</p>
    <div class="card big-input">
      <textarea id="decision-input" placeholder="e.g. I'm sure we should rewrite the backend next sprint — help me plan it faster."></textarea>
      <button class="btn" id="start-btn">Think it through</button>
    </div>
    ${reviews.length ? `
    <div class="card">
      <h2>⏰ Due for review (${reviews.length})</h2>
      ${reviews.map((r) => `
        <div class="list-row">
          <div><div class="title">${esc(r.title)}</div>
          <div class="meta">review was due ${esc(r.review_date)} · confidence ${r.confidence ?? '—'}%</div></div>
          <a class="btn small" href="#/ledger/${r.id}/reflect">Reflect</a>
        </div>`).join('')}
    </div>` : ''}
  `, '#/');
  document.getElementById('start-btn').onclick = () => {
    const input = document.getElementById('decision-input').value.trim();
    if (!input) return;
    streamNewSession(input, 'coach');
  };
}

// Start a session and stream the first coach reply live into a session-shaped
// view. On completion, navigates to the full session (artifacts included).
function streamNewSession(input, kind) {
  shell(`
    <div class="sub" id="live-badges"></div>
    <div class="session-grid">
      <div>
        <div class="chat" id="chat">
          <div class="msg user">${md(input)}</div>
          <div class="msg assistant" id="live-msg"><p class="thinking" id="live-status"></p></div>
        </div>
      </div>
      <div class="artifact-panel">
        <div class="card"><p class="sub">The artifact will appear here as the session converges.</p></div>
      </div>
    </div>`, '#/sessions');

  const msgEl = document.getElementById('live-msg');
  let stop = startThinking(document.getElementById('live-status'), COACH_PHRASES);
  let sessionId = null;
  let acc = '';
  let streamError = null;

  apiStream('/sessions', { input, kind }, {
    session: (s) => {
      sessionId = s.id;
      document.getElementById('live-badges').innerHTML = badges(s.classification);
    },
    delta: (d) => {
      if (stop) { stop(); stop = null; }
      acc += d.t;
      msgEl.innerHTML = md(displayStream(acc));
    },
    error: (e) => { streamError = e.error; },
  }).then(() => {
    if (streamError) throw new Error(streamError);
    if (!sessionId) throw new Error('no_session_created');
    location.hash = `#/session/${sessionId}`;
  }).catch((err) => {
    if (stop) stop();
    alert(`Coach error: ${err.message}`);
    location.hash = sessionId ? `#/session/${sessionId}` : '#/';
    if (location.hash === '#/') route();
  });
}

// ---------- sessions list ----------
async function renderSessions() {
  const sessions = await api('/sessions');
  shell(`
    <h1>Sessions</h1>
    <div class="card">
      ${sessions.length ? sessions.map((s) => `
        <div class="list-row">
          <div><div class="title">${esc((s.input || '').slice(0, 90))}${(s.input || '').length > 90 ? '…' : ''}</div>
          <div class="meta">${badges(s.classification)} ${esc(s.created_at)} ${s.kind === 'pause' ? '· ⏸ pause' : ''}</div></div>
          <a class="btn small secondary" href="#/session/${s.id}">Open</a>
        </div>`).join('') : '<p class="sub">No sessions yet.</p>'}
    </div>`, '#/sessions');
}

// ---------- session (chat + artifacts) ----------
async function renderSession(id) {
  const s = await api(`/sessions/${id}`);
  shell(`
    <div class="sub">${badges(s.classification)}</div>
    <div class="session-grid">
      <div>
        <div class="chat" id="chat">
          ${s.messages.map((m) => `<div class="msg ${m.role}">${md(m.content)}</div>`).join('')}
        </div>
        <div class="chat-input">
          <textarea id="chat-text" placeholder="Reply…"></textarea>
          <button class="btn" id="chat-send">Send</button>
        </div>
        <div style="margin-top:.8rem; display:flex; gap:.5rem; flex-wrap:wrap">
          <button class="btn secondary small" id="ledger-btn">📒 Log to decision ledger</button>
        </div>
      </div>
      <div class="artifact-panel" id="artifacts">
        ${s.artifacts.length ? s.artifacts.map(artifactCard).join('') : '<div class="card"><p class="sub">The artifact will appear here as the session converges.</p></div>'}
      </div>
    </div>`, '#/sessions');

  const send = async () => {
    const text = document.getElementById('chat-text').value.trim();
    if (!text) return;
    const chat = document.getElementById('chat');
    chat.insertAdjacentHTML('beforeend', `<div class="msg user">${md(text)}</div>`);
    document.getElementById('chat-text').value = '';
    document.getElementById('chat-send').disabled = true;

    const bubble = document.createElement('div');
    bubble.className = 'msg assistant';
    bubble.innerHTML = '<p class="thinking"></p>';
    chat.appendChild(bubble);
    let stop = startThinking(bubble.firstChild, REPLY_PHRASES);
    bubble.scrollIntoView({ behavior: 'smooth' });

    let acc = '';
    let streamError = null;
    try {
      await apiStream(`/sessions/${id}/messages`, { content: text }, {
        delta: (d) => {
          if (stop) { stop(); stop = null; }
          acc += d.t;
          bubble.innerHTML = md(displayStream(acc));
        },
        done: (r) => {
          bubble.innerHTML = md(r.message.content);
          if (r.artifacts.length) {
            const panel = document.getElementById('artifacts');
            if (panel.querySelector('.sub')) panel.innerHTML = '';
            r.artifacts.forEach((a) => panel.insertAdjacentHTML('beforeend', artifactCard(a)));
          }
        },
        error: (e) => { streamError = e.error; },
      });
      if (streamError) throw new Error(streamError);
    } catch (err) {
      bubble.remove();
      alert(`Coach error: ${err.message}`);
    }
    if (stop) stop();
    document.getElementById('chat-send').disabled = false;
    chat.lastElementChild?.scrollIntoView({ behavior: 'smooth' });
  };
  document.getElementById('chat-send').onclick = send;
  document.getElementById('chat-text').onkeydown = (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
  };
  document.getElementById('ledger-btn').onclick = () => openLedgerDraft(id);
}

function artifactCard(a) {
  return `
    <div class="card artifact" id="artifact-${a.id}" data-title="${esc(a.title)}">
      <span class="badge">${esc(a.type)}</span><strong>${esc(a.title)}</strong>
      <div class="md" id="artifact-md-${a.id}">${md(a.content)}</div>
      <textarea class="editing" id="artifact-edit-${a.id}" style="display:none">${esc(a.content)}</textarea>
      <div class="artifact-actions">
        <button class="btn small secondary" onclick="toggleEdit(${a.id})" id="artifact-editbtn-${a.id}">Edit</button>
        <a class="btn small secondary" href="/api/artifacts/${a.id}/export">Export .md</a>
      </div>
    </div>`;
}

window.toggleEdit = async (id) => {
  const mdEl = document.getElementById(`artifact-md-${id}`);
  const ta = document.getElementById(`artifact-edit-${id}`);
  const btn = document.getElementById(`artifact-editbtn-${id}`);
  if (ta.style.display === 'none') {
    ta.style.display = ''; mdEl.style.display = 'none'; btn.textContent = 'Save';
  } else {
    const content = ta.value;
    const title = document.getElementById(`artifact-${id}`).dataset.title;
    await api(`/artifacts/${id}`, { method: 'PUT', body: { title, content } });
    mdEl.innerHTML = md(content);
    ta.style.display = 'none'; mdEl.style.display = ''; btn.textContent = 'Edit';
  }
};

// ---------- ledger draft & form ----------
async function openLedgerDraft(sessionId) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `<div class="panel"><p class="thinking" id="draft-status"></p></div>`;
  document.body.appendChild(overlay);
  startThinking(overlay.querySelector('#draft-status'), [
    'Re-reading the conversation…', 'Drafting fields for your review…',
    'You confirm every field before anything is saved…',
  ]);
  try {
    const draft = await api(`/sessions/${sessionId}/ledger-draft`, { method: 'POST' });
    overlay.remove();
    sessionStorage.setItem('ledger-draft', JSON.stringify({ ...draft, session_id: Number(sessionId) }));
    location.hash = '#/ledger/new';
  } catch (err) { overlay.remove(); alert(`Draft error: ${err.message}`); }
}

function renderLedgerForm(existing) {
  const d = existing || JSON.parse(sessionStorage.getItem('ledger-draft') || '{}');
  const val = (k, fb = '') => esc(d[k] ?? fb);
  shell(`
    <h1>${existing ? 'Edit ledger entry' : 'New ledger entry'}</h1>
    <p class="sub">You are the author — the coach only drafted. Review every field before saving.</p>
    <div class="card">
      <form id="ledger-form" class="form-grid">
        <div class="full"><label>Title</label><input type="text" name="title" value="${val('title')}" required></div>
        <div><label>Domain</label><input type="text" name="domain" value="${val('domain')}" placeholder="career / money / product…"></div>
        <div><label>Review date</label><input type="date" name="review_date" value="${val('review_date')}" required></div>
        <div><label>Stakes</label><select name="stakes">
          ${['low', 'medium', 'high'].map((o) => `<option ${d.stakes === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
        <div><label>Reversibility</label><select name="reversibility">
          ${['reversible', 'partially', 'irreversible'].map((o) => `<option ${d.reversibility === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
        <div><label>Time horizon</label><input type="text" name="time_horizon" value="${val('time_horizon')}"></div>
        <div><label>Confidence this is right (%)</label><input type="number" name="confidence" min="0" max="100" value="${val('confidence', 60)}"></div>
        <div class="full"><label>Decision</label><textarea name="decision">${val('decision')}</textarea></div>
        <div class="full"><label>Context</label><textarea name="context">${val('context')}</textarea></div>
        <div class="full"><label>Options considered</label><textarea name="options">${val('options')}</textarea></div>
        <div class="full"><label>Assumptions</label><textarea name="assumptions">${val('assumptions')}</textarea></div>
        <div class="full"><label>Risks</label><textarea name="risks">${val('risks')}</textarea></div>
        <div class="full"><label>Second-order consequences</label><textarea name="second_order">${val('second_order')}</textarea></div>
        <div class="full"><label>Pre-mortem</label><textarea name="premortem">${val('premortem')}</textarea></div>
        <div class="full"><button class="btn" type="submit">Save to ledger</button></div>
      </form>
    </div>`, '#/ledger');
  document.getElementById('ledger-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.frameworks = d.frameworks || [];
    body.confidence = Number(body.confidence);
    if (existing) await api(`/ledger/${existing.id}`, { method: 'PUT', body });
    else { body.session_id = d.session_id ?? null; await api('/ledger', { method: 'POST', body }); }
    sessionStorage.removeItem('ledger-draft');
    location.hash = '#/ledger';
  };
}

// ---------- ledger list & detail ----------
async function renderLedger() {
  const entries = await api('/ledger');
  shell(`
    <h1>Decision Ledger</h1>
    <p class="sub">Judgment compounds when outcomes are reviewed. ${entries.filter((e) => e.status === 'open').length} open · ${entries.filter((e) => e.status === 'reviewed').length} reviewed.</p>
    <div style="margin-bottom:.8rem"><a class="btn secondary small" href="#/ledger/new">+ Manual entry</a></div>
    <div class="card">
      ${entries.length ? entries.map((r) => `
        <div class="list-row">
          <div>
            <div class="title">${esc(r.title)}</div>
            <div class="meta">
              <span class="badge status-${esc(r.status)}">${esc(r.status)}</span>
              ${r.outcome_rating ? `<span class="badge rating-${esc(r.outcome_rating)}">${esc(r.outcome_rating).replace('_', ' ')}</span>` : ''}
              review ${esc(r.review_date || '—')} · confidence ${r.confidence ?? '—'}%
            </div>
          </div>
          <a class="btn small secondary" href="#/ledger/${r.id}">Open</a>
        </div>`).join('') : '<p class="sub">Nothing logged yet. End a session with "Log to decision ledger".</p>'}
    </div>`, '#/ledger');
}

async function renderLedgerEntry(id) {
  const r = await api(`/ledger/${id}`);
  const row = (label, v) => v ? `<h2>${label}</h2><div class="md-page">${md(v)}</div>` : '';
  shell(`
    <h1>${esc(r.title)}</h1>
    <p class="sub">
      <span class="badge status-${esc(r.status)}">${esc(r.status)}</span>
      ${r.outcome_rating ? `<span class="badge rating-${esc(r.outcome_rating)}">${esc(r.outcome_rating).replace('_', ' ')}</span>` : ''}
      ${(r.frameworks || []).map((f) => `<span class="badge">${esc(fwName(f))}</span>`).join('')}
      ${esc(r.domain || '')} · stakes: ${esc(r.stakes || '—')} · ${esc(r.reversibility || '—')} · review ${esc(r.review_date || '—')} · confidence ${r.confidence ?? '—'}%
    </p>
    <div style="display:flex; gap:.5rem; margin-bottom:1rem; flex-wrap:wrap">
      ${r.status === 'open' ? `<a class="btn small" href="#/ledger/${r.id}/reflect">Complete reflection</a>
      <button class="btn small secondary" id="edit-entry">Edit</button>` : ''}
    </div>
    <div class="card">
      ${row('Decision', r.decision)}${row('Context', r.context)}${row('Options', r.options)}
      ${row('Assumptions', r.assumptions)}${row('Risks', r.risks)}
      ${row('Second-order consequences', r.second_order)}${row('Pre-mortem', r.premortem)}
    </div>
    ${r.status === 'reviewed' ? `
    <div class="card artifact">
      ${row('Outcome', r.outcome)}
      ${r.reflection ? Object.entries(REFLECTION_QS).map(([k, q]) =>
        r.reflection[k] ? `<h2>${q}</h2><div class="md-page">${md(r.reflection[k])}</div>` : '').join('') : ''}
      ${row('Model update', r.model_update)}
    </div>` : ''}`, '#/ledger');
  document.getElementById('edit-entry')?.addEventListener('click', () => renderLedgerForm(r));
}

// ---------- reflection ----------
const REFLECTION_QS = {
  q1: 'What happened?',
  q2: 'What did I predict?',
  q3: 'Which assumptions were right?',
  q4: 'Which assumptions were wrong?',
  q5: 'Which framework helped?',
  q6: 'What should change next time?',
};

async function renderReflect(id) {
  const r = await api(`/ledger/${id}`);
  shell(`
    <h1>Reflection: ${esc(r.title)}</h1>
    <p class="sub">You logged this with ${r.confidence ?? '—'}% confidence. Separate the outcome from the process — a good outcome does not prove a good decision.</p>
    <div class="card">
      <form id="reflect-form">
        <label>Relative to what you expected, the outcome was…</label>
        <select name="outcome_rating">
          <option value="better">Better than expected</option>
          <option value="as_expected" selected>As expected</option>
          <option value="worse">Worse than expected</option>
        </select>
        <label>Outcome (what actually happened, in facts)</label>
        <textarea name="outcome"></textarea>
        ${Object.entries(REFLECTION_QS).map(([k, q]) => `<label>${q}</label><textarea name="${k}"></textarea>`).join('')}
        <label>Model update — the one rule or belief you'll carry forward</label>
        <textarea name="model_update" required></textarea>
        <button class="btn" type="submit">Save reflection</button>
      </form>
    </div>`, '#/reviews');
  document.getElementById('reflect-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const answers = {};
    for (const k of Object.keys(REFLECTION_QS)) answers[k] = f[k];
    await api(`/ledger/${id}/reflect`, {
      method: 'POST',
      body: { outcome_rating: f.outcome_rating, outcome: f.outcome, answers, model_update: f.model_update },
    });
    location.hash = '#/calibration';
  };
}

async function renderReviews() {
  const rows = await api('/reviews');
  shell(`
    <h1>Review queue</h1>
    <p class="sub">Decisions whose review date has arrived. Reflection converts outcomes into model updates.</p>
    <div class="card">
      ${rows.length ? rows.map((r) => `
        <div class="list-row">
          <div><div class="title">${esc(r.title)}</div>
          <div class="meta">due ${esc(r.review_date)} · confidence ${r.confidence ?? '—'}%</div></div>
          <a class="btn small" href="#/ledger/${r.id}/reflect">Reflect</a>
        </div>`).join('') : '<p class="sub">Nothing due. The queue fills as review dates arrive.</p>'}
    </div>`, '#/reviews');
}

// ---------- calibration ----------
async function renderCalibration() {
  const c = await api('/calibration');
  const byRating = { better: [], as_expected: [], worse: [] };
  c.points.forEach((p) => byRating[p.outcome_rating]?.push(p.confidence ?? 0));
  const avg = (a) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
  const ratingRow = (label, arr, cls) => {
    const a = avg(arr);
    return `<div class="bar-row"><span>${label} (${arr.length})</span>
      <div class="bar-track"><div class="bar-fill ${cls}" style="width:${a ?? 0}%"></div></div>
      <span>${a === null ? '—' : a + '%'}</span></div>`;
  };
  const fwRows = Object.entries(c.frameworkCounts).sort((a, b) => b[1] - a[1]).map(([f, n]) => {
    const helped = c.frameworkHelped[f] || 0;
    return `<div class="bar-row"><span>${esc(fwName(f))} (${n})</span>
      <div class="bar-track"><div class="bar-fill good" style="width:${Math.round(100 * helped / n)}%"></div></div>
      <span>${Math.round(100 * helped / n)}%</span></div>`;
  }).join('');
  shell(`
    <h1>Calibration</h1>
    <p class="sub">Average stated confidence, grouped by how the outcome actually landed. Well-calibrated judgment shows higher confidence on "better/as expected" than on "worse".</p>
    <div class="stat-grid">
      <div class="stat"><div class="n">${c.reviewedCount}</div><div class="l">Reviewed</div></div>
      <div class="stat"><div class="n">${c.openCount}</div><div class="l">Open</div></div>
      <div class="stat"><div class="n">${avg(c.points.map((p) => p.confidence ?? 0)) ?? '—'}${c.points.length ? '%' : ''}</div><div class="l">Avg confidence</div></div>
    </div>
    <div class="card">
      <h2>Confidence vs outcome</h2>
      ${c.points.length ? ratingRow('Better than expected', byRating.better, 'good')
        + ratingRow('As expected', byRating.as_expected, '')
        + ratingRow('Worse than expected', byRating.worse, 'bad')
        : '<p class="sub">Complete reflections to see calibration.</p>'}
    </div>
    <div class="card">
      <h2>Frameworks used → % of outcomes not worse than expected</h2>
      ${fwRows || '<p class="sub">No reviewed decisions with frameworks yet.</p>'}
    </div>
    ${c.points.length ? `<div class="card"><h2>History</h2>${c.points.map((p) => `
      <div class="list-row"><div><div class="title">${esc(p.title)}</div>
      <div class="meta">confidence ${p.confidence ?? '—'}% · ${esc(p.reviewed_at || '')}</div></div>
      <span class="badge rating-${esc(p.outcome_rating)}">${esc(p.outcome_rating).replace('_', ' ')}</span></div>`).join('')}</div>` : ''}
  `, '#/calibration');
}

// ---------- learn ----------
async function renderLearn() {
  const [list, essays] = await Promise.all([api('/learn'), api('/essays').catch(() => [])]);
  const essaySection = essays.length ? `
    <h1>Essays</h1>
    <p class="sub">The thinking behind Wisdom OS.</p>
    <div class="learn-grid" style="margin-bottom:1.6rem">
      ${essays.map((e) => e.format === 'html'
        ? `<a class="card" style="display:block" href="/essays/${esc(e.slug)}" target="_blank" rel="noopener"><strong>${esc(e.title)}</strong><div class="meta" style="font-size:.8rem;color:var(--ink-soft)">styled edition ↗</div></a>`
        : `<div class="card" onclick="location.hash='#/essay/${esc(e.slug)}'"><strong>${esc(e.title)}</strong></div>`).join('')}
    </div>` : '';
  const content = `
    ${essaySection}
    <h1>Learn the frameworks</h1>
    <p class="sub">Nine thinking tools. The coach routes you to the smallest useful one — these pages are the source it uses.</p>
    <div class="learn-grid">
      ${list.map((f) => `<div class="card" onclick="location.hash='#/learn/${f.slug}'"><strong>${esc(f.name)}</strong></div>`).join('')}
    </div>`;
  if (me) shell(content, '#/learn');
  else app.innerHTML = `<main>${content}<p style="margin-top:1rem"><a href="#/login">Sign in</a> to use the coach.</p></main>`;
}

async function renderEssay(slug) {
  const e = await api(`/essays/${slug}`);
  const content = `
    <p><a href="#/learn">← Learn</a></p>
    <div class="card md-page">${md(e.markdown)}</div>`;
  if (me) shell(content, '#/learn'); else app.innerHTML = `<main>${content}</main>`;
}

async function renderLearnPage(slug) {
  const f = await api(`/learn/${slug}`);
  const content = `
    <p><a href="#/learn">← All frameworks</a></p>
    <div class="card md-page">${md(f.markdown)}</div>`;
  if (me) shell(content, '#/learn'); else app.innerHTML = `<main>${content}</main>`;
}

// ---------- settings ----------
async function renderSettings() {
  const isOwner = me?.role === 'owner';
  let invites = [];
  if (isOwner) invites = await api('/invites').catch(() => []);
  shell(`
    <h1>Settings</h1>
    <div class="card">
      <h2>Account</h2>
      <p>${esc(me.name)} · ${esc(me.email)} ${isOwner ? '<span class="badge">owner</span>' : ''}</p>
      <div class="artifact-actions">
        <a class="btn small secondary" href="/api/export">Export all my data (JSON)</a>
        <button class="btn small" style="background:var(--bad)" onclick="deleteAccount()">Delete account…</button>
      </div>
      <p class="sub" style="margin-top:.6rem">Export includes every session, artifact, and ledger entry in plain JSON/markdown. Delete permanently removes all of it.</p>
    </div>
    ${isOwner ? `
    <div class="card">
      <h2>Invites</h2>
      <button class="btn small" id="new-invite">Generate invite code</button>
      <div id="invite-list" style="margin-top:.6rem">
        ${invites.map((i) => `<div class="list-row"><code>${esc(i.code)}</code>
          <span class="meta">${i.used_at ? `used by ${esc(i.used_by_email)}` : 'unused'}</span></div>`).join('')}
      </div>
    </div>` : ''}
    <div class="card"><button class="btn secondary small" onclick="logout()">Sign out</button></div>
  `, '#/settings');
  document.getElementById('new-invite')?.addEventListener('click', async () => {
    const { code } = await api('/invites', { method: 'POST' });
    document.getElementById('invite-list').insertAdjacentHTML('afterbegin',
      `<div class="list-row"><code>${esc(code)}</code><span class="meta">unused — share this code</span></div>`);
  });
}

window.logout = async () => { await api('/auth/logout', { method: 'POST' }); me = null; location.hash = '#/login'; };
window.deleteAccount = async () => {
  const password = prompt('This permanently deletes your account and ALL data. Enter your password to confirm:');
  if (!password) return;
  try { await api('/account', { method: 'DELETE', body: { password } }); me = null; location.hash = '#/login'; }
  catch (err) { alert(err.message.replace(/_/g, ' ')); }
};

// ---------- pause (manual System-2 checkpoint) ----------
window.openPause = () => {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="panel">
      <h2>⏸ 60-second checkpoint</h2>
      <p class="sub">Before you act on impulse — slow the thinking down. Take the full minute.</p>
      <div class="pause-timer" id="pause-timer">60</div>
      <form id="pause-form">
        <label>1 · What am I about to do?</label>
        <textarea name="about" required placeholder="The exact action, one sentence."></textarea>
        <label>2 · What's driving it right now?</label>
        <textarea name="driving" required placeholder="Anger? Fear of missing out? Fatigue? A real deadline?"></textarea>
        <label>3 · And then what? (the consequence after the immediate one)</label>
        <textarea name="then" required></textarea>
        <div style="display:flex; gap:.5rem">
          <button class="btn" type="submit" id="pause-submit" disabled>Get coach's take (60s)</button>
          <button class="btn secondary" type="button" id="pause-close">Close</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(overlay);
  let t = 60;
  const timerEl = overlay.querySelector('#pause-timer');
  const submitBtn = overlay.querySelector('#pause-submit');
  const interval = setInterval(() => {
    t -= 1;
    timerEl.textContent = t > 0 ? t : '✓';
    if (t <= 0) { clearInterval(interval); submitBtn.disabled = false; submitBtn.textContent = "Get coach's take"; }
  }, 1000);
  overlay.querySelector('#pause-close').onclick = () => { clearInterval(interval); overlay.remove(); };
  overlay.querySelector('#pause-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const input = `PAUSE CHECKPOINT — I am about to act and hit pause first.\nWhat I am about to do: ${f.about}\nWhat is driving it: ${f.driving}\nAnd then what: ${f.then}`;
    clearInterval(interval); overlay.remove();
    streamNewSession(input, 'pause');
  };
};

// ---------- router ----------
async function route() {
  const hash = location.hash || '#/';
  const parts = hash.slice(2).split('/').filter(Boolean);

  if (hash.startsWith('#/learn')) {
    // public pages
    if (parts[1]) return renderLearnPage(parts[1]);
    return renderLearn();
  }
  if (hash.startsWith('#/essay/') && parts[1]) return renderEssay(parts[1]); // public
  if (!me) {
    try { me = await api('/me'); } catch { me = null; }
  }
  if (!me) {
    if (hash === '#/register') return renderAuth('register');
    return renderAuth('login');
  }
  if (hash === '#/login' || hash === '#/register') { location.hash = '#/'; return; }

  if (parts[0] === 'session' && parts[1]) return renderSession(parts[1]);
  if (parts[0] === 'sessions') return renderSessions();
  if (parts[0] === 'ledger' && parts[1] === 'new') return renderLedgerForm(null);
  if (parts[0] === 'ledger' && parts[1] && parts[2] === 'reflect') return renderReflect(parts[1]);
  if (parts[0] === 'ledger' && parts[1]) return renderLedgerEntry(parts[1]);
  if (parts[0] === 'ledger') return renderLedger();
  if (parts[0] === 'reviews') return renderReviews();
  if (parts[0] === 'calibration') return renderCalibration();
  if (parts[0] === 'settings') return renderSettings();
  return renderHome();
}

window.addEventListener('hashchange', route);
route();
