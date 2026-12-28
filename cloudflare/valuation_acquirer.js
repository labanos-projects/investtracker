// ─── valuation_acquirer.js — the valuation of a company that keeps buying others ─
//
// The standard model (valuation_model.js) is earnings per share × a P/E. For a
// serial acquirer that breaks three ways, seen on CHAPTERS Group 2026-12-28:
//
//   - the price paid for businesses is written off through earnings (28% of
//     revenue), so the starting margin is deep in the red;
//   - with a loss there is no trailing P/E, so nothing anchors the exit multiple;
//   - growth is bought, and the model had no place for what it costs.
//
// So here: profit before those write-downs (EBITA), an EV/EBITA exit multiple,
// net debt subtracted, and future purchases that add profit and debt together.
// Everything else keeps the standard model's division of labour: accounts
// decide what was earned, Gemini only what might be.
//
// Depreciation stays a cost, and so does stock pay: "adjusted EBITDA" leaves
// both out, and that is how a target margin gets inflated.
// ─────────────────────────────────────────────────────────────────────────────

import { gemini, parseJson } from './gemini.js';
import { cachedValue, TTL, statsSnapshot } from './screener_cache.js';
import { resolveValueInputs } from './value_data.js';

// Above this, today's EV/EBITA is large because profit is near zero, not
// because the market pays that. Same role as NO_ANCHOR_PE_MAX.
const MAX_USABLE_MULTIPLE = 60;
// Listed serial acquirers that stand in when a company's own profit is too small
// to give a multiple. Yahoo must have their amortisation, or profit is understated.
const PEERS = {
  software: ['CSU.TO', 'TOI.V', 'LMN.V', 'ROP'],
  other:    ['LIFCO-B.ST', 'JDG.L', 'ROP', 'CSU.TO'],
};
const MIN_PEERS = 3;
const DEBT_WARN = 4;              // base-case net debt in year 5, times EBITA
const FUTURE_DEALS_WARN = 1 / 3;  // share of base value from purchases not made yet
const MARGIN_LEAP_WARN = 1.5;     // base target margin against today's

/**
 * True for a company that buys others every year. Same rule as valueAcquirer()
 * in value_engine.js (a test checks that they agree), so a company is not a
 * serial acquirer in one view and an ordinary one in the other.
 * @param d the answer of resolveValueInputs()
 */
export function isSerialAcquirer(d) {
  const ys = d.years.filter(y => y.revenue > 0);
  const bought = ys.filter(y => Math.abs(y.acquisitions || 0) >= 0.05 * y.revenue).length;
  return ys.length >= 3 && bought >= ys.length - 1 && d.ttm.revenue > 0 && (d.ttm.amortisation || 0) >= 0.05 * d.ttm.revenue;
}

const M = v => (v == null ? null : v / 1e6);
const round = (v, p = 2) => (v == null || !isFinite(v) ? null : Math.round(v * 10 ** p) / 10 ** p);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** What the projection stands on. Millions, in the currency of the quote. */
export function acquirerBasis(d) {
  const t = d.ttm;
  if (t.op_income == null) throw new Error(`No operating profit found for ${d.symbol}.`);
  if (d.balance.debt == null) throw new Error(`No debt figure found for ${d.symbol}, and a company that buys others can't be valued without it.`);
  if (!(d.mktcap > 0 && d.price > 0)) throw new Error(`No market value found for ${d.symbol}.`);
  const revenue = M(t.revenue), ebita = M(t.op_income + (t.amortisation || 0));
  const debt = M(d.balance.debt), netDebt = debt - (M(d.balance.cash) || 0);
  const taxKnown = t.tax_rate >= 0.10 && t.tax_rate < 0.40;
  const interest = Math.max(0, -(M(t.net_interest) || 0));
  return {
    method: 'acquirer',
    as_of: t.end, period: t.basis,
    revenue: round(revenue), op_income: round(M(t.op_income)), amortisation: round(M(t.amortisation || 0)), ebita: round(ebita),
    net_debt: round(netDebt), shares: round(M(d.mktcap / d.price), 4),
    interest_rate: round(debt > 0 && interest > 0 ? clamp(interest / debt, 0.03, 0.09) : 0.05, 4),
    tax_rate: round(taxKnown ? t.tax_rate : 0.25, 4), tax_assumed: !taxKnown,
    outside_share: 0,
    ev_ebita: ebita > 0 ? round((M(d.mktcap) + netDebt) / ebita, 1) : null,
  };
}

// ─── The projection, mirrored in acquirer_engine.js ──────────────────────────

export function projectAcquirer(sc, b) {
  const n = Number(sc.proj_years) || 5;
  const growth = Number(sc.rev_growth), target = Number(sc.tgt_om), keep = Number(sc.op_conv);
  const spend = Number(sc.acq_spend) || 0, paid = Number(sc.acq_multiple) || 0;
  const mine = 1 - (Number(b.outside_share) || 0);
  const om0 = Number(b.ebita) / Number(b.revenue);
  let rev = Number(b.revenue), debt = Number(b.net_debt), shares = Number(b.shares);
  const rows = [];
  for (let i = 1; i <= n; i++) {
    const om = om0 + (target - om0) * (i / n);
    const organic = rev * (1 + growth);
    // The year's cash: own share of profit, less interest, less tax. This
    // year's purchases have not contributed yet.
    const before = organic * om * mine - Math.max(0, debt) * Number(b.interest_rate);
    debt += spend - (before > 0 ? before * keep : before);
    // A business bought at `paid` times its profit brings spend / paid in
    // profit once it runs at the target margin.
    rev = organic + (spend > 0 && paid > 0 && target > 0 ? spend / (paid * target) : 0);
    shares *= 1 + Number(sc.shr_chg);
    rows.push({ year: i, rev, om, ebita: rev * om, spend, net_debt: debt, shares });
  }
  return rows;
}

/** Fair value per share: own share of year-5 profit × exit multiple, less net debt, discounted. */
export function calcAcquirerFV(sc, rows, b) {
  const last = rows[rows.length - 1];
  const discount = Math.pow(1 + (Number(sc.disc_rt) || 0.08), rows.length);
  const mine = 1 - (Number(b.outside_share) || 0);
  let sum = 0, weights = 0;
  for (const m of (Array.isArray(sc.multiples) ? sc.multiples : [])) {
    const equity = Math.max(0, last.ebita * mine * Number(m.multiple) - last.net_debt);
    sum += equity / last.shares / discount * Number(m.weight);
    weights += Number(m.weight);
  }
  const fv = weights > 0 ? sum / weights : 0;
  return { fv, buyTarget: fv * (1 - Number(sc.mos || 0.20)) };
}

/** The same scenario with no further purchases: what the businesses owned today are worth. */
export function acquirerOwnedFV(sc, b) {
  const without = { ...sc, acq_spend: 0 };
  return calcAcquirerFV(without, projectAcquirer(without, b), b).fv;
}

// ─── Research and assumptions ────────────────────────────────────────────────

const usable = b => (b.ev_ebita > 0 && b.ev_ebita <= MAX_USABLE_MULTIPLE ? b.ev_ebita : null);

/** Low, high and median of the peers that have a usable multiple; null when too few do. */
export function peerRange(peers) {
  const v = peers.map(p => p.multiple).filter(m => m > 0 && m <= MAX_USABLE_MULTIPLE).sort((a, b) => a - b);
  if (v.length < MIN_PEERS) return null;
  const mid = v.length / 2;
  return { low: v[0], high: v[v.length - 1], median: round((v[Math.ceil(mid) - 1] + v[Math.floor(mid)]) / 2, 1), basis: 'peers' };
}

/**
 * What comparable acquirers trade at TODAY, from the same source and by the same
 * definition as everything else here. Not asked of the AI: on 2026-12-28 it put
 * Constellation at 28-34x for CHAPTERS' sake, when it traded at 12.2x.
 * One at a time, because Yahoo refuses bursts.
 */
async function livePeers(d) {
  const peers = [];
  for (const symbol of PEERS[/^Software/.test(d.industry || '') ? 'software' : 'other']) {
    if (symbol === d.symbol) continue;
    const p = await resolveValueInputs(symbol).catch(() => resolveValueInputs(symbol)).catch(() => null);
    if (!p || p.ttm.amortisation == null) continue;
    try { peers.push({ symbol, multiple: acquirerBasis(p).ev_ebita }); } catch { /* a figure is missing: leave it out */ }
  }
  return peers;
}

/** The two machine-readable lines at the end of the research. */
export function parseResearch(text) {
  const r = text.match(/EV_EBITA_RANGE:\W*low\s*=\s*([\d.]+)x?[\s,;]+high\s*=\s*([\d.]+)x?[\s,;]+median\s*=\s*([\d.]+)x?/i);
  const o = text.match(/OUTSIDE_OWNERS:\W*([\d.]+)\s*%?/i);
  const range = r ? { low: +r[1], high: +r[2], median: +r[3], basis: 'own' } : null;
  return {
    range: range && range.median > 0 ? range : null,
    outside: o && +o[1] < 90 ? +o[1] / 100 : null,
  };
}

/**
 * The most the base case may exit at. Today's multiple is deflated by the
 * margin improvement already assumed (see the standard model); the observed
 * median is not, because it is a multiple of ordinary profit.
 */
export function acquirerCeiling(b, range, targetMargin) {
  const today = usable(b);
  const uplift = Math.max(1, targetMargin / (b.ebita / b.revenue));
  const limits = [today === null ? null : today / (isFinite(uplift) ? uplift : 1), range?.median ?? null].filter(v => v > 0);
  return limits.length ? Math.min(...limits) : null;
}

const yearLines = (d, ccy) => d.years.map(y =>
  `  FY${y.year}: revenue ${round(M(y.revenue), 1)}M ${ccy}, operating profit ${round(M(y.op_income), 1) ?? 'n/a'}M, ` +
  `amortisation ${round(M(y.amortisation), 1) ?? 'n/a'}M, spent on acquisitions ${y.acquisitions == null ? 'n/a' : round(Math.abs(M(y.acquisitions)), 1) + 'M'}`).join('\n');

const baselineText = (b, ccy) =>
  `revenue ${b.revenue}M ${ccy}, operating profit ${b.op_income}M, amortisation ${b.amortisation}M, ` +
  `so EBITA (operating profit before amortisation) ${b.ebita}M, a margin of ${(b.ebita / b.revenue * 100).toFixed(1)}%. ` +
  `Net debt ${b.net_debt}M. Shares ${b.shares.toFixed(1)}M.`;

const peerLine = peers => (peers.length ? `Comparable acquirers today (EV/EBITA, live): ${peers.map(p => `${p.symbol} ${p.multiple}x`).join(', ')}.\n` : '');

async function research(d, b, peers, env, refresh, model) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `valuation-acquirer:v2:${model}:${d.symbol}:${day}`;
  const produce = async () => {
    const { text, sources, finishReason } = await gemini(env, {
      model, grounded: true, maxOutputTokens: 8192, temperature: 0.2, thinkingLevel: 'medium',
      prompt:
`You are an equity analyst preparing assumptions for a 5-year valuation of ${d.symbol}${d.company ? ` (${d.company})` : ''}, a company that grows by buying other businesses. Today is ${day}.

The figures below are resolved from the accounts. Do not restate or correct them. Research what happens NEXT.

## Accounts
${yearLines(d, d.currency)}
Last 12 months to ${b.as_of}: ${baselineText(b, d.currency)}
Share price ${d.price} ${d.currency}, market value ${round(M(d.mktcap), 0)}M. EV/EBITA today: ${usable(b) ? b.ev_ebita + 'x' : 'not meaningful, profit is near zero'}.
${peerLine(peers)}
## Research these, citing recent sources
1. ORGANIC growth: how fast do the businesses already owned grow, without new purchases? Keep it apart from total growth.
2. Purchases: how much has been spent per year lately, how much does management plan, and how is it funded?
3. Price paid: what multiple of EBITA (or EBITDA, say which) does it pay for the businesses it buys?
4. Profitability: the company's own adjusted profit measure and guidance. State what it leaves out (stock pay, transaction costs, earn-outs, capitalised software, depreciation) and how large that is. What EBITA margin could the group reach with stock pay and depreciation counted as costs?
5. Multiple: what EV/EBITA has this company traded at over the last five years? If its own profit was too small for that to mean anything, say so; do not use other companies' multiples instead.
6. Outside owners: do managers or sellers keep stakes in the subsidiaries, and what part of the group's profit belongs to them?
7. What would have to go wrong for the bear case, and right for the bull case?

Be concrete and quantitative. If a figure is unavailable, say so rather than supplying a confident number.
LENGTH: at most 700 words in total. The reply is parsed, not read.

FINALLY, end your reply with exactly these two lines:
EV_EBITA_RANGE: low=<number> high=<number> median=<number>
OUTSIDE_OWNERS: <percent of group operating profit that belongs to outside owners, as a number>
Write "unknown" after the colon for a line you cannot establish from the sources. Emit both lines even if everything above has to be cut short.`,
    });
    return { notes: text, sources, finishReason, ...parseResearch(text) };
  };
  const out = await cachedValue(key, TTL.AI_RESEARCH, refresh, produce);
  // A reply without the range must not be kept for the day (see valuation_model.js),
  // unless the peers supply it anyway.
  return out.range || peers.length ? out : cachedValue(key, TTL.AI_RESEARCH, true, produce);
}

const NUM = { type: 'NUMBER' };
const FIELDS = ['scenario_weight', 'rev_growth', 'tgt_om', 'acq_spend', 'acq_multiple', 'shr_chg', 'disc_rt', 'mos'];
const SCHEMA = {
  type: 'OBJECT', required: ['scenarios'],
  properties: { scenarios: { type: 'ARRAY', items: {
    type: 'OBJECT',
    required: ['scenario', ...FIELDS, 'multiples', 'rationale'],
    properties: {
      scenario: { type: 'STRING' },
      ...Object.fromEntries(FIELDS.map(f => [f, NUM])),
      multiples: { type: 'ARRAY', items: { type: 'OBJECT', properties: { multiple: NUM, weight: NUM }, required: ['multiple', 'weight'] } },
      rationale: { type: 'STRING' },
    },
  } } },
};

/** What is missing or unusable in the assumptions. Empty = good. */
export function acquirerProblems(parsed) {
  const problems = [];
  for (const w of ['bear', 'base', 'bull']) {
    const sc = (parsed?.scenarios || []).find(s => String(s.scenario).toLowerCase() === w);
    if (!sc) { problems.push(`${w}: scenario absent`); continue; }
    for (const f of FIELDS) if (!Number.isFinite(sc[f])) problems.push(`${w}: ${f} missing`);
    if (!(sc.multiples || []).some(m => m.multiple > 0 && m.weight > 0)) problems.push(`${w}: no usable multiples`);
    for (const f of ['rev_growth', 'tgt_om', 'shr_chg', 'disc_rt', 'mos']) if (Math.abs(sc[f]) >= 1) problems.push(`${w}: ${f} must be a decimal fraction`);
    if (sc.acq_spend < 0) problems.push(`${w}: acq_spend is negative`);
    if (sc.acq_spend > 0 && !(sc.acq_multiple >= 3)) problems.push(`${w}: acq_multiple below 3`);
  }
  return problems;
}

async function assumptions(d, b, found, env, model) {
  const { range } = found, today = usable(b), om = b.ebita / b.revenue;
  const anchor = [
    range && `${range.basis === 'own' ? 'EV/EBITA of this company over five years' : 'EV/EBITA of comparable listed acquirers today, from live figures'}: low ${range.low}x, median ${range.median}x, high ${range.high}x.`,
    today ? `This company today: ${today}x.` : 'This company today: not meaningful, its profit is near zero.',
    !range && 'No range could be established, so today’s multiple is an UNVERIFIED anchor. Stay well below it.',
  ].filter(Boolean).join(' ');
  const limits = [
    range && `${range.median}x`,
    today && `${today}x × (${(om * 100).toFixed(1)}% / your tgt_om) when tgt_om is above today's margin, otherwise ${today}x`,
  ].filter(Boolean).join(', and must not exceed ');

  const prompt = retry =>
(retry ? `Your previous reply was rejected: ${retry}. Return all three scenarios, complete.\n\n` : '') +
`Turn the research notes below into bear/base/bull assumptions for a 5-year valuation of ${d.symbol}, a company that buys other businesses.

## Baseline (last 12 months to ${b.as_of}, from the accounts, fixed)
${baselineText(b, d.currency)}

## Multiple anchor
${anchor}

## How the numbers are used
Each year revenue grows by rev_growth, and acq_spend buys businesses at acq_multiple times their EBITA. The spending is added to net debt; profit after interest and tax pays debt down. The EBITA margin moves in a straight line from today's to tgt_om over five years. Value = year-5 EBITA x exit multiple, less net debt, per share, discounted at disc_rt.

## Rules
- Exactly three scenarios: bear, base, bull. scenario_weight must sum to 1.0.
- rev_growth, tgt_om, shr_chg, disc_rt, mos are DECIMAL FRACTIONS (0.12 = 12%).
- rev_growth is ORGANIC growth only. Bought growth comes from acq_spend; putting it in both counts it twice.
- acq_spend is in millions of ${d.currency} per year, the same amount every year, and at a level that profit and reasonable borrowing can fund: base-case net debt in year 5 should stay below about three times EBITA.
- acq_multiple is the price per unit of EBITA, NOT EBITDA or adjusted EBITDA. If the notes only give an EBITDA multiple, raise it to match.
- tgt_om is the EBITA margin with stock pay, depreciation and recurring integration costs counted as costs. The company's adjusted EBITDA margin is NOT this number; it must come out lower.
- shr_chg is yearly dilution from stock pay (negative = buybacks). Do not include share issues that fund purchases.
- Up to 5 exit multiples of EV/EBITA per scenario, weights summing to 1.0.
- MULTIPLE CEILING (hard rule): the base case's weighted-average exit multiple must not exceed ${limits}. The bear case must be below the base case. The bull case may exceed the base${range ? ` but not ${range.high}x` : ''}.
- Take multiples from the anchor above. If the notes quote other ones, the anchor wins.
- Remember the size at exit: a larger company that finds fewer purchases at the old price deserves a lower multiple.
- disc_rt: roughly 0.10 bear, 0.09 base, 0.09 bull; more for heavy debt or a very small company.
- mos: roughly 0.30 bear, 0.20 base, 0.15 bull.
- rationale: ONE sentence, 200 characters maximum.

## Research notes
${found.notes}`;

  let problems = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const parsed = parseJson(await gemini(env, {
      model, schema: SCHEMA, maxOutputTokens: 16384, temperature: 0.1, thinkingLevel: 'medium',
      prompt: prompt(problems.join('; ')),
    }));
    problems = acquirerProblems(parsed);
    if (!problems.length) return parsed.scenarios;
  }
  throw new Error(`Gemini returned incomplete assumptions for ${d.symbol} after 2 attempts: ${problems.join('; ')}`);
}

// ─── Assemble ────────────────────────────────────────────────────────────────

/** Gemini's scenarios → stored ones, with weights that sum to 1. */
function clean(raw, b, price) {
  const list = ['bear', 'base', 'bull'].map(w => raw.find(s => String(s.scenario).toLowerCase() === w));
  const total = list.reduce((a, s) => a + Math.max(0, s.scenario_weight), 0);
  return list.map((s, i) => {
    const mults = s.multiples.filter(m => m.multiple > 0 && m.weight > 0);
    const sum = mults.reduce((a, m) => a + m.weight, 0);
    return {
      scenario: ['bear', 'base', 'bull'][i],
      scenario_weight: total > 0 ? Math.max(0, s.scenario_weight) / total : 1 / 3,
      current_price: price,
      rev_growth: s.rev_growth, tgt_gm: null, tgt_om: s.tgt_om,
      op_conv: 1 - b.tax_rate, shr_chg: s.shr_chg,
      acq_spend: s.acq_spend, acq_multiple: s.acq_multiple,
      proj_years: 5, disc_rt: s.disc_rt > 0 ? s.disc_rt : 0.09, mos: s.mos > 0 ? s.mos : 0.20,
      multiples: mults.map(m => ({ multiple: m.multiple, weight: m.weight / sum })),
    };
  });
}

/** Values and warnings for finished scenarios. Pure, so it can be tested without the AI. */
export function assessAcquirer(scenarios, b, range, price) {
  const per = {};
  let blended = 0;
  for (const sc of scenarios) {
    const rows = projectAcquirer(sc, b), last = rows[rows.length - 1];
    const { fv } = calcAcquirerFV(sc, rows, b);
    per[sc.scenario] = {
      fv: round(fv), fv_without_new_deals: round(acquirerOwnedFV(sc, b)),
      terminal_ebita: round(last.ebita, 1), terminal_net_debt: round(last.net_debt, 1),
      avg_exit_multiple: round(sc.multiples.reduce((a, m) => a + m.multiple * m.weight, 0), 1),
    };
    blended += fv * sc.scenario_weight;
  }
  const base = scenarios.find(s => s.scenario === 'base'), p = per.base;
  const ceiling = acquirerCeiling(b, range, base.tgt_om);
  const flags = [];
  if (blended > 2 * price) flags.push('implausible_upside');
  if (ceiling !== null && p.avg_exit_multiple > ceiling * 1.01) flags.push('acquirer_multiple_above_ceiling');
  if (!range) flags.push('acquirer_no_multiple_range');
  if (base.tgt_om > MARGIN_LEAP_WARN * (b.ebita / b.revenue)) flags.push('acquirer_margin_leap');
  if (p.terminal_net_debt > DEBT_WARN * Math.max(0, p.terminal_ebita)) flags.push('acquirer_high_debt');
  if (p.fv > 0 && 1 - p.fv_without_new_deals / p.fv > FUTURE_DEALS_WARN) flags.push('acquirer_future_deals');
  return { per_scenario: per, blended, ceiling, flags };
}

/**
 * The valuation of a serial acquirer, in the shape generateValuation() returns.
 * @param d      resolveValueInputs() for the symbol
 * @param inputs resolveValuationInputs(), for the filed years shown beside it
 */
export async function generateAcquirer(d, inputs, env, { portfolioId, refresh, model, gate, onStage, timed, timing, t0 }) {
  const b = acquirerBasis(d), price = d.price;
  await gate;                       // a verified login, before any paid AI call
  const peers = usable(b) ? [] : await timed('peers_ms', livePeers(d));
  const found = { ...await timed('research_ms', research(d, b, peers, env, refresh, model)) };
  // Near-zero profit gave no meaningful multiple in the past either, so the
  // company's "own" range is not used then.
  if (!usable(b)) found.range = peerRange(peers);
  onStage('research', { sources: found.sources.length });
  if (!found.range && !usable(b)) {
    throw new Error(`${d.symbol}'s own profit is too small to give a multiple, and live multiples were found for only ${peers.length} comparable companies. Refusing to model without an anchor for the exit multiple. Try again later.`);
  }
  b.outside_share = found.outside ?? 0;

  const raw = await timed('structure_ms', assumptions(d, b, found, env, model));
  const scenarios = clean(raw, b, price);
  const { per_scenario, blended, ceiling, flags } = assessAcquirer(scenarios, b, found.range, price);
  if (found.outside === null) flags.push('acquirer_outside_owners_unknown');
  if (inputs.reconciliation.status === 'warn') flags.push('share_count_drift');

  const today = new Date().toISOString().slice(0, 10);
  const year = r => ({ fiscal_year: r.fiscal_year, revenue: r.revenue, gross_profit: r.gross_profit, op_income: r.op_income, net_income: r.net_income, shares: r.shares });
  const diagnostics = {
    ...inputs.diagnostics,
    method: 'acquirer', per_scenario,
    blended_fv: round(blended), upside: round(blended / price - 1, 3),
    ev_ebita_today: b.ev_ebita, ev_ebita_range: found.range, ev_ebita_peers: peers, base_multiple_ceiling: round(ceiling, 1),
    research_finish_reason: found.finishReason || null, ai_model: model,
    rationales: Object.fromEntries(raw.map(s => [String(s.scenario).toLowerCase(), s.rationale || ''])),
    sources: found.sources, elapsed_ms: Date.now() - t0, timing, cache: statsSnapshot(),
  };
  const quality = flags.length ? 'warn' : 'ok';
  const payload = {
    portfolio_id: portfolioId, ticker: d.symbol, model_date: today, currency: d.currency,
    notes: `AI-generated ${today} with the method for companies that keep buying others: figures from the accounts, 12 months to ${b.as_of}, ` +
      `assumptions from search-grounded ${model}. Price ${price} ${d.currency}.` +
      (flags.length ? ` FLAGS: ${flags.join(', ')}.` : '') +
      (found.sources.length ? ` Sources: ${found.sources.slice(0, 4).join(' ')}` : ''),
    data_quality: quality, flags, diagnostics, basis: b,
    actuals: inputs.actuals.map((r, i) => ({ label: ['Y-2', 'Y-1', 'Y0'][i + (3 - inputs.actuals.length)], ...year(r) })),
    scenarios, history: inputs.history.map(year),
  };
  return { payload, quality, flags, blocked: null, sources: found.sources, diagnostics };
}
