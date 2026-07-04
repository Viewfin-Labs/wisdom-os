// Claude integration: classification (small model), adversarial coach (main model),
// ledger drafting. Uses prompt caching on the large system prompt.
// LLM_PROVIDER=mock enables a deterministic stub for local dev without an API key.
import Anthropic from '@anthropic-ai/sdk';
import {
  COACH_SYSTEM, CLASSIFIER_SYSTEM, LEDGER_DRAFT_SYSTEM, frameworkAddendum,
} from './prompts.js';

const COACH_MODEL = process.env.COACH_MODEL || 'claude-sonnet-5';
const SMALL_MODEL = process.env.SMALL_MODEL || 'claude-haiku-4-5-20251001';
// Eval judge: cheap by default (v1.1). The coach under test stays on COACH_MODEL —
// a pass must certify the system we ship; only the grader is downgraded.
const JUDGE_MODEL = process.env.JUDGE_MODEL || 'claude-haiku-4-5-20251001';
const MOCK = process.env.LLM_PROVIDER === 'mock';

const client = MOCK ? null : new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Join all text blocks; content[0] is not guaranteed to be a text block.
function textOf(res) {
  const t = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (!t) throw new Error(`empty model response (stop_reason=${res.stop_reason})`);
  return t;
}

function extractJson(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in model output');
  return JSON.parse(m[0]);
}

export async function classify(input) {
  if (MOCK) {
    return { category: 'decision', signal: 'calm', frameworks: ['two-by-two', 'second-order-thinking'], stakes: 'medium' };
  }
  const res = await client.messages.create({
    model: SMALL_MODEL,
    max_tokens: 300,
    system: [{ type: 'text', text: CLASSIFIER_SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: input }],
  });
  const c = extractJson(textOf(res));
  // Enforce router rule server-side too: non-calm signals get the checkpoint first.
  if (c.signal !== 'calm' && c.frameworks?.[0] !== 'system-one-system-two') {
    c.frameworks = ['system-one-system-two', ...(c.frameworks || [])].slice(0, 2);
  }
  c.frameworks = (c.frameworks || []).slice(0, 2);
  return c;
}

function coachSystem(classification) {
  return [
    // Static part is cached across all users/sessions.
    { type: 'text', text: COACH_SYSTEM, cache_control: { type: 'ephemeral' } },
    {
      type: 'text',
      text:
        `Session classification: ${JSON.stringify(classification)}\n` +
        frameworkAddendum(classification.frameworks),
    },
  ];
}

const MOCK_REPLY = 'Before optimizing this, one premise to challenge: what makes you sure this is the right question? And then what happens after you get what you asked for?\n\n<artifact type="two-by-two" title="Mock Decision Matrix">\n## 2x2 Matrix\n\nDecision: mock\nX-axis: Cost\nY-axis: Impact\n\n| Quadrant | Meaning | Options |\n| --- | --- | --- |\n| High X / High Y | expensive, high impact | A |\n| High X / Low Y | avoid | B |\n| Low X / High Y | do first | C |\n| Low X / Low Y | ignore | D |\n\nRecommendation: C first.\nWhat could change the recommendation: new cost data.\n</artifact>\n\nNext action: pick one option and name what would change your mind.';

// history: [{role, content}] — full session so far, including the latest user message.
export async function coachReply(classification, history) {
  if (MOCK) return { text: MOCK_REPLY, usage: { input_tokens: 0, output_tokens: 0 } };
  const res = await client.messages.create({
    model: COACH_MODEL,
    max_tokens: 4000,
    system: coachSystem(classification),
    messages: history,
  });
  return { text: textOf(res), usage: res.usage };
}

// Streaming variant: calls onDelta(textChunk) as tokens arrive, resolves with the
// full text. Used by the SSE endpoints; the eval harness keeps coachReply.
export async function coachStream(classification, history, onDelta) {
  if (MOCK) {
    const delay = Number(process.env.MOCK_DELAY_MS || 25);
    for (const chunk of MOCK_REPLY.match(/[\s\S]{1,24}/g)) {
      onDelta(chunk);
      await new Promise((r) => setTimeout(r, delay));
    }
    return { text: MOCK_REPLY, usage: { input_tokens: 0, output_tokens: 0 } };
  }
  const stream = client.messages.stream({
    model: COACH_MODEL,
    max_tokens: 4000,
    system: coachSystem(classification),
    messages: history,
  });
  stream.on('text', onDelta);
  const final = await stream.finalMessage();
  return { text: textOf(final), usage: final.usage };
}

// Pull <artifact ...> blocks out of a coach reply.
// Returns { clean, artifacts: [{type, title, content}] } — clean keeps a placeholder note.
const ARTIFACT_RE = /<artifact\s+type="([^"]+)"\s+title="([^"]+)"\s*>([\s\S]*?)<\/artifact>/g;
export function extractArtifacts(text) {
  const artifacts = [];
  const clean = text.replace(ARTIFACT_RE, (_, type, title, content) => {
    artifacts.push({ type: type.trim(), title: title.trim(), content: content.trim() });
    return `*[Artifact created: ${title.trim()} — see artifact panel]*`;
  }).trim();
  return { clean, artifacts };
}

export async function draftLedgerEntry(history) {
  if (MOCK) {
    return {
      title: 'Mock decision', domain: 'work', decision: 'Choose option C', stakes: 'medium',
      reversibility: 'reversible', time_horizon: '3 months',
      review_date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10),
      context: 'mock', options: 'A, B, C, D', frameworks: ['two-by-two'],
      assumptions: 'mock assumption', risks: 'mock risk', second_order: '', premortem: '',
      confidence: 70,
    };
  }
  const today = new Date().toISOString().slice(0, 10);
  const convo = history.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n');
  const res = await client.messages.create({
    model: COACH_MODEL,
    max_tokens: 1500,
    system: LEDGER_DRAFT_SYSTEM.replace('{{TODAY}}', today),
    messages: [{ role: 'user', content: convo }],
  });
  return extractJson(textOf(res));
}

// Used by the eval harness: judge a transcript against the rubric.
// System prompt is cached (identical across all cases in a run).
// Returns { data, usage, model } so the harness can log cost per call.
export async function judge(system, userContent) {
  if (MOCK) throw new Error('evals require a real API key (unset LLM_PROVIDER=mock)');
  const res = await client.messages.create({
    model: JUDGE_MODEL,
    max_tokens: 1200,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: userContent }],
  });
  return { data: extractJson(textOf(res)), usage: res.usage, model: JUDGE_MODEL };
}
