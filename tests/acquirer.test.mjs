// node --test tests/*.test.mjs   (no dependencies, no network)
// CHAPTERS' figures are Yahoo's from 2026-12-28, in EUR millions. The scenario is
// made up for the test: it is not a valuation of the company.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// The Worker's files are ES modules without a package.json, so Node needs telling.
const load = async file => {
  const src = fs.readFileSync(new URL(`../cloudflare/${file}`, import.meta.url), 'utf8').replace(/^import .*$/gm, '');
  return import('data:text/javascript,' + encodeURIComponent(src));
};
const W = await load('valuation_acquirer.js');
const ctx = {};
vm.createContext(ctx);
for (const f of ['acquirer_engine.js', 'value_engine.js']) vm.runInContext(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), ctx);
vm.runInContext('this.e = { projectAcquirer, calcAcquirerFV, acquirerOwnedFV, valueAcquirer }', ctx);
const B = ctx.e;

const basis = { revenue: 215, ebita: 4.3, net_debt: 150, shares: 23.84, interest_rate: 0.0694, outside_share: 0.1 };
const sc = { scenario: 'base', scenario_weight: 1, rev_growth: 0.1, tgt_om: 0.22, op_conv: 0.75, shr_chg: 0.01, acq_spend: 80, acq_multiple: 9,
  proj_years: 5, disc_rt: 0.09, mos: 0.2, multiples: [{ multiple: 15, weight: 0.5 }, { multiple: 19, weight: 0.5 }] };
const fv = (s, b = basis) => W.calcAcquirerFV(s, W.projectAcquirer(s, b), b).fv;
const same = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('browser and Worker give the same answer, also for figures that come back from the database as text', () => {
  const text = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v]));
  for (const s of [sc, { ...sc, acq_spend: 0 }, { ...sc, tgt_om: -0.05 }]) {
    const rows = B.projectAcquirer(text(s), text(basis));
    assert.deepEqual(JSON.parse(JSON.stringify(rows.map(r => r.net_debt))), W.projectAcquirer(s, basis).map(r => r.net_debt));
    same(B.calcAcquirerFV(text(s), rows, text(basis)).fv, fv(s));
    same(B.acquirerOwnedFV(s, basis), W.acquirerOwnedFV(s, basis));
  }
});

test('one year by hand', () => {
  const b = { revenue: 100, ebita: 20, net_debt: 50, shares: 10, interest_rate: 0.06, outside_share: 0 };
  const s = { ...sc, proj_years: 1, rev_growth: 0.1, tgt_om: 0.2, op_conv: 0.75, shr_chg: 0, acq_spend: 40, acq_multiple: 10, disc_rt: 0.1, multiples: [{ multiple: 15, weight: 1 }] };
  const [r] = W.projectAcquirer(s, b);
  same(r.rev, 130);                         // 110 organic + 40 / (10 × 20%)
  same(r.net_debt, 50 + 40 - (22 - 3) * 0.75);
  same(fv(s, b), (26 * 15 - r.net_debt) / 10 / 1.1);
});

test('purchases are paid for: overpaying destroys value, and debt lowers it one for one', () => {
  assert.ok(fv({ ...sc, acq_multiple: 40 }) < fv({ ...sc, acq_spend: 0 }));
  assert.ok(fv({ ...sc, acq_multiple: 6 }) > fv(sc));
  assert.ok(fv(sc, { ...basis, net_debt: 300 }) < fv(sc));
  assert.equal(fv(sc, { ...basis, net_debt: 5000 }), 0);   // never negative
});

const company = (years, ttm) => ({ symbol: 'X', years: years.map(([revenue, acquisitions]) => ({ revenue, acquisitions })), ttm });
test('both views agree on who is a serial acquirer', () => {
  const cases = [
    [company([[42.1, -23.2], [70.8, -52], [110.7, -100.2], [180.8, -131.8]], { revenue: 215, amortisation: 60.2 }), true],   // CHAPTERS
    [company([[33.2, -0.2], [35.8, -0.1], [51.6, -26], [63.9, 0]], { revenue: 89.1, amortisation: 8.1 }), false],            // Broadcom
    [company([[27, 0], [61, -0.1], [130, -1]], { revenue: 362, amortisation: null }), false],                              // Nvidia
  ];
  for (const [d, expected] of cases) { assert.equal(W.isSerialAcquirer(d), expected); assert.equal(B.valueAcquirer(d), expected); }
});

test('the basis: write-downs added back, debt less cash, an unusable tax rate replaced', () => {
  const b = W.acquirerBasis({ symbol: 'CHG.DE', price: 55.3, mktcap: 1318.5e6, balance: { debt: 265.5e6, cash: 115.4e6 },
    ttm: { end: '2026-06-30', basis: 'last 12 months', revenue: 215e6, op_income: -55.9e6, amortisation: 60.2e6, net_interest: -18.4e6, tax_rate: 0.4 } });
  assert.equal(b.ebita, 4.3); assert.equal(b.net_debt, 150.1); assert.equal(b.tax_rate, 0.25); assert.equal(b.tax_assumed, true);
  assert.throws(() => W.acquirerBasis({ symbol: 'X', price: 1, mktcap: 1, balance: { debt: null }, ttm: { op_income: 1 } }), /debt/);
});

test('the exit multiple: near-zero profit is no anchor, and margin gains deflate today’s', () => {
  const range = { low: 14, median: 18, high: 25, basis: 'peers' };
  assert.equal(W.acquirerCeiling({ ev_ebita: 334, ebita: 4.3, revenue: 215 }, range, 0.22), 18);
  assert.equal(W.acquirerCeiling({ ev_ebita: 334, ebita: 4.3, revenue: 215 }, null, 0.22), null);
  same(W.acquirerCeiling({ ev_ebita: 16, ebita: 20, revenue: 100 }, range, 0.25), 12.8);
});

test('warnings fire on the weak spots', () => {
  const b = { ...basis, ev_ebita: 334 }, range = { low: 14, median: 15, high: 25, basis: 'peers' };
  const { flags } = W.assessAcquirer(['bear', 'base', 'bull'].map(scenario => ({ ...sc, scenario, scenario_weight: 1 / 3 })), b, range, 55.3);
  assert.ok(flags.includes('acquirer_multiple_above_ceiling')); assert.ok(flags.includes('acquirer_margin_leap'));
});

test('the research lines are read, or reported missing', () => {
  const r = W.parseResearch('…\nEV_EBITA_RANGE: low=12.5 high=30x, median=18\nOUTSIDE_OWNERS: 12%');
  assert.deepEqual(r, { range: { low: 12.5, high: 30, median: 18, basis: 'own' }, outside: 0.12 });
  assert.deepEqual(W.parseResearch('EV_EBITA_RANGE: unknown\nOUTSIDE_OWNERS: unknown'), { range: null, outside: null });
});

test('assumptions that are incomplete or in percent are refused', () => {
  const full = ['bear', 'base', 'bull'].map(scenario => ({ ...sc, scenario }));
  assert.deepEqual(W.acquirerProblems({ scenarios: full }), []);
  assert.match(W.acquirerProblems({ scenarios: [full[0], full[1], { ...full[2], rev_growth: 12 }] }).join(), /bull: rev_growth must be a decimal/);
  assert.match(W.acquirerProblems({ scenarios: full.slice(0, 2) }).join(), /bull: scenario absent/);
});

test('peers: the median of usable multiples, and none when too few answered', () => {
  const of = (...m) => m.map((multiple, i) => ({ symbol: String(i), multiple }));
  assert.deepEqual(W.peerRange(of(12.2, 26.1, 15.9, 16.7)), { low: 12.2, high: 26.1, median: 16.3, basis: 'peers' });
  assert.equal(W.peerRange(of(12.2, 26.1, 15.9)).median, 15.9);
  assert.equal(W.peerRange(of(12.2, 334, null, 15.9)), null);
});
