# Wisdom OS — Outcome Brief

**Status: LOCKED — July 2, 2026.** Scope changes go to a Phase 2 parking lot, not this document.

> **Instructions to Claude Code:** Build this. Pick whatever tech stack you think
> is best for rapid development and reliability. I trust your judgment on
> architecture, language, database, and framework choices. Prioritize getting a
> working system fast over architectural perfection. This is a first attempt —
> no legacy code, no prior constraints. Budget is not a constraint for v1.

---

## What This System Does

Wisdom OS is a decision-quality tool: a "beforeToolUse hook for your brain." Users bring real decisions; an AI coach — deliberately adversarial, never agreeable — classifies the situation, applies the smallest useful thinking framework, challenges the premise, and produces a concrete artifact. Every significant decision lands in a ledger with a review date, so judgment compounds over time the way an index fund compounds money.

The coach's brain already exists as prompt source material: the `wisdom-operating-system` skill (SKILL.md, toolkit-router, nine framework reference files, decision-ledger template, guardrails, and 10 eval cases). Port these into the system's prompts — do not reinvent the thinking content.

---

## Core Features (Priority Order)

### 1. Decision Intake & Framework Routing
- One input: "What are you deciding / stuck on?"
- Classify the request (decision / problem framing / risk review / root cause / reflection) and detect rushed or emotional framing before anything else.
- Route to the *smallest useful* framework per the toolkit-router table. Never dump all nine frameworks.
- Stop rule enforced: when one clear next action exists, the session ends.
- **Acceptance:** a vague, emotionally-charged input gets a System 1/2 pause first; a clean choice between options gets a 2×2 or second-order treatment, not a lecture.

### 2. Adversarial Coach
- Claude-powered dialogue. System prompt leads with the skill's guardrail: *challenge bad premises before optimizing them*. Asks "and then what?", steelmans the opposite, refuses to be complimentary filler.
- **Acceptance:** the 10 eval cases from the skill's `evals/` directory run as an automated harness and pass. "Challenges the premise when warranted" is a release gate for any prompt change.

### 3. Artifact Builder
- Every session ends in a rendered, editable artifact: 2×2 matrix, pre-mortem table, why-chain, issue tree, or memo.
- Artifacts are saved to the user's account and exportable (markdown at minimum).
- **Acceptance:** no session ends in a wall of chat; the artifact is visible, editable, and persists.

### 4. Decision Ledger
- Structured entries following the decision-ledger.md template: decision, stakes, reversibility, assumptions, options, frameworks used, confidence, review date, outcome, reflection, model update.
- Review dates trigger email reminders. Returning users get a guided reflection (the template's 6 reflection questions) that converts outcome into a "model update."
- Simple calibration view: confidence vs. outcomes over time, which frameworks helped.
- **Acceptance:** log a decision with a review date → receive the email on that date → complete a reflection → see it reflected in calibration stats.

### 5. Manual Checkpoint ("Pause")
- A prominent "Pause" flow the user can hit before any impulsive act: a 60-second guided System-2 checkpoint (what am I about to do, what's driving it, and-then-what).
- v1 is manual-trigger only. No ambient/push triggers yet.

### 6. Learn Section (static, lowest priority)
- One page per framework (content from the nine reference files) plus the two existing essays (English + Chinese) as the public front door.

---

## Integrations
- **Anthropic Claude API** — the coach. Use prompt caching; a small/cheap model for classification is fine.
- **Transactional email service** (Claude Code's choice) — review-date reminders and invites.
- No other external services in v1.

---

## Users & Access
- Owner (Mr. Tiger) + 10–20 invited beta users. Invite-code registration; no open signup.
- Web application, responsive/mobile-friendly (a phone browser is a first-class client; native mobile comes later, so keep all functionality behind a clean API).
- Each user sees only their own decisions. Ledger data is sensitive (money, career, relationships): encrypt at rest, provide export and delete-account from day one.

---

## Notifications & Reporting
- Email only in v1: review-date reminders, plus a weekly digest listing open decisions awaiting review.
- In-app: a review queue and the calibration view. No other reporting.

---

## Deployment
- Deploys to my existing DigitalOcean account (droplet and/or managed database). Docker preferred for reproducibility, but your call.
- Single environment (production) plus local dev is fine for v1.

---

## What Success Looks Like

After this build is complete, I should be able to:
1. Type a messy real decision and get routed to one right-sized framework, not nine.
2. Be genuinely challenged — at least one premise question or downside I hadn't considered — in the first session.
3. End every session holding a concrete artifact I can edit and export.
4. Log the decision with a review date and get an email when it's due.
5. Complete a reflection and watch my calibration history accumulate.
6. Invite a friend with a code and have their data fully isolated from mine.
7. Run the eval harness and see the anti-agreeable gate pass.

---

## What NOT to Do
- Do NOT make the coach agreeable. No compliments-first responses, no "great question!" filler. The eval harness is the gate.
- Do NOT build social features, public sharing, or community anything.
- Do NOT build a native mobile app or push notifications — web + email only for v1.
- Do NOT build a gamified curriculum, streaks, or points. The ledger's review dates are the habit loop.
- Do NOT add multi-model support. One LLM provider (Anthropic), tuned deeply.
- Do NOT write to a user's ledger autonomously — the human confirms every entry (skill guardrail: preserve human judgment at the center).
- Do NOT over-architect: no microservices, no Kubernetes, no event buses. A monolith with a clean API is correct for v1.
- Do NOT invent new thinking-framework content — port the skill's reference files verbatim as the source of truth.
