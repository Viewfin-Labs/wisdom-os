# Wisdom OS — v1.1 Work Order

> **Instructions to Claude Code:** Small, scoped follow-up to the locked v1 brief
> (`wisdom-os-outcome-brief.md`). Four code tasks, no new features beyond them.
> The v1 "What NOT to Do" list still applies in full — in particular: no native
> mobile app, and the coach under eval test remains the production Anthropic model.

---

## 1. Eval cost reduction (validity-preserving)
- Keep the **coach under test on the production model** (claude-sonnet-5). Never substitute it — a pass must certify the system we ship.
- Switch the **judge** to claude-haiku-4-5 (env-overridable). Re-run the full gate once after switching and compare scores against the last Sonnet-judged run; if any case flips, flag it rather than silently accepting.
- Add `npm run evals:smoke` — cases 001, 002, 004 only (the challenge-critical set) for fast iteration.
- `npm run evals` (full 10) remains the release gate before any shipped prompt/model change.
- Cap `max_tokens` on eval runs; log prompt-cache hit/miss per call so cost anomalies are visible in `results.tsv`.

## 2. PWA install layer (the right-sized "mobile app")
- Web app manifest (name, icons, theme colors matching the cream/sienna palette), service worker, offline shell for the app chrome (API calls still require network — do not cache decision data in the SW).
- "Install to home screen" works on iOS Safari and Android Chrome; verify full-screen standalone display on a 375px viewport.
- No push notifications — that stays in the Phase 2 parking lot.

## 3. Learn front door — wire the essays
- Essay source files will be placed in `app/content/essays/` (expressway-to-wisdom.md, three-things-essay.md, three-things-essay-zh.md, and the pre-styled three-things HTML edition).
- Serve them as public Learn pages alongside the framework pages. The HTML edition keeps its own styling; the markdown essays render in the site shell.
- Content verbatim — no paraphrasing, no "improvements."

## 4. Hardening + report hygiene
- Add rate limiting to login, registration, and invite endpoints (simple in-memory limiter is fine at this scale).
- Add a documented backup script: `sqlite3 .backup` + a reminder that `ENCRYPTION_KEY` must be backed up separately (data is unrecoverable without it).
- Fix the stale "Gate pending key" pill in the build report — Verification shows the live 10/10 pass.
- Remove/reset the dev instance test account before any real deployment artifact is produced.

---

## Owner checklist (not Claude Code's job)
- [ ] Download the three essays + HTML edition from the "Is IQ the best measure of intelligence?" chat (or Google Drive) into `app/content/essays/`
- [ ] Provision SMTP (e.g., Resend) and set `SMTP_*` + `MAIL_FROM` env vars
- [ ] Generate and **back up** `ENCRYPTION_KEY`
- [ ] First droplet deploy (Docker build runs there; add swapfile if ≤2 GB) — use the deploy-brief skill for this session
- [ ] Kill the local mock dev instance on :3199
- [ ] Start the 30-day dogfood: log every real decision; review-date return rate is the retention metric

## Definition of done
Full eval gate passes with the Haiku judge (coach on Sonnet), smoke script exists, the app installs to a phone home screen, essays are live on Learn, auth endpoints are rate-limited, and a backup script is documented in the README.
