# Value 3.0 view

> Part of the InvestTracker agent context. Start at [CLAUDE.md](../CLAUDE.md).
> **Read this when:** changing `value.js`, `value_engine.js`, `cloudflare/value_data.js` or `php/value_views.php`.

The third way to look at a company, beside the screener (can it multibag?) and the
valuation model (what is it worth?): is it a sensible price, and what must you
believe? The method is Adam Seessel's in *Where the Money Is*: price against assets
(1.0), against today's earnings (2.0) and against earnings power (3.0), with an
earnings yield of at least 5% as the test. The buckets, their limits and the bank
test are ours. Peter approved the five buckets on 2026-12-28.

| Part | File |
|---|---|
| Figures, Yahoo only, no AI, no login | `cloudflare/value_data.js` via `?value_view=SYMBOL` |
| Buckets, starting assumptions, all maths | `value_engine.js` (plain JS, tested with `node --test tests/*.test.mjs`) |
| The section on the company page | `value.js` |
| The user's own bucket, growth and margin | `php/value_views.php`, table `value_views`; NULL = automatic |

## Buckets (first match wins, `valueBucket()`)

| Bucket | Rule | Earnings used |
|---|---|---|
| Bank or insurer | Yahoo industry | average net profit of the fiscal years Yahoo has (four) |
| Not earning yet | operating loss, unless reinvesting with a loss under 30% of revenue | none |
| Reinvesting | R&D + marketing ≥ 15% of revenue, growth ≥ 10%, not a drug company | three years' growth, mature margin |
| Asset-heavy or cyclical | a year with sales down 8%, margins that swing 20 points, or capex ≥ 20% with sales growth under 5% in the worst year | average margin, no growth |
| Steady compounder | everything else | three years' growth, today's margin |

- Where R&D is not reported (Amazon), spending 60% of gross profit counts as reinvesting.
- Growth is the slower of the average and the latest year, at most 30% (reinvesting) or 15%.
- The mature margin is a mechanical guess, half the gross margin and at most 35%, used only
  when it is above today's margin. The slider is there because this is a judgement.
- Interest paid is deducted, interest earned is not added. Share count is held flat.

## Traps

- **Net income is not earnings power.** Alphabet's last twelve months were $236bn, of which
  $129bn investment gains: a P/E of 15 on a business priced at 28× operating profit.
- **Yahoo's `OperatingRevenue` is wrong for Novo Nordisk** (729bn DKK against 309bn filed) and
  `TotalRevenue` is empty. See the header of `value_data.js` for the rule.
- **Not every capex-heavy company is cyclical.** The first version put Amazon there and
  dropped its growth. A tech company is not automatically asset-light either.
- **Serial acquirers** (Constellation, Chapters) look worse than they are, because operating
  profit is after amortisation of what they bought. Not handled yet.

## Expected direction (2026-12-28)

GOOGL ~5.1% (on the line) · NET ~1.2% · V ~4.1% · MLI ~7.1% · JYSK ~8.1% · TSM and NVDA
cyclical and failing · QBTS no test. If everything passes, something is broken.

Next, not built: the Business and Management questions (AI drafts, the user's edits kept),
and an overview of holdings by bucket and yield.
