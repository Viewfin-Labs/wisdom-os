// Database layer: SQLite + AES-256-GCM field-level encryption at rest.
// Sensitive user content (decisions, messages, artifacts, reflections) is
// encrypted with ENCRYPTION_KEY before it touches disk.
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'wisdom.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ---------- encryption ----------
const keyHex = process.env.ENCRYPTION_KEY;
if (!keyHex || keyHex.length !== 64) {
  throw new Error('ENCRYPTION_KEY must be set to 64 hex chars (32 bytes). Generate: openssl rand -hex 32');
}
const KEY = Buffer.from(keyHex, 'hex');

export function enc(plain) {
  if (plain === null || plain === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
}

export function dec(stored) {
  if (stored === null || stored === undefined) return null;
  const [iv, tag, ct] = String(stored).split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

// ---------- schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  weekly_digest INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  created_by INTEGER REFERENCES users(id),
  used_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coach_sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'coach', -- coach | pause | reflection
  input_enc TEXT,
  classification TEXT,               -- JSON: {category, signal, framework, stakes}
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES coach_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                -- user | assistant
  content_enc TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES coach_sessions(id) ON DELETE SET NULL,
  type TEXT NOT NULL,                -- two-by-two | pre-mortem | why-chain | issue-tree | memo | checkpoint | inversion | mece | consequence-chain
  title TEXT NOT NULL,
  content_enc TEXT NOT NULL,         -- markdown
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES coach_sessions(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  domain TEXT,
  decision_enc TEXT,
  stakes TEXT,
  reversibility TEXT,
  time_horizon TEXT,
  review_date TEXT,
  context_enc TEXT,
  options_enc TEXT,
  frameworks TEXT,                   -- JSON array of framework slugs
  assumptions_enc TEXT,
  risks_enc TEXT,
  second_order_enc TEXT,
  premortem_enc TEXT,
  confidence INTEGER,                -- 0-100
  status TEXT NOT NULL DEFAULT 'open', -- open | reviewed
  outcome_rating TEXT,               -- better | as_expected | worse
  outcome_enc TEXT,
  reflection_enc TEXT,               -- JSON: answers to the 6 reflection questions
  model_update_enc TEXT,
  reminder_sent_at TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ledger_review ON ledger_entries(status, review_date);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
`);

export default db;
