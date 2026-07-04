// Transactional email via SMTP (works with Resend, Postmark, SES, Mailgun — any SMTP).
// Without SMTP_HOST configured, emails are logged to stdout so dev flows still work.
import nodemailer from 'nodemailer';

const configured = !!process.env.SMTP_HOST;
const transport = configured
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    })
  : null;

const FROM = process.env.MAIL_FROM || 'Wisdom OS <wisdom@localhost>';
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

export async function send(to, subject, text) {
  if (!configured) {
    console.log(`[mail:dev] to=${to} subject="${subject}"\n${text}\n`);
    return;
  }
  await transport.sendMail({ from: FROM, to, subject, text });
}

export function reviewReminder(user, entry) {
  return send(
    user.email,
    `Review due: ${entry.title}`,
    `Your decision "${entry.title}" is due for review today.\n\n` +
    `You logged it with ${entry.confidence ?? '—'}% confidence. Time to find out what actually happened ` +
    `and convert the outcome into a model update.\n\n` +
    `Reflect now: ${BASE_URL}/#/ledger/${entry.id}/reflect\n\n— Wisdom OS`,
  );
}

export function weeklyDigest(user, entries) {
  const lines = entries.map((e) =>
    `- ${e.title} (review ${e.review_date || 'unset'}, confidence ${e.confidence ?? '—'}%)`).join('\n');
  return send(
    user.email,
    `Wisdom OS weekly digest: ${entries.length} open decision${entries.length === 1 ? '' : 's'}`,
    `Open decisions awaiting review:\n\n${lines}\n\nReview queue: ${BASE_URL}/#/reviews\n\n— Wisdom OS`,
  );
}
