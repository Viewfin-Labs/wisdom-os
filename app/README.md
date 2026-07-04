# Wisdom OS

A decision-quality tool: a "beforeToolUse hook for your brain." An adversarial AI coach
classifies your situation, routes you to the smallest useful thinking framework, challenges
the premise, and every session ends in a concrete, editable artifact. Significant decisions
land in a ledger with a review date; reflections build a calibration history over time.

The coach's brain is the `wisdom-operating-system` skill, ported verbatim into `content/`.

## Stack

- **Node 22 + Express** monolith, clean JSON API under `/api` (mobile-app-ready).
- **SQLite** (better-sqlite3) with **AES-256-GCM field-level encryption at rest** for all
  sensitive content (decisions, chat, artifacts, reflections).
- **Anthropic Claude**: Haiku for intake classification, Sonnet for the coach, with prompt
  caching on the large system prompt.
- **nodemailer** (any SMTP provider) for review reminders + weekly digests.
- Vanilla-JS responsive SPA — a phone browser is a first-class client.
- **Docker** for deployment.

## Local dev

```bash
cd app
npm install
cp .env.example .env
# set ENCRYPTION_KEY (openssl rand -hex 32) and ANTHROPIC_API_KEY
# (or set LLM_PROVIDER=mock to run without a key)
npm run dev
```

First boot with an empty DB prints an invite code to the console — registering with it
creates the **owner** account. The owner generates further invite codes in Settings.
Without `SMTP_HOST`, emails print to stdout.

## Eval harness (release gate)

```bash
npm run evals         # full 10-case release gate — run before shipping any prompt change
npm run evals:smoke   # cases 001/002/004 only (challenge-critical) for fast iteration
```

Runs the skill's eval cases through the live intake→coach pipeline, scores each
transcript against the skill's rubric with a Claude judge, and fails (exit 1) unless all
pass — including the anti-agreeable gate: `premise_challenge ≥ 1` everywhere, `= 2` on
the challenge-critical cases (001, 002, 004), and zero compliment-first openings.
The **coach under test is always the production model** (`COACH_MODEL`); the judge runs
on a cheap model by default (`JUDGE_MODEL`, haiku — env-overridable). Results append to
`evals/results.tsv` with per-call token usage and prompt-cache hit/miss so cost
anomalies are visible. Expect some run-to-run LLM variance — re-run a single-case
failure once before treating it as a regression.

## Backups

```bash
npm run backup                      # → ./backups/wisdom-<timestamp>.db
DATA_DIR=/data ./scripts/backup.sh  # inside the Docker container
```

Uses `sqlite3 .backup` for a consistent snapshot (safe while the app runs — WAL mode).
**A DB backup alone is not enough: also back up `ENCRYPTION_KEY` separately** (password
manager, not next to the DB). Every sensitive field is AES-256-GCM encrypted with that
key — lose it and the data is unrecoverable.

## PWA (install to home screen)

The app ships a web manifest + service worker: on iOS Safari use Share → "Add to Home
Screen"; Android Chrome offers Install automatically. It opens full-screen standalone.
The service worker caches only the app shell (HTML/CSS/JS/icons) for offline starts —
`/api/*` responses and decision data are never cached. Coaching still requires network.

## Essays (Learn front door)

Drop essay files into `content/essays/` — `.md` files render inside the site shell,
`.html` editions are served verbatim with their own styling at `/essays/<name>`. They
appear on the public Learn page automatically (no restart needed). Content is served
byte-for-byte; nothing is paraphrased.

## Deploy (DigitalOcean droplet)

```bash
# on the droplet (2GB+ RAM recommended; add swap on 1GB — see note below)
git clone <repo> && cd app
cp .env.example .env && nano .env   # ENCRYPTION_KEY, ANTHROPIC_API_KEY, SMTP_*, BASE_URL, NODE_ENV=production
docker compose up -d --build
```

Data (SQLite + WAL) lives in the `wisdom-data` volume. Put nginx/caddy or a DO load
balancer in front for TLS — the session cookie is `secure` in production.

> Small-droplet note: on ≤2GB droplets create a 2GB swapfile before the first
> `docker compose build` (native module compile is memory-hungry):
> `fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`

Backups: snapshot the volume, or `sqlite3 /data/wisdom.db ".backup ..."`. The DB is safe
to copy while running (WAL mode), and all sensitive fields are encrypted with
`ENCRYPTION_KEY` — **back up that key separately; without it the data is unrecoverable.**

## API sketch

- `POST /api/auth/register|login|logout`, `GET /api/me`
- `POST /api/sessions` (intake→classify→coach), `POST /api/sessions/:id/messages`
- `POST /api/sessions/:id/ledger-draft` (model drafts, human confirms)
- `GET/PUT /api/artifacts/:id`, `GET /api/artifacts/:id/export` (.md)
- `POST/GET/PUT /api/ledger`, `POST /api/ledger/:id/reflect`, `GET /api/reviews`, `GET /api/calibration`
- `GET /api/export` (full JSON), `DELETE /api/account`
- `POST/GET /api/invites` (owner), `GET /api/learn/:slug` (public)
