// ─── acquirer_engine.js — valuing a company that keeps buying others ─────────
//
// Plain JavaScript, no React. The maths is mirrored in
// cloudflare/valuation_acquirer.js, which runs it before saving;
// tests/acquirer.test.mjs fails if the two ever give different answers.
//
// Why these companies need their own method: what they pay for businesses is
// written off through the accounts, so reported earnings say little about what
// the businesses earn. Here profit is counted BEFORE those write-downs, and the
// purchases are paid for in cash instead: each one adds profit AND net debt.
//
// `b` is the model's basis: last-12-month revenue and ebita, net_debt (millions),
// shares (millions), interest_rate, and outside_share, the part of the profit
// that belongs to co-owners of the subsidiaries.

function projectAcquirer(sc, b) {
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
function calcAcquirerFV(sc, rows, b) {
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
function acquirerOwnedFV(sc, b) {
  const without = { ...sc, acq_spend: 0 };
  return calcAcquirerFV(without, projectAcquirer(without, b), b).fv;
}
