// ─── value_questions.js — AI drafts for the Business and Management questions ─
//
// The five judgement questions of the Value 3.0 view (the sixth, price, is maths
// in value_engine.js). Two passes, as in the other engines: a search-grounded
// one in prose, then a strict one that may only use what the first found.
//
//   - Sources belong to a QUESTION, not to the company: Gemini says which passage
//     each page supports, and passages are matched to the section they stand in.
//     A question without a source is shown as such.
//   - No search means no draft. An answer from memory reads exactly like a
//     researched one (see gemini.js on one-pass), so it is an error here.
//   - Company figures come from value_data.js and are given to the model. It is
//     told not to bring its own.
// ─────────────────────────────────────────────────────────────────────────────

import { resolveValueInputs } from './value_data.js';
import { yahooCrumb, yahooSummary, sameCompany } from './screener_data.js';
import { cachedValue, TTL } from './screener_cache.js';
import { gemini, parseJson, resolveModel } from './gemini.js';

export const QUESTIONS = [
  { id: 'share', tag: 'Q1', ask: 'Does it have a low share of its market?',
    brief: 'Name the market the company really competes in, its size in money with the year and who estimated it, and the company\'s share. If it has more than one large business, cover the two largest and say which is which. yes = clearly small share (roughly under 10%) of a market it can realistically win more of. partly = 10-30%, or the share differs a lot between its main markets. no = already dominant, or little left to win.' },
  { id: 'market', tag: 'Q2', ask: 'Is that market large and growing?',
    brief: 'Growth of the MARKET, not of the company: expected yearly rate, period and who estimated it. yes = large and growing clearly faster than the economy (roughly 7% a year or more). partly = growing about as fast as the economy, or large but uneven. no = flat or shrinking.' },
  { id: 'moat', tag: 'Q3', ask: 'Does it have a clear competitive advantage?',
    brief: 'Name the kind of advantage (brand, network effect, switching costs, scale or low cost, patents, regulation), the evidence, and the most serious current threat. yes = strong and likely to last ten years. partly = real but narrow, or under serious attack. no = none, or eroding.' },
  { id: 'owners', tag: 'Q4', ask: 'Do managers act like owners?',
    brief: 'Who controls the company (a founder, family or foundation, with its share of capital and votes), what the top managers themselves own, what their bonus and share awards are tied to (per-share results and returns on capital, or just size and adjusted profit), recent insider buying or selling on the open market, and dilution. yes = meaningful ownership and pay tied to per-share value. partly = mixed. no = little ownership and pay that rewards size.' },
  { id: 'drivers', tag: 'Q5', ask: 'Do they understand what drives business value?',
    brief: 'How they decide where money goes: whether they talk about return on capital in letters and calls, the record on acquisitions, whether buybacks happen when shares are cheap, and what heavy investment has returned. yes = clear reasoning and a good record. partly = mixed, or too early to tell. no = poor record or value-destroying deals.' },
];

const VERDICTS = ['yes', 'partly', 'no', 'unknown'];
const MAX_SOURCES = 3;
const WHY_LIMIT = 420;      // characters; php/value_questions.php stores at most 1000

const pct = (a, b) => (a != null && b > 0 ? `${(a / b * 100).toFixed(1)}%` : 'n/a');
const bn = v => (v == null ? 'n/a' : `${(v / 1e9).toFixed(2)}bn`);

/**
 * The company's own figures, as text for the prompt. Yahoo's insider percentage is left out on
 * purpose: given 5.3% for Novo Nordisk, the model credited it to Novo Holdings, which owns far more.
 */
export function figuresText(d) {
  const row = p => `revenue ${bn(p.revenue)}, operating margin ${pct(p.op_income, p.revenue)}, net income ${bn(p.net_income)}, ` +
    `R&D ${pct(p.rd, p.revenue)} of revenue, capex ${pct(p.capex == null ? null : Math.abs(p.capex), p.revenue)}, ` +
    `share-based pay ${pct(p.stock_pay, p.revenue)}`;
  return [
    `All in ${d.currency}.`,
    ...d.years.map(y => `FY${y.year}: ${row(y)}${y.shares ? `, shares ${(y.shares / 1e6).toFixed(0)}m` : ''}`),
    `${d.ttm.basis} to ${d.ttm.end}: ${row(d.ttm)}`,
  ].join('\n');
}

function researchPrompt(d, exchange, day) {
  const who = `${d.company} (ticker ${d.symbol}${exchange ? `, listed on ${exchange}` : ''}, ${d.industry || 'industry unknown'})`;
  return `Research ${who} for a long-term investor. Today is ${day}. Search the web for every section; do not answer from memory.

Research ONLY ${d.company}. Other companies may share a similar name or ticker: ignore them.

The company's own figures, already checked. Use these and do not replace them with others:
${figuresText(d)}

Write exactly five sections, each starting with its tag on a line of its own ([Q1] to [Q5]). At most 110 words per section, plain sentences, concrete figures with their date. Say when something is disputed, is only the company's own claim, or could not be found. Prefer company filings and reports, regulators, central banks and established press over statistics blogs and stock-screener pages.

${QUESTIONS.map(q => `[${q.tag}] ${q.ask}\n${q.brief}`).join('\n\n')}`;
}

/** Research text → { Q1: 'text', … }. Tolerates bold, headings and repeated question text. */
export function splitSections(text) {
  const out = {}, marks = [...String(text).matchAll(/\[(Q[1-5])\]/g)];
  marks.forEach((m, i) => {
    const body = text.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim();
    if (body && !(out[m[1]]?.length > body.length)) out[m[1]] = body;
  });
  return out;
}

/** Which pages back each section, most-used first. */
export function sourcesBySection(sections, grounding) {
  const squash = s => String(s || '').replace(/[\s*#_]+/g, ' ').trim();
  const out = {};
  for (const [tag, body] of Object.entries(sections)) {
    const text = squash(body), count = new Map();
    for (const s of grounding.supports) {
      const part = squash(s.text);
      if (!part || !text.includes(part)) continue;
      for (const i of s.chunks) if (grounding.chunks[i]) count.set(i, (count.get(i) || 0) + 1);
    }
    const seen = new Set();
    out[tag] = [...count].sort((a, b) => b[1] - a[1]).map(([i]) => grounding.chunks[i])
      .filter(c => !seen.has(c.title || c.uri) && seen.add(c.title || c.uri)).slice(0, MAX_SOURCES);
  }
  return out;
}

/**
 * Gemini links go through a Google redirect that stops working after a while, and
 * drafts are kept. Store the page itself; without an address, only the site's name.
 */
async function realLink(source) {
  const title = String(source.title || '').slice(0, 120);
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    let url = source.uri;
    if (/^https:\/\/vertexaisearch\.cloud\.google\.com\//.test(url)) {
      url = (await fetch(url, { redirect: 'manual', signal: ctrl.signal })).headers.get('Location');
    }
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || url.length > 600) return { title, url: null };
    return { title: title || u.hostname, url };
  } catch { return { title, url: null }; }
  finally { clearTimeout(timer); }
}

async function research(d, exchange, env, model, refresh) {
  const day = new Date().toISOString().slice(0, 10);
  return cachedValue(`value-questions:v1:${model}:${d.symbol}:${day}`, TTL.AI_RESEARCH, refresh, async () => {
    let problem;
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await gemini(env, {
        model, prompt: researchPrompt(d, exchange, day), grounded: true,
        temperature: 0.2, thinkingLevel: 'medium', maxOutputTokens: 12288,
      });
      const sections = splitSections(r.text);
      if (!r.grounding.chunks.length) problem = 'the AI answered without searching';
      else if (Object.keys(sections).length < QUESTIONS.length) problem = `the research was incomplete (${r.finishReason})`;
      else {
        const by = sourcesBySection(sections, r.grounding);
        const links = new Map();
        await Promise.all([...new Set(Object.values(by).flat())].map(async s => links.set(s, await realLink(s))));
        const sources = Object.fromEntries(Object.entries(by).map(([k, list]) => [k, list.map(s => links.get(s)).filter(s => s.title)]));
        return { sections, sources, searches: r.searchQueries.length, usage: r.usage };
      }
    }
    throw new Error(`No draft was made: ${problem}. Try again.`);
  });
}

function draftSchema() {
  const props = { company: { type: 'STRING' } };
  for (const q of QUESTIONS) {
    props[`${q.id}_verdict`] = { type: 'STRING', enum: VERDICTS };
    props[`${q.id}_why`] = { type: 'STRING' };
  }
  return { type: 'OBJECT', properties: props, required: Object.keys(props), propertyOrdering: Object.keys(props) };
}

async function structure(d, notes, env, model) {
  const r = await gemini(env, {
    model, schema: draftSchema(), temperature: 0, thinkingLevel: 'low', maxOutputTokens: 8192,
    prompt: `Turn these research notes on ${d.company} into short answers for an investor's checklist.

Use ONLY the notes and the company's own figures below. For each question give:
- verdict: yes, partly, no, or unknown. Use unknown when the notes do not support a judgement. Never pick "partly" to fill a gap.
- why: one or two plain sentences, at most 45 words in total. Lead with the fact that decides it, with its number and year. Name the main reason for doubt when there is one. Everyday words: write "a year" instead of CAGR, "last 12 months" instead of LTM or TTM, and spell out abbreviations an ordinary investor may not know. No praise words, no advice to buy or sell, no citation marks.
In "company", give the full name of the company the notes actually describe.

QUESTIONS
${QUESTIONS.map(q => `${q.id}: ${q.ask} ${q.brief}`).join('\n')}

THE COMPANY'S OWN FIGURES
${figuresText(d)}

NOTES
${QUESTIONS.map(q => `${q.id}:\n${notes[q.tag]}`).join('\n\n')}`,
  });
  return { parsed: parseJson(r), usage: r.usage };
}

/** At most `limit` characters, cut after a sentence when there is one. */
function shorten(text, limit = WHY_LIMIT) {
  const t = String(text || '').replace(/\s*\[[\d,\s]+\]/g, '').trim();
  if (t.length <= limit) return t;
  const cut = t.slice(0, limit), stop = cut.lastIndexOf('. ');
  return stop > limit / 2 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

/**
 * { draft: { symbol, company, model, drafted_at, answers: { share: {verdict, why, sources}, … } }, diagnostics }
 * `gate` resolves once the caller may spend AI calls.
 */
export async function draftQuestions(symbol, env, { model: wanted, refresh = false, gate, onStage = () => {} } = {}) {
  const model = resolveModel(wanted), t0 = Date.now();
  await yahooCrumb().catch(() => {});
  const [d, summary] = await Promise.all([resolveValueInputs(symbol), yahooSummary(symbol)]);
  if (!d.company) throw new Error(`Yahoo has no company name for ${symbol}, so it cannot be researched safely.`);
  onStage('figures', {});
  await gate;

  const notes = await research(d, summary.exchange, env, model, refresh);
  const research_ms = Date.now() - t0;
  onStage('research', { sources: Object.values(notes.sources).flat().length });
  const { parsed, usage } = await structure(d, notes.sections, env, model);
  if (sameCompany(d.company, parsed.company) === false) {
    throw new Error(`The research described ${parsed.company}, not ${d.company}, so it was thrown away. Try again.`);
  }

  const answers = {};
  for (const q of QUESTIONS) {
    const verdict = parsed[`${q.id}_verdict`];
    answers[q.id] = {
      verdict: VERDICTS.includes(verdict) ? verdict : 'unknown',
      why: shorten(parsed[`${q.id}_why`]),
      sources: notes.sources[q.tag] || [],
    };
  }
  return {
    draft: { symbol, company: d.company, model, drafted_at: new Date().toISOString().slice(0, 10), answers },
    diagnostics: { searches: notes.searches, usage: { research: notes.usage, structure: usage }, research_ms, elapsed_ms: Date.now() - t0, notes: notes.sections },
  };
}
