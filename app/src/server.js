// Wisdom OS — monolith server. Clean JSON API under /api, static SPA in /public.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import db, { enc, dec } from './db.js';
import {
  requireAuth, requireOwner, register, createInvite, createSession,
  destroySession, verifyPassword,
} from './auth.js';
import { classify, coachStream, extractArtifacts, draftLedgerEntry } from './coach.js';
import { FRAMEWORKS, FRAMEWORK_META, LEDGER_TEMPLATE } from './prompts.js';
import { startScheduler } from './scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '1mb' }));

// Minimal cookie parsing (avoids a dependency).
app.use((req, _res, next) => {
  req.cookies = Object.fromEntries(
    (req.headers.cookie || '').split(';').filter(Boolean).map((c) => {
      const i = c.indexOf('=');
      return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1))];
    }),
  );
  next();
});

// In-memory rate limiter, keyed by IP + route. Right-sized for 10-20 users on
// one process; swap for something shared if this ever runs multi-instance.
const rlBuckets = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    if (rlBuckets.size > 10_000) {
      for (const [k, b] of rlBuckets) if (now > b.reset) rlBuckets.delete(k);
    }
    const key = `${req.ip}|${req.path}`;
    let bucket = rlBuckets.get(key);
    if (!bucket || now > bucket.reset) {
      bucket = { count: 0, reset: now + windowMs };
      rlBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      return res.status(429).json({ error: 'rate_limited', retry_after_s: Math.ceil((bucket.reset - now) / 1000) });
    }
    next();
  };
}

const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: err.message });
});

// ---------------- auth ----------------
app.post('/api/auth/register', rateLimit(5, 15 * 60_000), wrap(async (req, res) => {
  const user = register(req.body);
  createSession(res, user.id);
  res.json({ id: user.id, email: user.email, name: user.name, role: user.role });
}));

app.post('/api/auth/login', rateLimit(10, 15 * 60_000), wrap(async (req, res) => {
  const user = db.prepare(`SELECT * FROM users WHERE email = ?`).get((req.body.email || '').toLowerCase());
  if (!user || !verifyPassword(req.body.password || '', user.pw_hash)) {
    return res.status(401).json({ error: 'bad_credentials' });
  }
  createSession(res, user.id);
  res.json({ id: user.id, email: user.email, name: user.name, role: user.role });
}));

app.post('/api/auth/logout', (req, res) => { destroySession(req, res); res.json({ ok: true }); });

app.get('/api/me', requireAuth, (req, res) => {
  const { id, email, name, role, weekly_digest } = req.user;
  res.json({ id, email, name, role, weekly_digest });
});

// ---------------- coach sessions ----------------
const sessionRow = (id) => db.prepare(`SELECT * FROM coach_sessions WHERE id = ?`).get(id);
const ownSession = (req) => {
  const s = sessionRow(req.params.id);
  if (!s || s.user_id !== req.user.id) throw Object.assign(new Error('not_found'), { status: 404 });
  return s;
};

function loadHistory(sessionId) {
  return db.prepare(`SELECT role, content_enc FROM messages WHERE session_id = ? ORDER BY id`)
    .all(sessionId).map((m) => ({ role: m.role, content: dec(m.content_enc) }));
}

function saveAssistantTurn(userId, sessionId, raw) {
  const { clean, artifacts } = extractArtifacts(raw);
  db.prepare(`INSERT INTO messages (session_id, role, content_enc) VALUES (?, 'assistant', ?)`)
    .run(sessionId, enc(clean));
  const saved = artifacts.map((a) => {
    const info = db.prepare(
      `INSERT INTO artifacts (user_id, session_id, type, title, content_enc) VALUES (?, ?, ?, ?, ?)`,
    ).run(userId, sessionId, a.type, enc(a.title), enc(a.content));
    return { id: info.lastInsertRowid, ...a };
  });
  return { text: clean, artifacts: saved };
}

// SSE plumbing: coach endpoints stream tokens as they arrive.
// Events: session {id, classification} → delta {t}... → done {message, artifacts} | error {error}
function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // disable proxy buffering (nginx)
  });
  res.flushHeaders?.();
}
const sseSend = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

app.post('/api/sessions', requireAuth, (req, res) => {
  const { input, kind = 'coach' } = req.body;
  if (!input?.trim()) return res.status(400).json({ error: 'input_required' });
  sseInit(res);
  (async () => {
    const classification = kind === 'pause'
      ? { category: 'decision', signal: 'rushed', frameworks: ['system-one-system-two'], stakes: 'medium' }
      : await classify(input);

    const info = db.prepare(
      `INSERT INTO coach_sessions (user_id, kind, input_enc, classification) VALUES (?, ?, ?, ?)`,
    ).run(req.user.id, kind, enc(input), JSON.stringify(classification));
    const sessionId = info.lastInsertRowid;
    db.prepare(`INSERT INTO messages (session_id, role, content_enc) VALUES (?, 'user', ?)`)
      .run(sessionId, enc(input));
    sseSend(res, 'session', { id: sessionId, kind, classification });

    const reply = await coachStream(classification, [{ role: 'user', content: input }],
      (t) => sseSend(res, 'delta', { t }));
    // Persist even if the client disconnected mid-stream — the session must survive a reload.
    const turn = saveAssistantTurn(req.user.id, sessionId, reply.text);
    sseSend(res, 'done', { id: sessionId, message: { role: 'assistant', content: turn.text }, artifacts: turn.artifacts });
  })().catch((err) => {
    console.error(err);
    sseSend(res, 'error', { error: err.message });
  }).finally(() => res.end());
});

app.get('/api/sessions', requireAuth, (req, res) => {
  const rows = db.prepare(
    `SELECT id, kind, input_enc, classification, status, created_at FROM coach_sessions
     WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
  ).all(req.user.id);
  res.json(rows.map((r) => ({
    id: r.id, kind: r.kind, status: r.status, created_at: r.created_at,
    input: dec(r.input_enc), classification: JSON.parse(r.classification || 'null'),
  })));
});

app.get('/api/sessions/:id', requireAuth, wrap(async (req, res) => {
  const s = ownSession(req);
  const artifacts = db.prepare(
    `SELECT id, type, title, content_enc, updated_at FROM artifacts WHERE session_id = ? ORDER BY id`,
  ).all(s.id).map((a) => ({ id: a.id, type: a.type, title: dec(a.title), content: dec(a.content_enc), updated_at: a.updated_at }));
  res.json({
    id: s.id, kind: s.kind, status: s.status, created_at: s.created_at,
    classification: JSON.parse(s.classification || 'null'),
    messages: loadHistory(s.id), artifacts,
  });
}));

app.post('/api/sessions/:id/messages', requireAuth, (req, res) => {
  let s;
  try { s = ownSession(req); } catch (err) { return res.status(err.status || 500).json({ error: err.message }); }
  const content = req.body.content?.trim();
  if (!content) return res.status(400).json({ error: 'content_required' });
  sseInit(res);
  (async () => {
    db.prepare(`INSERT INTO messages (session_id, role, content_enc) VALUES (?, 'user', ?)`)
      .run(s.id, enc(content));
    const history = loadHistory(s.id);
    const reply = await coachStream(JSON.parse(s.classification || '{}'), history,
      (t) => sseSend(res, 'delta', { t }));
    const turn = saveAssistantTurn(req.user.id, s.id, reply.text);
    sseSend(res, 'done', { message: { role: 'assistant', content: turn.text }, artifacts: turn.artifacts });
  })().catch((err) => {
    console.error(err);
    sseSend(res, 'error', { error: err.message });
  }).finally(() => res.end());
});

app.post('/api/sessions/:id/close', requireAuth, wrap(async (req, res) => {
  const s = ownSession(req);
  db.prepare(`UPDATE coach_sessions SET status = 'closed' WHERE id = ?`).run(s.id);
  res.json({ ok: true });
}));

// Model drafts a ledger entry from the conversation; the human edits + confirms.
app.post('/api/sessions/:id/ledger-draft', requireAuth, wrap(async (req, res) => {
  const s = ownSession(req);
  res.json(await draftLedgerEntry(loadHistory(s.id)));
}));

// ---------------- artifacts ----------------
app.get('/api/artifacts', requireAuth, (req, res) => {
  const rows = db.prepare(
    `SELECT id, session_id, type, title, content_enc, created_at, updated_at
     FROM artifacts WHERE user_id = ? ORDER BY id DESC`,
  ).all(req.user.id);
  res.json(rows.map((a) => ({
    id: a.id, session_id: a.session_id, type: a.type, title: dec(a.title),
    content: dec(a.content_enc), created_at: a.created_at, updated_at: a.updated_at,
  })));
});

app.put('/api/artifacts/:id', requireAuth, wrap(async (req, res) => {
  const a = db.prepare(`SELECT * FROM artifacts WHERE id = ?`).get(req.params.id);
  if (!a || a.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
  db.prepare(`UPDATE artifacts SET title = ?, content_enc = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(enc(req.body.title ?? dec(a.title)), enc(req.body.content ?? dec(a.content_enc)), a.id);
  res.json({ ok: true });
}));

app.get('/api/artifacts/:id/export', requireAuth, wrap(async (req, res) => {
  const a = db.prepare(`SELECT * FROM artifacts WHERE id = ?`).get(req.params.id);
  if (!a || a.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
  const title = dec(a.title);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artifact';
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}.md"`);
  res.send(`# ${title}\n\n${dec(a.content_enc)}\n`);
}));

// ---------------- decision ledger ----------------
const LEDGER_ENC_FIELDS = ['decision', 'context', 'options', 'assumptions', 'risks', 'second_order', 'premortem', 'outcome', 'model_update'];

function ledgerToJson(r) {
  const out = {
    id: r.id, session_id: r.session_id, title: dec(r.title), domain: r.domain,
    stakes: r.stakes, reversibility: r.reversibility, time_horizon: r.time_horizon,
    review_date: r.review_date, frameworks: JSON.parse(r.frameworks || '[]'),
    confidence: r.confidence, status: r.status, outcome_rating: r.outcome_rating,
    reflection: r.reflection_enc ? JSON.parse(dec(r.reflection_enc)) : null,
    reviewed_at: r.reviewed_at, created_at: r.created_at,
  };
  for (const f of LEDGER_ENC_FIELDS) out[f] = r[`${f}_enc`] ? dec(r[`${f}_enc`]) : null;
  return out;
}

app.post('/api/ledger', requireAuth, wrap(async (req, res) => {
  const b = req.body;
  if (!b.title?.trim()) return res.status(400).json({ error: 'title_required' });
  const info = db.prepare(`
    INSERT INTO ledger_entries (user_id, session_id, title, domain, decision_enc, stakes,
      reversibility, time_horizon, review_date, context_enc, options_enc, frameworks,
      assumptions_enc, risks_enc, second_order_enc, premortem_enc, confidence)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    req.user.id, b.session_id ?? null, enc(b.title.trim()), b.domain ?? null, enc(b.decision),
    b.stakes ?? null, b.reversibility ?? null, b.time_horizon ?? null, b.review_date ?? null,
    enc(b.context), enc(b.options), JSON.stringify(b.frameworks || []),
    enc(b.assumptions), enc(b.risks), enc(b.second_order), enc(b.premortem),
    Number.isFinite(+b.confidence) ? Math.max(0, Math.min(100, Math.round(+b.confidence))) : null,
  );
  res.json({ id: info.lastInsertRowid });
}));

app.get('/api/ledger', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT * FROM ledger_entries WHERE user_id = ? ORDER BY id DESC`).all(req.user.id);
  res.json(rows.map(ledgerToJson));
});

const ownEntry = (req) => {
  const r = db.prepare(`SELECT * FROM ledger_entries WHERE id = ?`).get(req.params.id);
  if (!r || r.user_id !== req.user.id) throw Object.assign(new Error('not_found'), { status: 404 });
  return r;
};

app.get('/api/ledger/:id', requireAuth, wrap(async (req, res) => res.json(ledgerToJson(ownEntry(req)))));

app.put('/api/ledger/:id', requireAuth, wrap(async (req, res) => {
  const r = ownEntry(req);
  const b = req.body;
  db.prepare(`
    UPDATE ledger_entries SET title=?, domain=?, decision_enc=?, stakes=?, reversibility=?,
      time_horizon=?, review_date=?, context_enc=?, options_enc=?, frameworks=?,
      assumptions_enc=?, risks_enc=?, second_order_enc=?, premortem_enc=?, confidence=?
    WHERE id = ?
  `).run(
    enc(b.title ?? dec(r.title)), b.domain ?? r.domain, enc(b.decision ?? (r.decision_enc && dec(r.decision_enc))),
    b.stakes ?? r.stakes, b.reversibility ?? r.reversibility, b.time_horizon ?? r.time_horizon,
    b.review_date ?? r.review_date, enc(b.context ?? (r.context_enc && dec(r.context_enc))),
    enc(b.options ?? (r.options_enc && dec(r.options_enc))),
    JSON.stringify(b.frameworks ?? JSON.parse(r.frameworks || '[]')),
    enc(b.assumptions ?? (r.assumptions_enc && dec(r.assumptions_enc))),
    enc(b.risks ?? (r.risks_enc && dec(r.risks_enc))),
    enc(b.second_order ?? (r.second_order_enc && dec(r.second_order_enc))),
    enc(b.premortem ?? (r.premortem_enc && dec(r.premortem_enc))),
    b.confidence ?? r.confidence, r.id,
  );
  res.json({ ok: true });
}));

// Guided reflection (the template's 6 questions) → converts outcome into a model update.
app.post('/api/ledger/:id/reflect', requireAuth, wrap(async (req, res) => {
  const r = ownEntry(req);
  const { outcome_rating, outcome, answers, model_update } = req.body;
  if (!['better', 'as_expected', 'worse'].includes(outcome_rating)) {
    return res.status(400).json({ error: 'outcome_rating_required' });
  }
  db.prepare(`
    UPDATE ledger_entries SET status='reviewed', outcome_rating=?, outcome_enc=?,
      reflection_enc=?, model_update_enc=?, reviewed_at=datetime('now')
    WHERE id = ?
  `).run(outcome_rating, enc(outcome || ''), enc(JSON.stringify(answers || {})), enc(model_update || ''), r.id);
  res.json({ ok: true });
}));

// Review queue: entries due (or past due) and still open.
app.get('/api/reviews', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM ledger_entries WHERE user_id = ? AND status = 'open'
      AND review_date IS NOT NULL AND review_date <= date('now') ORDER BY review_date
  `).all(req.user.id);
  res.json(rows.map(ledgerToJson));
});

// Calibration: confidence vs outcomes, framework usefulness.
app.get('/api/calibration', requireAuth, (req, res) => {
  const reviewed = db.prepare(`
    SELECT confidence, outcome_rating, frameworks, reflection_enc, reviewed_at, title
    FROM ledger_entries WHERE user_id = ? AND status = 'reviewed' ORDER BY reviewed_at
  `).all(req.user.id);
  const frameworkCounts = {};
  const frameworkHelped = {};
  const points = reviewed.map((r) => {
    for (const f of JSON.parse(r.frameworks || '[]')) {
      frameworkCounts[f] = (frameworkCounts[f] || 0) + 1;
      if (r.outcome_rating !== 'worse') frameworkHelped[f] = (frameworkHelped[f] || 0) + 1;
    }
    const reflection = r.reflection_enc ? JSON.parse(dec(r.reflection_enc)) : {};
    return {
      title: dec(r.title), confidence: r.confidence, outcome_rating: r.outcome_rating,
      reviewed_at: r.reviewed_at, framework_helped: reflection.q5 || null,
    };
  });
  const open = db.prepare(
    `SELECT COUNT(*) n FROM ledger_entries WHERE user_id = ? AND status = 'open'`,
  ).get(req.user.id).n;
  res.json({ points, frameworkCounts, frameworkHelped, openCount: open, reviewedCount: reviewed.length });
});

// ---------------- account: export & delete (day-one requirements) ----------------
app.get('/api/export', requireAuth, (req, res) => {
  const uid = req.user.id;
  const data = {
    exported_at: new Date().toISOString(),
    user: { email: req.user.email, name: req.user.name },
    sessions: db.prepare(`SELECT * FROM coach_sessions WHERE user_id = ?`).all(uid).map((s) => ({
      id: s.id, kind: s.kind, created_at: s.created_at, input: dec(s.input_enc),
      classification: JSON.parse(s.classification || 'null'),
      messages: loadHistory(s.id),
    })),
    artifacts: db.prepare(`SELECT * FROM artifacts WHERE user_id = ?`).all(uid).map((a) => ({
      id: a.id, type: a.type, title: dec(a.title), markdown: dec(a.content_enc), created_at: a.created_at,
    })),
    ledger: db.prepare(`SELECT * FROM ledger_entries WHERE user_id = ?`).all(uid).map(ledgerToJson),
  };
  res.setHeader('Content-Disposition', 'attachment; filename="wisdom-os-export.json"');
  res.json(data);
});

app.delete('/api/account', requireAuth, wrap(async (req, res) => {
  if (!verifyPassword(req.body.password || '', req.user.pw_hash)) {
    return res.status(401).json({ error: 'bad_credentials' });
  }
  // invites reference users without cascade — detach before deleting
  db.prepare(`UPDATE invites SET used_by = NULL WHERE used_by = ?`).run(req.user.id);
  db.prepare(`UPDATE invites SET created_by = NULL WHERE created_by = ?`).run(req.user.id);
  db.prepare(`DELETE FROM users WHERE id = ?`).run(req.user.id); // cascades sessions/messages/artifacts/ledger
  destroySession(req, res);
  res.json({ ok: true });
}));

// ---------------- invites (owner only) ----------------
app.post('/api/invites', rateLimit(20, 60 * 60_000), requireAuth, requireOwner, (req, res) => {
  res.json({ code: createInvite(req.user.id) });
});
app.get('/api/invites', requireAuth, requireOwner, (req, res) => {
  res.json(db.prepare(`
    SELECT i.code, i.created_at, i.used_at, u.email AS used_by_email
    FROM invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC
  `).all());
});

// ---------------- learn (public front door) ----------------
const LEARN_ORDER = [
  'system-one-system-two', 'two-by-two', 'second-order-thinking', 'inversion',
  'pre-mortem', 'five-whys', 'issue-trees', 'mece', 'pyramid-principle',
];
app.get('/api/learn', (_req, res) => {
  res.json(LEARN_ORDER.map((slug) => ({ slug, name: FRAMEWORK_META[slug].name })));
});
app.get('/api/learn/:slug', (req, res) => {
  const md = FRAMEWORKS[req.params.slug];
  if (!md || !LEARN_ORDER.includes(req.params.slug)) return res.status(404).json({ error: 'not_found' });
  res.json({ slug: req.params.slug, name: FRAMEWORK_META[req.params.slug].name, markdown: md });
});
app.get('/api/ledger-template', (_req, res) => res.json({ markdown: LEDGER_TEMPLATE }));

// ---------------- essays (public front door, verbatim) ----------------
// Files live in content/essays/ (owner drops them in; picked up per-request, no
// restart). Markdown renders in the site shell; .html editions keep their own styling.
const ESSAYS_DIR = path.join(__dirname, '..', 'content', 'essays');
function listEssays() {
  if (!fs.existsSync(ESSAYS_DIR)) return [];
  return fs.readdirSync(ESSAYS_DIR).filter((f) => /\.(md|html?)$/i.test(f)).sort().map((f) => {
    const slug = f.replace(/\.(md|html?)$/i, '');
    const format = /\.md$/i.test(f) ? 'md' : 'html';
    const raw = fs.readFileSync(path.join(ESSAYS_DIR, f), 'utf8');
    const title = format === 'md'
      ? (raw.match(/^#\s+(.+)$/m)?.[1] || slug)
      : (raw.match(/<title>([^<]+)<\/title>/i)?.[1] || raw.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1] || slug);
    return { slug, file: f, format, title: title.trim() };
  });
}
app.get('/api/essays', (_req, res) =>
  res.json(listEssays().map(({ slug, format, title }) => ({ slug, format, title }))));
app.get('/api/essays/:slug', (req, res) => {
  const e = listEssays().find((x) => x.slug === req.params.slug && x.format === 'md');
  if (!e) return res.status(404).json({ error: 'not_found' });
  res.json({ slug: e.slug, title: e.title, markdown: fs.readFileSync(path.join(ESSAYS_DIR, e.file), 'utf8') });
});
app.get('/essays/:slug', (req, res) => {
  const e = listEssays().find((x) => x.slug === req.params.slug && x.format === 'html');
  if (!e) return res.status(404).send('Not found');
  res.type('html').send(fs.readFileSync(path.join(ESSAYS_DIR, e.file), 'utf8'));
});

// ---------------- static ----------------
app.use('/vendor/marked.js', (_req, res) =>
  res.sendFile(path.join(__dirname, '..', 'node_modules', 'marked', 'marked.min.js')));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Wisdom OS listening on :${PORT}`);
  // Bootstrap: if no users exist yet, print a first invite code.
  if (!db.prepare(`SELECT id FROM users LIMIT 1`).get()) {
    const existing = db.prepare(`SELECT code FROM invites WHERE used_by IS NULL LIMIT 1`).get();
    const code = existing?.code || createInvite(null);
    console.log(`No users yet. First invite code (registers the OWNER): ${code}`);
  }
  if (process.env.NODE_ENV !== 'test') startScheduler();
});
