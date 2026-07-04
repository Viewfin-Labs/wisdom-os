// In-process scheduler: hourly tick sends review-date reminders (once per entry)
// and a Monday weekly digest of open decisions.
import db, { dec } from './db.js';
import { reviewReminder, weeklyDigest } from './mailer.js';

const TICK_MS = 60 * 60 * 1000;

async function sendDueReminders() {
  const due = db.prepare(`
    SELECT l.*, u.email, u.name FROM ledger_entries l
    JOIN users u ON u.id = l.user_id
    WHERE l.status = 'open' AND l.review_date IS NOT NULL
      AND l.review_date <= date('now') AND l.reminder_sent_at IS NULL
  `).all();
  for (const entry of due) {
    try {
      await reviewReminder({ email: entry.email, name: entry.name }, { ...entry, title: dec(entry.title) });
      db.prepare(`UPDATE ledger_entries SET reminder_sent_at = datetime('now') WHERE id = ?`).run(entry.id);
      console.log(`[scheduler] review reminder sent for ledger #${entry.id}`);
    } catch (err) {
      console.error(`[scheduler] reminder failed for ledger #${entry.id}:`, err.message);
    }
  }
}

async function sendWeeklyDigests() {
  // Monday, and only once per calendar day (tracked in a tiny kv table).
  const now = new Date();
  if (now.getUTCDay() !== 1) return;
  const today = now.toISOString().slice(0, 10);
  db.exec(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)`);
  const last = db.prepare(`SELECT v FROM kv WHERE k = 'last_digest'`).get();
  if (last?.v === today) return;

  const users = db.prepare(`SELECT * FROM users WHERE weekly_digest = 1`).all();
  for (const user of users) {
    const open = db.prepare(
      `SELECT id, title, review_date, confidence FROM ledger_entries WHERE user_id = ? AND status = 'open' ORDER BY review_date`,
    ).all(user.id);
    if (!open.length) continue;
    for (const e of open) e.title = dec(e.title);
    try {
      await weeklyDigest(user, open);
      console.log(`[scheduler] weekly digest sent to ${user.email}`);
    } catch (err) {
      console.error(`[scheduler] digest failed for ${user.email}:`, err.message);
    }
  }
  db.prepare(`INSERT INTO kv (k, v) VALUES ('last_digest', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(today);
}

export function startScheduler() {
  const tick = () => Promise.all([sendDueReminders(), sendWeeklyDigests()]).catch(console.error);
  tick();
  setInterval(tick, TICK_MS);
  console.log('[scheduler] started (hourly tick)');
}
