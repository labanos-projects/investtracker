// ─── value_engine.js — buckets, three prices and the 5% test ─────────────────
//
// Plain JavaScript, no React: value.js draws it, tests/value_engine.test.mjs
// checks it. Input is the Worker's ?value_view= answer (cloudflare/value_data.js).
//
// The method is Adam Seessel's in "Where the Money Is":
//   1.0 (Graham)  price against assets
//   2.0 (Buffett) price against the earnings of today
//   3.0 (Seessel) price against earnings power: revenue about three years out at
//                 the margin the business could earn when mature
//   and the price must give an earnings yield of at least 5% (20×).
// The buckets, their limits and the bank test are ours, not his.

const VALUE_HURDLE = 5;      // % earnings yield
const VALUE_NEAR   = 0.5;    // within this of the hurdle = "on the line"
const VALUE_YEARS  = 3;

const VALUE_BUCKETS = {
  reinvesting: { label: 'Reinvesting',             why: 'Spends heavily on R&D or marketing while it grows, so today’s profit understates it. Uses growth three years ahead and a mature margin.' },
  compounder:  { label: 'Steady compounder',       why: 'Today’s margin is close to what the business earns. Uses growth three years ahead at that margin.' },
  cyclical:    { label: 'Asset-heavy or cyclical', why: 'One year says little here. Uses today’s sales at the average margin of recent years, with no growth counted.' },
  bank:        { label: 'Bank or insurer',         why: 'Debt is the raw material, so margins and capex say nothing. Uses average earnings, or the last 12 months when profit has risen every year, with book value and return on equity.' },
  early:       { label: 'Not earning yet',         why: 'There are no earnings to put a price on yet, so no price test is shown.' },
};

const valueNum = v => (typeof v === 'number' && isFinite(v) ? v : null);
const valueClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * A serial acquirer (Constellation Software, Roper, CHAPTERS) buys companies every
 * year and writes off what it paid as amortisation, which hides what the businesses
 * earn. True when purchases were at least 5% of revenue in every year but one, over
 * at least three years, and amortisation is at least 5% of revenue. One big deal
 * (Broadcom and VMware) does not make a serial acquirer.
 */
function valueAcquirer(d) {
  const ys = d.years.filter(y => y.revenue > 0);
  const bought = ys.filter(y => Math.abs(y.acquisitions || 0) >= 0.05 * y.revenue).length;
  return ys.length >= 3 && bought >= ys.length - 1 && d.ttm.revenue > 0 && (d.ttm.amortisation || 0) >= 0.05 * d.ttm.revenue;
}

/** Operating profit of one period, before amortisation for a serial acquirer. */
function valueOperating(d, period) {
  const op = valueNum(period.op_income);
  return op !== null && valueAcquirer(d) ? op + (period.amortisation || 0) : op;
}

/** What the bucket rules look at. Shares are fractions; null = unknown. */
function valueTraits(d) {
  const t = d.ttm, rev = t.revenue > 0 ? t.revenue : null;
  const share = v => (rev && valueNum(v) !== null ? v / rev : null);
  const ys = d.years.filter(y => y.revenue > 0);
  const growth = ys.length >= 3
    ? Math.pow(ys[ys.length - 1].revenue / ys[0].revenue, 1 / (ys[ys.length - 1].year - ys[0].year)) - 1 : null;
  const drops = ys.slice(1).map((y, i) => y.revenue / ys[i].revenue - 1);
  const op = valueOperating(d, t);
  const margins = ys.filter(y => valueNum(y.op_income) !== null).map(y => valueOperating(d, y) / y.revenue);
  // The slower of the average and the latest year: a company that has just lost
  // pace (Novo Nordisk: 20% a year, then 6%) must not be rolled forward on its past.
  const pace = growth === null ? null : Math.min(growth, drops[drops.length - 1]);
  const invest = (t.rd == null && t.marketing == null) ? null : share((t.rd || 0) + (t.marketing || 0));
  return {
    growth, pace, invest,
    // Share of gross profit spent on running and growing the business.
    opex: t.gross > 0 && op !== null ? 1 - op / t.gross : null,
    margin: share(op),
    gross: share(t.gross),
    capex: t.capex == null ? null : share(Math.abs(t.capex)),
    worstYear: drops.length ? Math.min(...drops) : null,
    avgMargin: margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : null,
    lowMargin: margins.length >= 3 ? Math.min(...margins) : null,
    // The largest fall from an earlier year's margin, the last twelve months included.
    // A fall, not a range: NVIDIA's climb from 21% to 66% is not a cycle.
    marginFall: margins.length >= 3 ? Math.max(...[...margins, share(op)].map((m, i, all) => m === null ? 0 : Math.max(...all.slice(0, i + 1)) - m)) : null,
  };
}

/**
 * A bank whose net profit rose in every fiscal year and again in the last twelve
 * months (Nu Holdings: a loss in 2022, 3.9bn now). An average of those years
 * describes a much smaller bank, so it is measured on the last twelve months.
 */
function valueRisingBank(d) {
  const ni = [...d.years, d.ttm].map(p => valueNum(p.net_income));
  return d.years.length >= 3 && ni.every((v, i) => v !== null && (i === 0 || v > ni[i - 1])) && d.ttm.net_income > 0;
}

/** Signs that sales or profit come and go with a cycle. Limits: docs/VALUE_VIEW.md. */
function valueCycleSigns(t) {
  // Heavy capex alone is not a cycle: it counts when sales have also stalled.
  return [t.worstYear <= -0.08, t.marginFall >= 0.20, t.capex >= 0.20 && t.worstYear < 0.05].filter(Boolean).length;
}

/** The bucket the numbers point to. Order matters: the first match wins. `ignoreCycle` skips the cyclical rule. */
function valueBucket(d, ignoreCycle = false) {
  const t = valueTraits(d), ind = d.industry || '';
  if (/^(Banks|Insurance)/.test(ind) && !/Brokers/.test(ind)) return 'bank';
  if (t.margin === null) return d.ttm.net_income > 0 ? 'bank' : 'early';
  // Some companies do not report R&D as such (Amazon: "technology and
  // infrastructure"), so there a high share of gross profit spent counts instead.
  const spends = t.invest >= 0.15 || (d.ttm.rd == null && t.gross >= 0.40 && t.opex >= 0.60);
  const reinvests = spends && t.growth >= 0.10;
  if (t.margin < 0 && !(reinvests && t.margin > -0.30)) return 'early';
  // Drug companies' R&D mostly replaces expiring patents: a cost, not hidden profit.
  if (reinvests && !/^(Drug|Biotech)/.test(ind)) return 'reinvesting';
  if (!ignoreCycle && valueCycleSigns(t) > 0) return 'cyclical';
  return 'compounder';
}

/**
 * The other bucket that fits a borderline company, or null. Two cases, both about
 * whether growth may be counted: a cyclical company with a single sign of a cycle that
 * has still grown 10% a year (TSMC), and a growing one whose margin is 20 points above
 * its recent low (NVIDIA).
 */
function valueOtherBucket(d, auto) {
  const t = valueTraits(d);
  if (auto === 'cyclical') return valueCycleSigns(t) === 1 && t.growth >= 0.10 ? valueBucket(d, true) : null;
  return valueMarginPeak(t) && (auto === 'compounder' || auto === 'reinvesting') ? 'cyclical' : null;
}

/** Today's margin is 20 points or more above the lowest recent year, which was not a loss. */
const valueMarginPeak = t => t.lowMargin > 0 && t.margin - t.lowMargin >= 0.20;

/** Starting points for the two sliders, in %, each with the reason shown under it. */
function valueStart(d, bucket) {
  if (bucket === 'bank') return { growth: 0, growthNote: 'none is counted until you set it', margin: 0, marginNote: '' };
  const t = valueTraits(d), r = v => Math.round(v * 200) / 2;   // to 0.5 %
  const cap = bucket === 'reinvesting' ? 0.30 : 0.15;
  const bought = valueAcquirer(d);          // growth that was paid for is not free
  const today = bought ? 'today’s margin, before amortisation' : 'today’s margin';
  const gNote = bought ? 'past growth was largely bought, so none is counted; set the growth you expect without new purchases'
    : t.pace === null ? 'no usable sales history, so none is counted'
    : t.pace > cap ? `held at ${cap * 100}%; recent pace is ${Math.round(t.pace * 100)}%`
    : t.pace < 0 ? 'sales have been falling, so none is counted'
    : t.pace < t.growth ? 'the latest fiscal year, slower than the average' : 'average of recent fiscal years';
  const g = bought ? 0 : valueClamp(t.pace ?? 0, 0, cap);
  if (bucket === 'cyclical') return { growth: 0, growthNote: 'no growth is counted here', margin: r(Math.max(0, t.avgMargin ?? t.margin ?? 0)), marginNote: 'average of recent fiscal years' };
  if (bucket === 'reinvesting') {
    const mature = Math.min(0.35, (t.gross ?? 0) / 2);
    return mature > (t.margin ?? 0)
      ? { growth: r(g), growthNote: gNote, margin: r(mature), marginNote: 'assumed: half the gross margin, at most 35%' }
      : { growth: r(g), growthNote: gNote, margin: r(t.margin), marginNote: today };
  }
  return { growth: r(g), growthNote: gNote, margin: r(Math.max(0, t.margin ?? 0)), marginNote: today };
}

/**
 * The view for one company. `growth` and `margin` are the slider values in %.
 * Multiples are null when there is nothing meaningful to show (losses,
 * negative tangible book, no market cap).
 */
function valueView(d, bucket, { growth, margin }) {
  const t = d.ttm, cap = d.mktcap;
  const times = v => (cap > 0 && v > 0 ? cap / v : null);
  const yieldOf = v => (cap > 0 && valueNum(v) !== null ? (v / cap) * 100 : null);
  const taxKnown = t.tax_rate >= 0.10 && t.tax_rate < 0.40;
  const tax = taxKnown ? t.tax_rate : 0.21;
  const interest = Math.min(0, t.net_interest || 0);            // cost of debt; interest earned is left out
  const afterTax = op => (op + interest) * (1 - tax);

  const out = { tax, taxKnown, assets: times(d.balance.tangible_book), roe: null, clean: null, power: null, earnYield: null, neededMargin: null };

  if (bucket === 'bank') {
    const ni = d.years.map(y => y.net_income).filter(v => valueNum(v) !== null);
    const avg = ni.length ? ni.reduce((a, b) => a + b, 0) / ni.length : null;
    out.clean = times(t.net_income);
    out.rising = valueRisingBank(d);
    const power = out.rising ? t.net_income * Math.pow(1 + growth / 100, VALUE_YEARS) : avg;
    out.power = times(power);
    out.earnYield = yieldOf(power);
    out.roe = d.balance.equity > 0 && valueNum(t.net_income) !== null ? t.net_income / d.balance.equity : null;
    out.period = d.years.length ? [d.years[0].year, d.years[d.years.length - 1].year] : null;
  } else {
    const op = valueOperating(d, t);
    if (op !== null) out.clean = times(afterTax(op));
    if (bucket !== 'early' && t.revenue > 0) {
      const sales = t.revenue * Math.pow(1 + growth / 100, VALUE_YEARS);
      const power = afterTax(sales * margin / 100);
      out.power = times(power);
      out.earnYield = yieldOf(power);
      if (cap > 0) out.neededMargin = ((VALUE_HURDLE / 100 * cap) / (1 - tax) - interest) / sales * 100;
    }
  }
  const y = out.earnYield;
  out.verdict = y === null ? 'none' : y >= VALUE_HURDLE + VALUE_NEAR ? 'pass' : y >= VALUE_HURDLE - VALUE_NEAR ? 'near' : 'fail';
  return out;
}

/** Things the reader should know before trusting the figures, in plain words. */
function valueWarnings(d, bucket, view) {
  const t = valueTraits(d), w = [], x = v => v.toFixed(1).replace('.', ',') + '×', p = v => Math.round(v * 100) + '%';
  if (bucket !== 'bank' && d.pe_reported > 0 && view.clean / d.pe_reported > 1.25 && d.ttm.unusual > 0.15 * d.ttm.net_income)
    w.push(`The reported P/E of ${x(d.pe_reported)} looks cheaper than the business is: net income includes one-off or investment gains. On operating profit it is ${x(view.clean)}.`);
  if (bucket !== 'bank' && bucket !== 'early' && t.capex >= 0.20 && d.ttm.depreciation > 0 && Math.abs(d.ttm.capex) > 2 * d.ttm.depreciation)
    w.push(`Capex is ${p(t.capex)} of revenue and more than twice depreciation. Depreciation will catch up, so today’s margin may not last.`);
  if (bucket === 'bank' && view.clean && view.power && view.power / view.clean > 1.4)
    w.push(`Earnings were much lower in the early years of the average. On the last 12 months alone the yield is ${(100 / view.clean).toFixed(1).replace('.', ',')}%.`);
  if ((bucket === 'compounder' || bucket === 'reinvesting') && valueMarginPeak(t))
    w.push(`The operating margin is ${p(t.margin)}, up from ${p(t.lowMargin)} within a few years. If it falls back, so does the yield${view.neededMargin > 0 && view.neededMargin < t.margin * 100 ? `: at this growth it drops below ${VALUE_HURDLE}% once the margin is under ${Math.round(view.neededMargin)}%` : ''}.`);
  if (bucket === 'bank' && view.rising)
    w.push('Profit has risen every year, so the test uses the last 12 months instead of an average. Good years can hide loan losses that only show up later, above all when lending grows fast.');
  if (bucket !== 'bank' && valueAcquirer(d)) {
    const paid = Math.abs(d.ttm.net_interest || 0), own = valueOperating(d, d.ttm);
    w.push(`Buys other companies every year, so profit here is before amortisation (${p(d.ttm.amortisation / d.ttm.revenue)} of revenue), which is mostly the write-down of what it paid. Software built in-house can be part of it.`);
    if (d.ttm.net_interest < 0 && paid > own) w.push('Interest on its debt is larger than operating profit, even before amortisation.');
  }
  if (d.reporting_currency !== d.currency)
    w.push(`Reports in ${d.reporting_currency}; converted to ${d.currency} at today’s rate.`);
  if (d.notes.includes('revenue_mismatch')) w.push('Two Yahoo figures for revenue disagree by more than 15%. Check before relying on this.');
  if (bucket !== 'bank' && bucket !== 'early' && !view.taxKnown) w.push('No usual tax rate was found, so 21% is assumed.');
  return w;
}

/** The figure behind each Business and Management question, or null when there is none. */
function valueFacts(d, bucket) {
  const t = valueTraits(d), isBank = bucket === 'bank';
  const p = (v, dec = 0) => (v < 0 ? '−' : '') + (Math.abs(v) * 100).toFixed(dec).replace('.', ',') + '%';
  const join = (...parts) => parts.filter(Boolean).join(' · ') || null;
  const amount = v => (v >= 1e9 ? `${(v / 1e9).toFixed(v >= 1e10 ? 0 : 1).replace('.', ',')}bn` : `${Math.round(v / 1e6)}m`);
  const ofSales = v => (d.ttm.revenue > 0 && valueNum(v) !== null ? Math.abs(v) / d.ttm.revenue : null);
  const held = d.years.filter(y => y.shares > 0);
  const a = held[0], z = held[held.length - 1];
  const issued = held.length >= 2 ? Math.pow(z.shares / a.shares, 1 / (z.year - a.year)) - 1 : null;
  const margins = d.years.filter(y => y.revenue > 0 && valueNum(y.op_income) !== null).map(y => valueOperating(d, y) / y.revenue);
  const pay = ofSales(d.ttm.stock_pay), rd = ofSales(d.ttm.rd);
  // Yahoo's insider figure counts anyone who must report a holding, so an anchor
  // shareholder can be in it (Jyske Bank: 28.7%, mostly a foundation), or not (Novo Nordisk).
  // Hence "insider-held", never "managers own".
  return {
    share: d.ttm.revenue > 0 ? `Own sales ${amount(d.ttm.revenue)} ${d.currency}` : null,
    market: t.growth === null ? null : `Own sales ${p(t.growth, 1)} a year, ${d.years.find(y => y.revenue > 0).year}–${d.years[d.years.length - 1].year}`,
    moat: isBank
      ? (d.balance.equity > 0 && valueNum(d.ttm.net_income) !== null ? `Return on equity ${p(d.ttm.net_income / d.balance.equity, 1)}` : null)
      : join(margins.length >= 2 && `Operating margin ${p(Math.min(...margins))} to ${p(Math.max(...margins))} in recent years${valueAcquirer(d) ? ', before amortisation' : ''}`, t.gross !== null && `gross margin ${p(t.gross)}`),
    owners: join(
      valueNum(d.insider_own) !== null && `Insider-held shares ${p(d.insider_own, 1)} (Yahoo)`,
      issued !== null && `share count ${issued > 0 ? '+' : ''}${p(issued, 1)} a year`,
      !isBank && pay !== null && `share-based pay ${p(pay, 1)} of sales`),
    drivers: isBank
      ? (issued === null ? null : `Share count ${issued > 0 ? '+' : ''}${p(issued, 1)} a year`)
      : join(t.capex !== null && `Capex ${p(t.capex)} of sales`, rd !== null && `R&D ${p(rd)}`),
  };
}

/**
 * The view with the user's own choices applied: `mine` is {bucket, growth, margin},
 * null = automatic. The company page and the overview both use this, so they cannot
 * show different yields for the same company.
 */
function valueResolve(d, mine) {
  const auto = valueBucket(d);
  const bucket = VALUE_BUCKETS[mine?.bucket] ? mine.bucket : auto;
  const at = (b, own) => {
    const start = valueStart(d, b);
    const growth = own?.growth ?? start.growth, margin = own?.margin ?? start.margin;
    return { bucket: b, start, growth, margin, view: valueView(d, b, { growth, margin }) };
  };
  const chosen = at(bucket, mine), other = valueOtherBucket(d, auto);
  // Both sides of a borderline company, only when the choice decides the verdict. Judged
  // on the automatic assumptions, so the pair does not come and go with the sliders.
  const pair = other ? [at(auto), at(other)] : null;
  const options = pair && pair[0].view.verdict !== pair[1].view.verdict
    ? pair.map(o => (o.bucket === bucket ? chosen : o)) : null;
  return { auto, ...chosen, options };
}

/** What has to come true for one side of a borderline company, in plain words. */
function valueBelief({ bucket, growth, margin, view }) {
  const p = v => String(v).replace('.', ',') + '%';
  const sales = growth > 0 ? `Sales keep growing ${p(growth)} a year for three years` : 'Sales stop growing';
  const profit = bucket === 'cyclical' ? `the margin settles around ${p(margin)}` : `the margin stays around ${p(margin)}`;
  const need = view.neededMargin;
  const limit = need == null || need > 75 ? '' : need <= margin
    ? ` The margin can fall to ${Math.round(need)}% before the yield drops below ${VALUE_HURDLE}%.`
    : ` It would take a margin of ${Math.round(need)}% to reach ${VALUE_HURDLE}%.`;
  return `${sales} and ${profit}.${limit}`;
}

/** Best yield first; companies without a price test after the rest, by name. */
function valueByYield(a, b) {
  const ya = a.view?.earnYield ?? null, yb = b.view?.earnYield ?? null;
  if (ya === null || yb === null) return ya === yb ? a.name.localeCompare(b.name) : ya === null ? 1 : -1;
  return yb - ya;
}
