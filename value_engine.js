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
  bank:        { label: 'Bank or insurer',         why: 'Debt is the raw material, so margins and capex say nothing. Uses average earnings, book value and return on equity.' },
  early:       { label: 'Not earning yet',         why: 'There are no earnings to put a price on yet, so no price test is shown.' },
};

const valueNum = v => (typeof v === 'number' && isFinite(v) ? v : null);
const valueClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** What the bucket rules look at. Shares are fractions; null = unknown. */
function valueTraits(d) {
  const t = d.ttm, rev = t.revenue > 0 ? t.revenue : null;
  const share = v => (rev && valueNum(v) !== null ? v / rev : null);
  const ys = d.years.filter(y => y.revenue > 0);
  const growth = ys.length >= 3
    ? Math.pow(ys[ys.length - 1].revenue / ys[0].revenue, 1 / (ys[ys.length - 1].year - ys[0].year)) - 1 : null;
  const drops = ys.slice(1).map((y, i) => y.revenue / ys[i].revenue - 1);
  const margins = ys.filter(y => valueNum(y.op_income) !== null).map(y => y.op_income / y.revenue);
  // The slower of the average and the latest year: a company that has just lost
  // pace (Novo Nordisk: 20% a year, then 6%) must not be rolled forward on its past.
  const pace = growth === null ? null : Math.min(growth, drops[drops.length - 1]);
  const invest = (t.rd == null && t.marketing == null) ? null : share((t.rd || 0) + (t.marketing || 0));
  return {
    growth, pace, invest,
    // Share of gross profit spent on running and growing the business.
    opex: t.gross > 0 && valueNum(t.op_income) !== null ? 1 - t.op_income / t.gross : null,
    margin: share(t.op_income),
    gross: share(t.gross),
    capex: t.capex == null ? null : share(Math.abs(t.capex)),
    worstYear: drops.length ? Math.min(...drops) : null,
    avgMargin: margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : null,
    marginSwing: margins.length >= 3 ? Math.max(...margins) - Math.min(...margins) : null,
  };
}

/** The bucket the numbers point to. Order matters: the first match wins. */
function valueBucket(d) {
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
  // Heavy capex alone is not a cycle: it counts when sales have also stalled.
  if (t.worstYear <= -0.08 || t.marginSwing >= 0.20 || (t.capex >= 0.20 && t.worstYear < 0.05)) return 'cyclical';
  return 'compounder';
}

/** Starting points for the two sliders, in %, each with the reason shown under it. */
function valueStart(d, bucket) {
  const t = valueTraits(d), r = v => Math.round(v * 200) / 2;   // to 0.5 %
  const cap = bucket === 'reinvesting' ? 0.30 : 0.15;
  const g = valueClamp(t.pace ?? 0, 0, cap);
  const gNote = t.pace === null ? 'no usable sales history, so none is counted'
    : t.pace > cap ? `held at ${cap * 100}%; recent pace is ${Math.round(t.pace * 100)}%`
    : t.pace < 0 ? 'sales have been falling, so none is counted'
    : t.pace < t.growth ? 'the latest fiscal year, slower than the average' : 'average of recent fiscal years';
  if (bucket === 'cyclical') return { growth: 0, growthNote: 'no growth is counted here', margin: r(Math.max(0, t.avgMargin ?? t.margin ?? 0)), marginNote: 'average of recent fiscal years' };
  if (bucket === 'reinvesting') {
    const mature = Math.min(0.35, (t.gross ?? 0) / 2);
    return mature > (t.margin ?? 0)
      ? { growth: r(g), growthNote: gNote, margin: r(mature), marginNote: 'assumed: half the gross margin, at most 35%' }
      : { growth: r(g), growthNote: gNote, margin: r(t.margin), marginNote: 'today’s margin' };
  }
  return { growth: r(g), growthNote: gNote, margin: r(Math.max(0, t.margin ?? 0)), marginNote: 'today’s margin' };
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
    out.power = times(avg);
    out.earnYield = yieldOf(avg);
    out.roe = d.balance.equity > 0 && valueNum(t.net_income) !== null ? t.net_income / d.balance.equity : null;
    out.period = d.years.length ? [d.years[0].year, d.years[d.years.length - 1].year] : null;
  } else {
    if (valueNum(t.op_income) !== null) out.clean = times(afterTax(t.op_income));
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
  if (d.reporting_currency !== d.currency)
    w.push(`Reports in ${d.reporting_currency}; converted to ${d.currency} at today’s rate.`);
  if (d.notes.includes('revenue_mismatch')) w.push('Two Yahoo figures for revenue disagree by more than 15%. Check before relying on this.');
  if (bucket !== 'bank' && bucket !== 'early' && !view.taxKnown) w.push('No usual tax rate was found, so 21% is assumed.');
  return w;
}
