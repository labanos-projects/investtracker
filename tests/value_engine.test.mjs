// node --test tests/*.test.mjs   (no dependencies, no network)
// Figures are Yahoo's from 2026-12-28, in billions; see docs/VALUE_VIEW.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../value_engine.js', import.meta.url), 'utf8') +
  ';this.e = { valueBucket, valueStart, valueView, valueWarnings, valueFacts, valueResolve, valueByYield, valueBelief }', ctx);
const { valueBucket, valueStart, valueView, valueWarnings, valueFacts, valueResolve, valueByYield, valueBelief } = ctx.e;

const company = (o) => ({
  industry: 'Software - Infrastructure', currency: 'USD', reporting_currency: 'USD', notes: [],
  mktcap: 100, pe_reported: null, balance: { equity: 10, tangible_book: 10 }, ...o,
  ttm: { rd: null, marketing: null, capex: -1, depreciation: 1, net_interest: null, unusual: 0, net_income: 1, tax_rate: 0.2, ...o.ttm },
  years: (o.years || []).map(([year, revenue, op_income, net_income = 1]) => ({ year, revenue, op_income, net_income })),
});
const run = d => { const b = valueBucket(d), s = valueStart(d, b); return { b, s, v: valueView(d, b, s) }; };
const about = (a, b, tol = 0.1) => assert.ok(Math.abs(a - b) <= tol, `${a} is not about ${b}`);

const googl = company({
  industry: 'Internet Content & Information', mktcap: 3601, pe_reported: 15.3, balance: { equity: 659.5, tangible_book: 592.6 },
  ttm: { revenue: 471.1, gross: 286.7, op_income: 156.98, rd: 74.46, marketing: 33.03, capex: -159.8, depreciation: 28, net_interest: 2.7, unusual: 129.05, net_income: 235.3, tax_rate: 0.1806 },
  years: [[2022, 282.8, 74.84], [2023, 307.4, 84.29], [2024, 350, 112.39], [2025, 402.8, 129.04]],
});

test('Alphabet: reinvesting, on the line, and the flattering P/E is called out', () => {
  const { b, s, v } = run(googl);
  assert.equal(b, 'reinvesting');
  assert.equal(s.growth, 12.5);
  about(v.clean, 28); about(v.power, 19.6); assert.equal(v.verdict, 'near');
  const w = valueWarnings(googl, b, v).join(' ');
  assert.match(w, /investment gains/); assert.match(w, /Capex is 34%/);
});

test('the needed margin gives exactly 5%', () => {
  const { b, s, v } = run(googl);
  about(valueView(googl, b, { growth: s.growth, margin: v.neededMargin }).earnYield, 5, 1e-9);
});

test('a losing grower gets a mature margin; a losing non-grower gets no price', () => {
  const net = company({ mktcap: 142.25, ttm: { revenue: 2.733, gross: 1.965, op_income: -0.225, rd: 0.62, marketing: 1.14, tax_rate: 0 },
    years: [[2022, 0.975, -0.2], [2023, 1.297, -0.185], [2024, 1.67, -0.155], [2025, 2.168, -0.2]] });
  const r = run(net);
  assert.equal(r.b, 'reinvesting'); assert.equal(r.s.margin, 35); assert.equal(r.v.clean, null);
  assert.equal(r.v.verdict, 'fail'); assert.equal(r.v.taxKnown, false);
  const quantum = company({ ttm: { revenue: 0.01, gross: 0.005, op_income: -0.12, rd: 0.08 }, years: [[2023, 0.007, -0.08], [2024, 0.008, -0.08], [2025, 0.01, -0.1]] });
  assert.equal(run(quantum).b, 'early'); assert.equal(run(quantum).v.verdict, 'none');
});

test('a sales drop makes it cyclical: average margin, no growth', () => {
  const mli = company({ industry: 'Metal Fabrication', mktcap: 11.48, ttm: { revenue: 5.002, gross: 1.363, op_income: 1.036, tax_rate: 0.247 },
    years: [[2022, 3.982, 0.874], [2023, 3.42, 0.74], [2024, 3.769, 0.764], [2025, 4.179, 0.895]] });
  const { b, s, v } = run(mli);
  assert.equal(b, 'cyclical'); assert.equal(s.growth, 0); assert.equal(s.margin, 21.5); assert.equal(v.verdict, 'pass');
});

test('a margin that climbed is not a cycle but gets a warning; one that fell is a cycle', () => {
  const nvda = company({ industry: 'Semiconductors', mktcap: 3410, ttm: { revenue: 361.8, gross: 268, op_income: 238.8, rd: 24, tax_rate: 0.16 },
    years: [[2023, 27, 5.7], [2024, 60.9, 33], [2025, 130.5, 81.5], [2026, 215.9, 130.4]] });
  const { b, s, v } = run(nvda);
  assert.equal(b, 'compounder'); assert.equal(s.growth, 15); assert.equal(s.margin, 66); assert.equal(v.verdict, 'pass');
  assert.match(valueWarnings(nvda, b, v).join(' '), /margin is 66%, up from 21%.*under 3\d%/);
  const chips = ttm => company({ industry: 'Semiconductors', ttm: { revenue: 32, gross: 15, op_income: ttm },
    years: [[2022, 28, 9.8], [2023, 29, 10], [2024, 30, 10.5], [2025, 31, 10.8]] });
  assert.equal(run(chips(11)).b, 'compounder'); assert.equal(run(chips(4)).b, 'cyclical');   // fell only in the last 12 months
});

test('heavy capex without a stall is not a cycle, and unreported R&D still counts as reinvesting', () => {
  const amzn = company({ industry: 'Internet Retail', ttm: { revenue: 797, gross: 410, op_income: 104, marketing: 48, capex: -215, depreciation: 80 },
    years: [[2022, 514, 12], [2023, 575, 37], [2024, 638, 69], [2025, 717, 80]] });
  assert.equal(valueBucket(amzn), 'reinvesting');
});

test('drug R&D is not hidden profit, and lost pace is not rolled forward', () => {
  const novo = company({ industry: 'Drug Manufacturers - General', ttm: { revenue: 333.7, gross: 269.6, op_income: 141.4, rd: 62.6, marketing: 58, capex: -82, depreciation: 20 },
    years: [[2022, 177, 74.8], [2023, 232.3, 102.6], [2024, 290.4, 128.3], [2025, 309.1, 127.7]] });
  assert.equal(valueBucket(novo), 'compounder');
  assert.equal(valueStart(novo, 'compounder').growth, 6.5);
});

test('banks use average earnings and book value; brokers and card networks are not banks', () => {
  const jysk = company({ industry: 'Banks - Regional', mktcap: 60.58, balance: { equity: 52.07, tangible_book: 48.86 },
    ttm: { revenue: 14.08, op_income: null, net_income: 4.838 },
    years: [[2022, 9.47, null, 3.605], [2023, 14.85, null, 5.741], [2024, 14.12, null, 5.05], [2025, 14.44, null, 5.15]] });
  const { b, v } = run(jysk);
  assert.equal(b, 'bank'); about(v.assets, 1.24, 0.01); about(v.earnYield, 8.07); about(v.roe, 0.093, 0.001);
  const y = [[2023, 10, 5], [2024, 11, 5.5], [2025, 12, 6]];
  assert.equal(valueBucket(company({ industry: 'Credit Services', ttm: { revenue: 12, gross: 10, op_income: 6 }, years: y })), 'compounder');
  assert.equal(valueBucket(company({ industry: 'Insurance Brokers', ttm: { revenue: 12, gross: 10, op_income: 6 }, years: y })), 'compounder');
});

test('a bank whose profit rose every year is measured on the last 12 months, and only then counts growth', () => {
  const bank = (rows, ttm) => company({ industry: 'Banks - Diversified', mktcap: 64.88, balance: { equity: 14.34, tangible_book: 13.12 },
    ttm: { revenue: 9.1, op_income: null, net_income: ttm }, years: rows.map((ni, i) => [2022 + i, null, null, ni]) });
  const nu = bank([-0.365, 1.031, 1.972, 2.869], 3.915), { b, s, v } = run(nu);
  assert.equal(b, 'bank'); assert.equal(s.growth, 0); about(v.earnYield, 6.03); assert.equal(v.verdict, 'pass');
  about(valueView(nu, b, { growth: 15, margin: 0 }).earnYield, 9.18);
  assert.match(valueWarnings(nu, b, v).join(' '), /loan losses/);
  // One weaker year, or a weaker last twelve months, keeps the average, and growth does nothing.
  for (const d of [bank([1, 3, 2, 3], 4), bank([1, 2, 3, 4], 3.9)]) {
    const avg = d.years.reduce((a, y) => a + y.net_income, 0) / 4;
    about(valueView(d, 'bank', { growth: 15, margin: 0 }).earnYield, avg / 64.88 * 100, 1e-9);
  }
});

test('debt costs count, interest earned does not', () => {
  const y = [[2023, 10, 5], [2024, 11, 5.5], [2025, 12, 6]], at = ni => company({ ttm: { revenue: 12, gross: 10, op_income: 6, net_interest: ni }, years: y });
  assert.ok(run(at(-2)).v.clean > run(at(0)).v.clean);
  assert.equal(run(at(2)).v.clean, run(at(0)).v.clean);
});

test('facts behind the questions: falling share count reads as falling, missing figures are left out', () => {
  const d = company({ insider_own: 0.0165, ttm: { revenue: 471e9, gross: 287e9, op_income: 157e9, stock_pay: 30.4e9, rd: 74e9, capex: -160e9 },
    years: [[2022, 283e9, 75e9], [2023, 307e9, 84e9], [2024, 350e9, 112e9], [2025, 403e9, 129e9]] });
  [12849, 12460, 12211, 12088].forEach((s, i) => { d.years[i].shares = s * 1e6; });
  const f = valueFacts(d, 'reinvesting');
  assert.equal(f.owners, 'Insider-held shares 1,7% (Yahoo) · share count −2,0% a year · share-based pay 6,5% of sales');
  assert.equal(f.drivers, 'Capex 34% of sales · R&D 16%');
  const bare = valueFacts(company({ ttm: { revenue: null, op_income: null }, years: [[2025, null, null]] }), 'bank');
  assert.equal(bare.share, null); assert.equal(bare.owners, null); assert.equal(bare.market, null);
});

test('own choices win one by one, and rows without a test sort last', () => {
  const d = company({ ttm: { revenue: 12, gross: 10, op_income: 6 }, years: [[2023, 10, 5], [2024, 11, 5.5], [2025, 12, 6]] });
  const auto = valueResolve(d, null), own = valueResolve(d, { bucket: null, growth: null, margin: 25 });
  assert.equal(auto.bucket, 'compounder'); assert.equal(own.growth, auto.growth); about(own.view.earnYield, auto.view.earnYield / 2);
  assert.equal(valueResolve(d, { bucket: 'cyclical', growth: null, margin: null }).growth, 0);
  const rows = [['B', null], ['C', 4], ['A', null], ['D', 9]].map(([name, y]) => ({ name, view: { earnYield: y } })).sort(valueByYield);
  assert.equal(rows.map(r => r.name).join(''), 'DCAB');
});

// Constellation-like and CHAPTERS-like figures, in millions.
const acquirer = (o, rows) => {
  const d = company({ industry: 'Software - Application', ...o, years: rows.map(r => r.slice(0, 3)) });
  d.years.forEach((y, i) => { y.amortisation = rows[i][3]; y.acquisitions = rows[i][4]; });
  return d;
};
const chapters = acquirer({ mktcap: 1311, ttm: { revenue: 214.95, gross: 70.56, op_income: -55.86, amortisation: 60.25, net_interest: -18.36, tax_rate: 0.4 } },
  [[2022, 42.07, -3.19, 7.46, -23.2], [2023, 70.77, -5.11, 11.4, -52], [2024, 110.67, -10.56, 18.69, -100.18], [2025, 180.8, -45.59, 45.68, -131.8]]);

test('a serial acquirer is measured before amortisation, without its bought growth', () => {
  const { b, s, v } = run(chapters);
  assert.equal(b, 'compounder'); assert.equal(s.growth, 0); assert.equal(s.margin, 2);
  assert.match(s.growthNote, /bought/); assert.equal(v.verdict, 'fail'); assert.ok(v.earnYield < 0);
  const w = valueWarnings(chapters, b, v).join(' ');
  assert.match(w, /before amortisation \(28% of revenue\)/); assert.match(w, /Interest on its debt is larger/);
  assert.match(valueFacts(chapters, b).moat, /before amortisation/);
});

test('one big deal, or missing figures, does not make a serial acquirer', () => {
  const rows = [[2022, 100, 30, 8, 0], [2023, 110, 33, 8, -200], [2024, 121, 36, 8, 0], [2025, 133, 40, 8, 0]];
  const d = acquirer({ ttm: { revenue: 140, gross: 100, op_income: 42, amortisation: 8 } }, rows);
  assert.equal(run(d).s.margin, 30);
  d.years.forEach(y => { y.acquisitions = null; }); d.ttm.amortisation = null;
  assert.equal(run(d).s.margin, 30);
});

test('a borderline company shows both buckets, and the user picks the one that counts', () => {
  const tsmc = company({ industry: 'Semiconductors', mktcap: 1801, ttm: { revenue: 149.8, gross: 92, op_income: 86.9, rd: 9, capex: -51, depreciation: 25, tax_rate: 0.17 },
    years: [[2022, 68.6, 34.3], [2023, 65.5, 28.2], [2024, 87.7, 40.3], [2025, 115.4, 58.9]] });
  const auto = valueResolve(tsmc, null);
  assert.equal(auto.bucket, 'cyclical');
  assert.equal(auto.options.map(o => `${o.bucket} ${o.view.verdict}`).join(), 'cyclical fail,compounder pass');
  assert.match(valueBelief(auto.options[0]), /^Sales stop growing and the margin settles around .* It would take/);
  assert.match(valueBelief(auto.options[1]), /^Sales keep growing 15% a year .* can fall to \d+%/);
  // Picking the other side, with its own growth: the pair stays, and the card shows the user's figures.
  const mine = valueResolve(tsmc, { bucket: 'compounder', growth: 20, margin: null });
  assert.equal(mine.options[1].growth, 20); assert.equal(mine.options[1].view.earnYield, mine.view.earnYield);
  assert.equal(mine.options[0].view.earnYield, auto.view.earnYield);
});

test('two signs of a cycle, or a choice that changes nothing, is not borderline', () => {
  const chips = company({ industry: 'Semiconductors', ttm: { revenue: 37, gross: 15, op_income: 10, capex: -14 },
    years: [[2022, 20, 9], [2023, 15, 1], [2024, 25, 5], [2025, 37, 10]] });
  assert.equal(valueResolve(chips, null).bucket, 'cyclical'); assert.equal(valueResolve(chips, null).options, null);
  assert.equal(valueResolve(googl, null).options, null);
});
