// ─── value_data.js — the company figures behind the Value 3.0 view ───────────
//
// Facts only: which bucket a company belongs in, and every yield and multiple,
// is worked out in value_engine.js at the repo root (the browser), because the
// sliders have to recalculate there anyway. One place for the maths.
//
// Yahoo's fundamentals-timeseries is the ONLY statement source here, unlike the
// screener and the valuation model (EDGAR first). This view needs the last
// twelve months, a split between R&D and marketing, and the same definitions
// for a US filer and a Danish bank. Yahoo publishes all three ready-made; from
// EDGAR each would be another set of XBRL traps. It covers four fiscal years.
//
// Traps, all measured 2026-12-28:
//
//  (a) TotalRevenue, DilutedEPS and DilutedAverageShares come back EMPTY for
//      every symbol. OperatingRevenue is there, and WRONG for Novo Nordisk
//      (729bn DKK for 2025, filed: 309bn). Cost of revenue + gross profit gives
//      the filed figure, so that is revenue. OperatingRevenue is used only where
//      there is no gross profit (banks), and only if it agrees with the
//      twelve-month revenue Yahoo's summary reports.
//  (b) Net income can be mostly investment gains: Alphabet's last twelve months
//      were 236bn, of which 129bn gains. Nothing here is built on net income
//      except for banks.
//  (c) Amortization is empty for many companies that have it (Roper, Lifco);
//      AmortizationCashFlow is there for all of them. Neither splits what was
//      bought from software built in-house. PurchaseOfBusiness is negative.
//  (d) Filings and quotes can be in different currencies (TSMC: TWD vs USD).
//      Everything is converted at spot, or the request fails. See trap (d) in
//      valuation_data.js.
// ─────────────────────────────────────────────────────────────────────────────

import { cachedJson, TTL } from './screener_cache.js';
import { yahooCrumb, yahooSummary } from './screener_data.js';
import { resolveFx } from './valuation_data.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// our name → Yahoo's. Flows have a twelve-month ("trailing") figure, balances a quarterly one.
const FLOWS = {
  cost: 'CostOfRevenue', gross: 'GrossProfit', op_revenue: 'OperatingRevenue',
  op_income: 'OperatingIncome', rd: 'ResearchAndDevelopment', marketing: 'SellingAndMarketingExpense',
  net_income: 'NetIncomeCommonStockholders', net_interest: 'NetInterestIncome',
  capex: 'CapitalExpenditure', depreciation: 'ReconciledDepreciation',
  amortisation: 'AmortizationCashFlow', acquisitions: 'PurchaseOfBusiness',
  stock_pay: 'StockBasedCompensation', unusual: 'TotalUnusualItems', tax_rate: 'TaxRateForCalcs',
};
const BALANCES = {
  equity: 'CommonStockEquity', tangible_book: 'TangibleBookValue', shares: 'OrdinarySharesNumber',
};
const TYPES = [
  ...Object.values(FLOWS).flatMap(t => [`annual${t}`, `trailing${t}`]),
  ...Object.values(BALANCES).flatMap(t => [`annual${t}`, `quarterly${t}`]),
];
const NOT_MONEY = new Set(['tax_rate', 'shares']);

async function timeseries(symbol, refresh) {
  const { crumb, cookie } = await yahooCrumb();
  const s = encodeURIComponent(symbol);
  const url = `https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${s}` +
              `?symbol=${s}&type=${TYPES.join(',')}&period1=0&period2=${Math.floor(Date.now() / 1000)}` +
              `&crumb=${encodeURIComponent(crumb)}`;
  const d = await cachedJson(url, { headers: { 'User-Agent': UA, 'Cookie': cookie } },
    { ttl: TTL.YF_TIMESERIES, ms: 12000, refresh, key: `yf-ts-value:v2:${symbol}` });
  const out = {};
  for (const r of d?.timeseries?.result || []) {
    const type = r.meta?.type?.[0];
    const points = (r[type] || []).filter(p => p?.asOfDate && typeof p.reportedValue?.raw === 'number')
      .map(p => ({ end: p.asOfDate, value: p.reportedValue.raw, ccy: p.currencyCode }))
      .sort((a, b) => a.end.localeCompare(b.end));
    if (points.length) out[type] = points;
  }
  return out;
}

const near = (a, b, tol) => a > 0 && b > 0 && Math.abs(a / b - 1) <= tol;

/** One period's figures → revenue by the rule in trap (a), plus where it came from. */
function withRevenue(p) {
  const { cost, gross, op_revenue, ...rest } = p;
  if (cost != null && gross != null) return { ...rest, gross, revenue: cost + gross, revenue_source: 'cost + gross profit' };
  if (op_revenue != null) return { ...rest, gross: gross ?? null, revenue: op_revenue, revenue_source: 'operating revenue' };
  return { ...rest, gross: gross ?? null, revenue: null, revenue_source: null };
}

/**
 * { symbol, company, industry, currency, price, mktcap, pe_reported, insider_own,
 *   ttm: {end, revenue, gross, op_income, rd, marketing, …}, years: [{year, …}], balance, notes }
 * Money is in the QUOTE currency, absolute units. A figure no source has is null, never 0.
 */
export async function resolveValueInputs(symbol, refresh = false) {
  await yahooCrumb().catch(() => {});       // one handshake for both calls below
  const [summary, ts] = await Promise.all([
    yahooSummary(symbol, refresh),
    timeseries(symbol, refresh),
  ]);

  const reportCcy = Object.values(ts).flat().find(p => p.ccy)?.ccy || summary.currency;
  const { rate } = await resolveFx(reportCcy, summary.currency, refresh);
  if (!rate) throw new Error(`${symbol} reports in ${reportCcy} but trades in ${summary.currency}, and no exchange rate was found.`);
  const conv = (field, v) => (v == null ? null : NOT_MONEY.has(field) ? v : v * rate);
  const at = (type, end) => ts[type]?.find(p => p.end === end)?.value ?? null;

  const notes = [];

  // ── Fiscal years ──
  const ends = [...new Set([...(ts.annualNetIncomeCommonStockholders || []), ...(ts.annualOperatingIncome || [])].map(p => p.end))].sort();
  const years = ends.map(end => ({
    year: parseInt(end.slice(0, 4)), end,
    ...withRevenue(Object.fromEntries(Object.entries(FLOWS).map(([k, t]) => [k, conv(k, at(`annual${t}`, end))]))),
    shares: at('annualOrdinarySharesNumber', end),
  }));
  if (!years.length) throw new Error(`Yahoo has no financial statements for ${symbol}.`);

  // ── Last twelve months: all fields from ONE period end, else the last fiscal year ──
  const lastYear = years[years.length - 1];
  const anchor = ts.trailingOperatingIncome || ts.trailingNetIncomeCommonStockholders || [];
  const end = anchor[anchor.length - 1]?.end;
  let ttm = { ...lastYear, basis: 'fiscal year' };
  if (end && end >= lastYear.end) {
    const p = withRevenue(Object.fromEntries(Object.entries(FLOWS).map(([k, t]) => [k, conv(k, at(`trailing${t}`, end))])));
    if (p.revenue > 0) ttm = { end, ...p, basis: 'last 12 months' };
  }

  // ── Trap (a): believe operating revenue only when the summary agrees ──
  const reported = summary.total_revenue == null ? null : summary.total_revenue * rate;
  if (ttm.revenue_source === 'operating revenue' && !near(ttm.revenue, reported, 0.15)) {
    ttm.revenue = reported;
    ttm.revenue_source = reported == null ? null : 'summary';
    for (const y of years) if (y.revenue_source === 'operating revenue') { y.revenue = null; y.revenue_source = null; }
  } else if (reported != null && ttm.revenue > 0 && !near(ttm.revenue, reported, 0.15)) {
    notes.push('revenue_mismatch');
  }

  const latest = k => {
    const t = BALANCES[k], q = ts[`quarterly${t}`] || [], a = ts[`annual${t}`] || [];
    const p = [...a, ...q].sort((x, y) => x.end.localeCompare(y.end)).pop();
    return p ? conv(k, p.value) : null;
  };

  return {
    symbol,
    company: summary.longName, sector: summary.sector, industry: summary.industry,
    currency: summary.currency, reporting_currency: reportCcy, fx_rate: rate,
    price: summary.price, mktcap: summary.mktcap_native, pe_reported: summary.pe_trailing,
    insider_own: summary.insider_own,
    ttm, years,
    balance: { equity: latest('equity'), tangible_book: latest('tangible_book'),
      debt: conv('debt', summary.total_debt), cash: conv('cash', summary.total_cash) },
    notes,
  };
}
