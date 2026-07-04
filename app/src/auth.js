// Auth: invite-code registration, scrypt password hashing, opaque session tokens
// (sha256-hashed in DB) in HttpOnly cookies. No open signup.
import crypto from 'node:crypto';
import db from './db.js';

const SESSION_DAYS = 30;
const COOKIE = 'wisdom_session';

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(pw, stored) {
  const [, salt, hash] = stored.split('$');
  const candidate = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  db.prepare(`INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(sha256(token), userId, expires.toISOString());
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    expires,
  });
}

export function destroySession(req, res) {
  const token = req.cookies?.[COOKIE];
  if (token) db.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`).run(sha256(token));
  res.clearCookie(COOKIE);
}

// Middleware: attaches req.user or 401s.
export function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(401).json({ error: 'not_authenticated' });
  const row = db.prepare(`
    SELECT u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now')
  `).get(sha256(token));
  if (!row) return res.status(401).json({ error: 'not_authenticated' });
  req.user = row;
  next();
}

export function requireOwner(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  next();
}

export function register({ email, name, password, inviteCode }) {
  const invite = db.prepare(`SELECT * FROM invites WHERE code = ? AND used_by IS NULL`).get(inviteCode);
  if (!invite) throw Object.assign(new Error('invalid_invite'), { status: 400 });
  if (!email?.includes('@') || !password || password.length < 8) {
    throw Object.assign(new Error('invalid_input'), { status: 400 });
  }
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email.toLowerCase());
  if (existing) throw Object.assign(new Error('email_taken'), { status: 400 });

  // First user ever becomes the owner.
  const isFirst = !db.prepare(`SELECT id FROM users LIMIT 1`).get();
  const info = db.prepare(`INSERT INTO users (email, name, pw_hash, role) VALUES (?, ?, ?, ?)`)
    .run(email.toLowerCase(), name || email.split('@')[0], hashPassword(password), isFirst ? 'owner' : 'member');
  db.prepare(`UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE code = ?`)
    .run(info.lastInsertRowid, inviteCode);
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid);
}

export function createInvite(createdBy) {
  const code = crypto.randomBytes(6).toString('hex');
  db.prepare(`INSERT INTO invites (code, created_by) VALUES (?, ?)`).run(code, createdBy ?? null);
  return code;
}
