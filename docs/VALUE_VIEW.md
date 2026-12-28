# Value 3.0 view

> Part of the InvestTracker agent context. Start at [CLAUDE.md](../CLAUDE.md).
> **Read this when:** changing `value.js`, `value_questions.js`, `value_overview.js`, `value_engine.js`, `cloudflare/value_data.js`,
> `cloudflare/value_questions.js`, `php/value_views.php` or `php/value_questions.php`.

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
| AI drafts for the five questions, login needed | `cloudflare/value_questions.js` via `?value_questions=SYMBOL` |
| The questions on the company page | `value_questions.js` (loaded before `value.js`) |
| Drafts (shared) and the user's own answers (private) | `php/value_questions.php`, tables `value_drafts` and `value_answers` |
| The overview (the Value tab) | `value_overview.js`, lists and answers from `php/value_overview.php` |
| The user's own bucket, growth and margin | `php/value_views.php`, table `value_views`; NULL = automatic |

## Buckets (first match wins, `valueBucket()`)

| Bucket | Rule | Earnings used |
|---|---|---|
| Bank or insurer | Yahoo industry | average net profit of the fiscal years Yahoo has (four); the last 12 months when profit rose every year |
| Not earning yet | operating loss, unless reinvesting with a loss under 30% of revenue | none |
| Reinvesting | R&D + marketing ≥ 15% of revenue, growth ≥ 10%, not a drug company | three years' growth, mature margin |
| Asset-heavy or cyclical | a year with sales down 8%, an operating margin that has fallen 20 points from an earlier year, or capex ≥ 20% with sales growth under 5% in the worst year | average margin, no growth |
| Steady compounder | everything else | three years' growth, today's margin |

- Where R&D is not reported (Amazon), spending 60% of gross profit counts as reinvesting.
- Growth is the slower of the average and the latest year, at most 30% (reinvesting) or 15%.
- The mature margin is a mechanical guess, half the gross margin and at most 35%, used only
  when it is above today's margin. The slider is there because this is a judgement.
- **A bank whose profit rose every year** (`valueRisingBank()`: every fiscal year and again in the
  last 12 months, Nu Holdings) is measured on the last 12 months, with a growth slider that starts
  at 0%. The average put Nu at 2.1%, on a profit a third of today's. The page warns that good years
  can hide loan losses. Other banks keep the average and have no slider. Peter's OK, 2026-12-28.
- **Serial acquirers** (`valueAcquirer()`: purchases of at least 5% of revenue in every year but
  one, amortisation at least 5% of revenue) are measured on operating profit before amortisation,
  and start with no growth, because past growth was bought. Counting both the write-down as profit
  and the bought growth as free would flatter them twice. This is a rule inside the buckets, not a
  sixth bucket, and one big deal (Broadcom) does not trigger it.
- Interest paid is deducted, interest earned is not added. Share count is held flat.

## Borderline companies

When two buckets fit and the choice decides the verdict, the page shows both yields with what has to
come true for each (`valueBelief()`), and the user picks the one that counts. The automatic bucket
counts until then. Peter asked for this on 2026-12-28, over TSMC. `valueOtherBucket()`:

- Cyclical on **one** sign only, but sales grew at least 10% a year → also the growth bucket. TSMC:
  heavy capex and a 5% sales fall in 2023, 3.2% or 6.1%.
- Growing, with a margin at least 20 points above its recent low → also cyclical. NVIDIA: 8.9% or 4.4%.

Of 55 companies across all portfolios and the watchlist, those two and Lam Research qualify. If many do, the rule has
become too loose: the point is to mark the few where the figures can't decide.

## Business and Management questions

Low share of its market? Large and growing market? Clear competitive advantage? Do managers
act like owners? Do they understand what drives value? Price, the sixth, is the 5% test.

- Three layers, never mixed: a figure from the accounts (`valueFacts`), the AI's draft, the
  user's own answer. The own answer wins, and sits in its own table so a new draft can't touch it.
- **No total score**, on purpose: a sum would hide a failed price test behind a good business.
- Drafting is two passes (research with web search, then strict JSON from those notes only).
  If the research did no search it is asked once more, then it is an error: an answer from
  memory reads exactly like a researched one.
- Sources are matched per question through Gemini's grounding supports. A question without
  one says so. Google's redirect links stop working, so the page's own address is stored.
- Read on 2026-12-28 for GOOGL, JYSK, NOVO-B, V, QBTS, ZEAL and MLI: right company each time, 4 to
  11 searches, 30 to 70 seconds. Weak spots: market sizes can be two years old, two runs can disagree
  on a close call (GOOGL's market share: no, then partly), and some sources are secondary sites.
- Question ids live in the Worker, the PHP file and the page; a test checks that they agree.
- Try it without saving: `?value_questions=SYMBOL&dry=1` with a login. `diagnostics.notes` holds
  the research behind each answer.

## The overview

All holdings and watchlist companies by bucket, best yield first. Lists can be switched on and
off; the first visit shows the open portfolio and the watchlists.

- `valueResolve()` applies the user's choices for both the company page and the overview, so the
  two can't show different yields.
- One Worker call per company: the first alone (one Yahoo handshake), then three at a time, and one
  retry for what failed. A burst gets 429. Figures are kept in the browser for six hours.
- A yield can rest on a margin the company has never earned (ServiceNow: 35% against 10%). The row
  says so when the difference is five points or more.

## Traps

- **Net income is not earnings power.** Alphabet's last twelve months were $236bn, of which
  $129bn investment gains: a P/E of 15 on a business priced at 28× operating profit.
- **Yahoo's `OperatingRevenue` is wrong for Novo Nordisk** (729bn DKK against 309bn filed) and
  `TotalRevenue` is empty. See the header of `value_data.js` for the rule.
- **A rising margin is not a cycle.** The first rule measured the range, so NVIDIA (21% to 66%) was
  cyclical and got no growth. It now measures the fall, and a margin 20 points above its low gets
  a warning instead. Peter's OK, 2026-12-28.
- **Not every capex-heavy company is cyclical.** The first version put Amazon there and
  dropped its growth. A tech company is not automatically asset-light either.
- **Yahoo's insider percentage is not what managers own.** It includes a foundation at Jyske Bank
  (28.7%) but not Novo Holdings at Novo Nordisk (5.3%). It is shown, labelled as Yahoo's, and
  not given to the AI, which credited the 5.3% to Novo Holdings when it was.
- **Amortisation is not only acquisitions.** Yahoo does not split off software built in-house,
  which is a real cost, so a serial acquirer's profit can be somewhat flattered. The page says so.

## Expected direction (2026-12-28)

CHG negative (interest above operating profit) · CSU ~6.0% · GOOGL ~5.1% (on the line) · NET ~1.2% · V ~4.1% · MLI ~7.1% · JYSK ~8.1% · NU ~6.0% · TSM cyclical
and failing · NVDA ~8.9%, steady compounder with a margin warning · QBTS no test. If everything passes, something is broken.

