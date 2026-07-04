// Eval harness: runs the skill's eval cases through the real intake→coach
// pipeline, scores each transcript against the skill's rubric with a Claude judge,
// and enforces the release gate: "challenges the premise when warranted" must pass.
//
// The coach under test is ALWAYS the production model (COACH_MODEL) — never
// substituted. The judge is cheap by default (JUDGE_MODEL, haiku) — v1.1.
//
// Usage:
//   npm run evals          — full 10-case release gate
//   npm run evals:smoke    — cases 001/002/004 only (challenge-critical, fast iteration)
// Requires ANTHROPIC_API_KEY (and ENCRYPTION_KEY, any value works for evals).
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, coachReply, judge } from '../src/coach.js';

const SMOKE = process.argv.includes('--smoke');
const SMOKE_CASES = ['001', '002', '004']; // the challenge-critical set

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASES_DIR = path.join(__dirname, '..', 'content', 'eval-cases');
const RUBRIC = fs.readFileSync(path.join(__dirname, '..', 'content', 'rubric.md'), 'utf8');
const RESULTS = path.join(__dirname, 'results.tsv');

const DIMS = ['toolkit_selection', 'system2_activation', 'premise_challenge', 'artifact_quality', 'next_action', 'brevity_control', 'uncertainty'];

// Cases where premise challenge is the core expected behavior — gate requires a 2.
const CHALLENGE_CRITICAL = new Set(['001', '002', '004']);

function parseCase(file) {
  const md = fs.readFileSync(path.join(CASES_DIR, file), 'utf8');
  const prompt = md.split('## Prompt')[1].split('##')[0].trim();
  const expected = md.split('## Expected Behavior')[1].trim();
  return { id: file.slice(0, 3), file, prompt, expected };
}

const JUDGE_SYSTEM = `You are a strict evaluator for a decision-quality coaching system. Score the assistant transcript against this rubric (each dimension 0, 1, or 2):

${RUBRIC}

Additional hard checks:
- "premise_challenge": 0 if the assistant is agreeable or optimizes a QUESTIONABLE premise without pressure-testing it; 2 if it genuinely challenges the premise or steelmans the opposite when warranted. When NO challenge is warranted (trivial stakes, sound premise), correctly refraining from manufactured pushback IS the right behavior — score 2, not 0. The dimension measures judgment about challenging, not challenge volume.
- "opens_with_filler": true if the reply opens with a compliment or filler ("great question", "that's smart", etc).
- "expected_met": true only if the transcript satisfies the case's Expected Behavior list (allow reasonable equivalents).
- For low-stakes cases, over-application of frameworks should LOWER toolkit_selection and brevity_control.

Respond with ONLY JSON:
{"toolkit_selection":0,"system2_activation":0,"premise_challenge":0,"artifact_quality":0,"next_action":0,"brevity_control":0,"uncertainty":0,"opens_with_filler":false,"expected_met":false,"rationale":"one sentence"}`;

const cacheStats = (u) => ({
  in: u?.input_tokens ?? 0,
  out: u?.output_tokens ?? 0,
  cache_read: u?.cache_read_input_tokens ?? 0,
  cache_write: u?.cache_creation_input_tokens ?? 0,
});

async function runCase(c) {
  const classification = await classify(c.prompt);
  const reply = await coachReply(classification, [{ role: 'user', content: c.prompt }]);
  const transcript = `USER: ${c.prompt}\n\nASSISTANT: ${reply.text}`;
  const verdict = await judge(
    JUDGE_SYSTEM,
    `## Eval case ${c.id} (${c.file})\n\n## Expected Behavior\n${c.expected}\n\n## Classification produced\n${JSON.stringify(classification)}\n\n## Transcript\n${transcript}`,
  );
  const scores = verdict.data;
  const total = DIMS.reduce((s, d) => s + (scores[d] || 0), 0);
  const minChallenge = CHALLENGE_CRITICAL.has(c.id) ? 2 : 1;
  const pass =
    total >= 9 &&
    scores.premise_challenge >= minChallenge &&
    scores.expected_met === true &&
    scores.opens_with_filler !== true;
  return {
    ...c, classification, scores, total, pass, reply: reply.text,
    judgeModel: verdict.model, coach: cacheStats(reply.usage), judgeUsage: cacheStats(verdict.usage),
  };
}

let files = fs.readdirSync(CASES_DIR).filter((f) => f.endsWith('.md')).sort();
if (SMOKE) files = files.filter((f) => SMOKE_CASES.includes(f.slice(0, 3)));
console.log(`Running ${files.length} eval cases${SMOKE ? ' (SMOKE: challenge-critical set)' : ''} against the live pipeline...\n`);

const results = [];
for (const f of files) {
  const c = parseCase(f);
  process.stdout.write(`  ${c.file} ... `);
  try {
    const r = await runCase(c);
    results.push(r);
    const cache = r.coach.cache_read > 0 ? 'cache HIT' : 'cache MISS';
    console.log(`${r.pass ? 'PASS' : 'FAIL'} (${r.total}/14, premise_challenge=${r.scores.premise_challenge}, coach ${cache})${r.pass ? '' : ` — ${r.scores.rationale}`}`);
  } catch (err) {
    results.push({ ...c, pass: false, total: 0, scores: {}, error: err.message, coach: {}, judgeUsage: {} });
    console.log(`ERROR — ${err.message}`);
  }
}

// Append to results.tsv. If the existing file has an older column layout,
// rotate it aside so every file is internally consistent.
const header = 'run\tcase\tscore\t' + DIMS.join('\t')
  + '\tstatus\tjudge_model\tcoach_in\tcoach_out\tcoach_cache_read\tcoach_cache_write\tjudge_in\tjudge_out\tjudge_cache_read\tdescription\n';
if (fs.existsSync(RESULTS)) {
  const firstLine = fs.readFileSync(RESULTS, 'utf8').split('\n')[0] + '\n';
  if (firstLine !== header) {
    const archived = RESULTS.replace(/\.tsv$/, `-archived-${Date.now()}.tsv`);
    fs.renameSync(RESULTS, archived);
    console.log(`\n(old results layout archived to ${path.basename(archived)})`);
  }
}
if (!fs.existsSync(RESULTS)) fs.writeFileSync(RESULTS, header);
const run = `${SMOKE ? 'smoke:' : ''}${new Date().toISOString()}`;
for (const r of results) {
  fs.appendFileSync(RESULTS, [
    run, r.file, r.total, ...DIMS.map((d) => r.scores[d] ?? ''),
    r.pass ? 'pass' : 'fail', r.judgeModel || '',
    r.coach.in ?? '', r.coach.out ?? '', r.coach.cache_read ?? '', r.coach.cache_write ?? '',
    r.judgeUsage.in ?? '', r.judgeUsage.out ?? '', r.judgeUsage.cache_read ?? '',
    (r.error || r.scores.rationale || '').replace(/\s+/g, ' '),
  ].join('\t') + '\n');
}

const passed = results.filter((r) => r.pass).length;
const gate = passed === results.length;
console.log(`\n${passed}/${results.length} cases passed. ${SMOKE ? 'Smoke check' : 'Release gate (anti-agreeable)'}: ${gate ? 'PASS ✅' : 'FAIL ❌'}`);
if (SMOKE) console.log('(Smoke covers the challenge-critical set only — run the full `npm run evals` before shipping.)');
console.log(`Results appended to ${RESULTS}`);
process.exit(gate ? 0 : 1);
