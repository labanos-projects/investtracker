# CLAUDE.md — InvestTracker

> Canonical agent-context index. Read this first, then the one or two topic docs
> your change actually touches (see "Where to read next").
> Supersedes the older `.github/AI_CONTEXT.md` (now a stub).

## Project overview

**InvestTracker** is a personal investment portfolio tracker built and hosted by Peter (labanos@gmail.com).

- Live app: https://tracker.labanos.dk
- GitHub repo: https://github.com/labanos-projects/investtracker (default branch: `master`)
- GitHub access token: stored in your `~/.claude/CLAUDE.md` on your local machine — never commit it here

The app lets a logged-in user manage multiple investment portfolios, track holdings and transactions, view live price charts (Yahoo Finance), maintain a watchlist of candidate symbols, run AI-generated DCF valuation models, and score companies against a multibagger screener.

## Where to read next

This file is the index: overview, layout, deployment, and how I work. Everything
else is split by the kind of change you are making, so a frontend tweak does not
require reading the XBRL parser and vice versa.

| Changing... | Read |
|---|---|
| Any `*.js` at the repo root, `index.html` | [docs/FRONTEND.md](docs/FRONTEND.md) |
| `php/**`, the schema, auth | [docs/BACKEND.md](docs/BACKEND.md) |
| `cloudflare/screener_*.js` | [docs/SCREENER.md](docs/SCREENER.md) |
| `cloudflare/valuation_*.js`, `acquirer_engine.js` | [docs/VALUATION.md](docs/VALUATION.md) |
| `value.js`, `value_questions.js`, `value_overview.js`, `value_engine.js`, `cloudflare/value_*.js` | [docs/VALUE_VIEW.md](docs/VALUE_VIEW.md) |
| Anything that fetches fundamentals (EDGAR, Yahoo, Gemini, caching) | [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md) |
| Adding or calling an endpoint | [docs/API.md](docs/API.md) |

**Read [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md) before editing either
engine's data layer.** The screener and the valuation model both resolve
fundamentals per-field from EDGAR and Yahoo, and both carry the same XBRL traps.
Every one of those traps produced plausible, confident, wrong output in
production without throwing — which is the only reason they are written down at
all.

## Architecture overview

Three independently deployed components:

```
[ Browser ]
    │
    ├─→ GitHub Pages (tracker.labanos.dk)
    │     index.html   ← React SPA shell (no build step, Babel in-browser)
    │     app.js       ← App: state, routing, price/FX fetching
    │     ticker.js    ← TickerPage — the ONE company page
    │     chart.js     ← StockChart + PortfolioChart components
    │     screener.js  ← ScreenerView + ScoreCard + ScoreBreakdown + ScoreBlock
    │
    ├─→ Cloudflare Worker (yf-proxy.labanos.workers.dev)
    │     Proxies all Yahoo Finance API calls
    │     Runs the AI valuation (filed actuals + grounded Gemini assumptions)
    │     Runs the screener (EDGAR + Yahoo + FMP + grounded Gemini)
    │
    └─→ PHP API (Google Cloud Run, https://investtracker-prod-nqmkadep6q-ew.a.run.app/)
          Moved from one.com (labanos.dk) on 2026-12-19: one.com's bot wall blocks calls from other sites
          MySQL = Cloud SQL `labanos-mysql`, database `investtracker_prod` (own copy; no longer shared with di)
          All CRUD endpoints for portfolios, holdings, transactions, notes, valuations, watchlists, screener
          Claude's SQL access: the platform's `claude-sql` service (db `investtracker_prod`); `sql.php` is not in the container
```

## Tech stack

| Layer | Technology | Notes |
|---|---|---|
| Frontend | React 18 (UMD CDN) + Babel Standalone | No build step — JSX compiled in-browser |
| Styling | Tailwind CSS (CDN) | |
| Charts | Custom React components in chart.js | StockChart, PortfolioChart |
| Hosting | GitHub Pages | CNAME → tracker.labanos.dk |
| API proxy | Cloudflare Worker (yf-proxy) | ES modules, bundled by wrangler/esbuild |
| Backend | PHP 8 in a container on Google Cloud Run | REST JSON API (one.com copy frozen since 2026-12-19) |
| Database | Cloud SQL MySQL 8.4 (`investtracker_prod`) | Own database; password from Secret Manager at runtime |
| CI/CD | GitHub Actions | Auto-deploy on push to `master` |
| AI valuation | SEC EDGAR + Yahoo + Gemini 2.5 Flash (search-grounded) | Actuals from filings, assumptions from AI |
| Screener | SEC EDGAR + Yahoo + FMP + Gemini (search-grounded) | |

## Repository structure

```
/
├── CLAUDE.md               # This file — index; overview, layout, deploy, workflow
├── docs/
│   ├── FRONTEND.md         # SPA conventions, ticker page, display traps
│   ├── BACKEND.md          # PHP endpoints, DB schema, auth, migrations
│   ├── DATA_SOURCES.md     # EDGAR/Yahoo waterfall, XBRL traps, caching, Gemini
│   ├── SCREENER.md         # Multibagger rubric and scoring
│   ├── VALUATION.md        # DCF: filed actuals + grounded assumptions
│   ├── VALUE_VIEW.md       # Value 3.0 view: buckets, three prices, 5% test
│   └── API.md              # PHP + Worker endpoint reference
├── index.html              # React SPA shell — loads every script below, in order
├── constants.js            # API URLs, formatters, CACHED_FX, computePosition
├── components.js           # Shared UI: forms, modals, login, portfolio switcher
├── accounts.js             # Sign-in screen, request access, mailed-link pages, account sheet
├── app.js                  # App — state, view routing, price/FX fetching
├── ticker.js               # TickerPage — the shared company page
├── chart.js                # StockChart + PortfolioChart React components
├── insights.js             # PieChart + InsightsPanel (portfolio allocation)
├── valuations.js           # NewsPanel + ValuationPanel (DCF model UI)
├── acquirer_engine.js      # Valuation maths for companies that keep buying others (plain JS)
├── value_engine.js         # Value 3.0: buckets and maths (plain JS, no React)
├── value_questions.js      # Business and Management questions in the Value 3.0 section
├── value_overview.js       # The Value tab: holdings and watchlists by bucket and yield
├── value.js                # ValuePanel — the Value 3.0 section on the company page
├── tests/                  # node --test tests/*.test.mjs
├── watchlist.js            # WatchlistView, WatchlistItemRow, WatchlistAddModal
├── screener.js             # ScreenerView, ScoreCard, ScoreBreakdown, ScoreBlock
├── detail.js               # DEAD — superseded by ticker.js, not loaded by
│                           # index.html. Carries stale copies of PieChart and
│                           # InsightsPanel that would collide with insights.js
│                           # if anything ever loaded both. Delete on sight.
├── CNAME                   # tracker.labanos.dk
├── labanos-root/           # Collection page served at https://labanos.dk/ (deploy-root.yml)
├── upload_valuation.py     # CLI script to seed valuation models into the DB
│
├── cloudflare/
│   ├── worker.js           # Router — Yahoo proxy, AI valuation, screener endpoint
│   ├── screener_engine.js  # Rubric + scoring maths (pure, no I/O)
│   ├── screener_data.js    # Per-field fundamentals waterfall (EDGAR/Yahoo/FMP)
│   ├── screener_score.js   # Orchestrator — data + grounded AI → score
│   ├── screener_cache.js   # Two-layer cache (module Map + Cache API)
│   ├── valuation_data.js   # Filed actuals for the DCF (EDGAR/Yahoo) + split
│   │                       # detection + market reconciliation gate
│   ├── valuation_model.js  # DCF orchestrator — grounded research, then
│   │                       # structured assumptions, then sanity flags
│   ├── valuation_acquirer.js # The valuation of companies that keep buying others
│   ├── value_questions.js  # AI drafts for the Business and Management questions
│   ├── value_data.js       # Figures for the Value 3.0 view (Yahoo only)
│   ├── wrangler.toml       # Wrangler config (worker name: yf-proxy)
│   └── README.md           # Cloudflare Worker endpoint documentation
│
├── php/
│   ├── auth.php            # Login / logout / verify session / first-user setup
│   ├── account.php         # Request access, approve, forgot/reset password (mailed links)
│   ├── interest.php        # Public: the Health Buddy form on labanos.dk → mail to the admin
│   ├── me.php              # Change password, delete account
│   ├── lib.php             # Bootstrap for the newer endpoints (DB, migrations, auth, fail/out)
│   ├── mcp.php, mcp_lib.php # MCP server for AI assistants + its tools
│   ├── oauth_*.php         # OAuth 2.1 sign-in for MCP clients (meta, register, authorize, token, revoke)
│   ├── tokens.php          # MCP access tokens + connected apps (AI assistants sheet)
│   ├── mail_lib.php        # Tiny SMTP client (+ mail_config.php), from Cellar
│   ├── auth_check.php      # Shared middleware: require_auth($pdo)
│   ├── .htaccess           # Passes Authorization header through Apache CGI
│   ├── db_migrate.php      # Idempotent schema migrations (run on every request)
│   ├── portfolio.php       # Holdings CRUD
│   ├── portfolios.php      # Portfolio CRUD
│   ├── transactions.php    # Buy/sell transaction history
│   ├── notes.php           # Investment notes per ticker
│   ├── meta.php            # Sector/industry/country metadata (static map + FMP)
│   ├── portfolio_history.php # Portfolio value snapshot history
│   ├── valuations.php      # DCF valuation model CRUD
│   ├── watchlists.php      # Watchlist CRUD (named lists, no transactions)
│   ├── watchlist_items.php # Watchlist item CRUD (ticker, target_price, note)
│   ├── value_views.php     # The user's own choices in the Value 3.0 view
│   ├── value_questions.php # AI drafts + the user's own Business/Management answers
│   ├── value_overview.php  # Lists, choices and answers for the Value tab
│   ├── screener.php        # Screener result CRUD
│   ├── quotes.php          # Last known quote per symbol (fallback when the Worker fails)
│   └── sql.php             # Admin SQL proxy for Claude (Bearer-auth, blocks DDL)
│
└── .github/
    ├── workflows/
    │   ├── retire-onecom.yml   # Manual: take the old copy off labanos.dk's root (list/retire/restore)
    │   └── deploy-worker.yml   # Auto-deploy Cloudflare Worker on push
    └── ISSUE_TEMPLATE/
        ├── bug_report.md
        └── feature_request.md
```

## Deployment

Everything deploys automatically on push to `master`.

### `cloud-run.yml` (the live API)
Push to `master` touching `php/` or `docker/` → builds `docker/Dockerfile` and deploys Cloud Run `investtracker-staging`,
then `investtracker-prod` (only if staging's smoke test passed). Manual run → one environment. Login to Google Cloud via
Workload Identity Federation (platform repo `labanos-projects/labanos-platform`); DB password from Secret Manager;
`%%…%%` placeholders are filled from env when the container starts (`docker/render-config.php`). The DSN uses the Cloud SQL
unix socket when `DB_HOST` starts with `/`. `CLAUDE_SQL_TOKEN` / `FMP_API_KEY` come from the repo's GitHub secrets.
`sync.yml` (manual) copies one.com's tables into `investtracker_<staging|prod>` — prod needs confirm "prod" and
**overwrites the live data**; it was used once for the move. Frontend API base: `API_BASE` in `constants.js`.

### `retire-onecom.yml` (one.com cleanup, manual)
Replaces the old one.com PHP deploy, which was removed so it can't put the old API back. `list` shows which old tracker
files are on the root of labanos.dk; `retire` moves them to `~/tracker-root-backups/` on one.com (outside the web root) and
leaves an empty page; `restore` puts the newest backup back. `files: fitness` does the
same for Fitness Buddy's old backend (backup in `~/fitness-root-backups/`). `labanos.dk/cellar/` (Cellar's live frontend), `di/` and
`.well-known/` live next to them and are never touched. After `retire`, `sync.yml` can't export (it reads `auth.php` there).

### `deploy-root.yml` (the collection page on labanos.dk)
Push to `master` touching `labanos-root/` → `tools/onecom/deploy-root.sh` puts `labanos-root/index.html` and
`collection-assets/` in the root of labanos.dk on one.com. It only replaces an `index.html` that is empty or carries the page's
own `generator` mark. The page links to `#/signup` in Cellar and here; its Health Buddy form posts to `php/interest.php`.

### `deploy-worker.yml`
Triggered on **any change under `cloudflare/**`**:
1. `wrangler-action@v3` deploys to Cloudflare
2. Injects `GEMINI_API_KEY` and `FMP_API_KEY` as Worker secrets

> **Do not narrow this back to individual filenames.** It used to list
> `cloudflare/worker.js` and `cloudflare/wrangler.toml` explicitly. When the
> screener was split into `screener_*.js` modules, those files were not deploy
> triggers — two fix commits landed on `master` and silently never shipped,
> while the Worker kept serving old code and the repo said otherwise.
> If you add a file under `cloudflare/`, the glob already covers it.

A worker deploy takes roughly 1.5–2 minutes end to end (checkout, wrangler,
propagation). Testing sooner than that silently exercises the OLD code — which
reads exactly like the fix not working.

### Frontend
All frontend files (`index.html` and every `*.js` at the repo root) are served
directly from GitHub Pages — no build step. Adding a new `.js` file means adding
a `<script type="text/babel" src="...">` tag to `index.html`; nothing else picks
it up.

### GitHub Secrets required

| Secret | Used by |
|---|---|
| `SFTP_HOST` | one.com cleanup (`retire-onecom.yml`), `sync.yml` |
| `SFTP_PORT` | one.com cleanup (`retire-onecom.yml`), `sync.yml` |
| `SFTP_USER` | one.com cleanup (`retire-onecom.yml`), `sync.yml` |
| `SFTP_PASS` | one.com cleanup (`retire-onecom.yml`), `sync.yml` |
| `CLAUDE_SQL_TOKEN` | Cloud Run deploy (the `sql.php` Bearer token) |
| `CLOUDFLARE_API_TOKEN` | Worker deploy |
| `GEMINI_API_KEY` | Worker runtime |
| `FMP_API_KEY` | Worker runtime |

## Backlog

Tracked entirely in **GitHub Issues**: https://github.com/labanos-projects/investtracker/issues

> `TODO.md` is no longer used. Do not update it. All feature requests and bugs live in GitHub Issues.

At the start of each session, fetch the current open issues via the GitHub MCP tool to get the up-to-date backlog.

## Development workflow for me (Claude)

### Starting a session from a GitHub issue
1. **Read this file first**, then the topic doc(s) your change touches.
2. **Fetch the issue** via the GitHub MCP tool (or `WebFetch`) for the full title, description, and checklist.
3. **Check open Issues** for related backlog context.
4. **Identify which component(s)** are involved: frontend (root `*.js`), PHP backend (`php/`), or Cloudflare Worker (`cloudflare/`).

### GitHub access — MCP first
When the GitHub MCP is available, use it directly — no cloning needed:
- Read: `get_file_contents`
- Write: `create_or_update_file` (always include the current `sha`)
- Issues: `list_issues` / `get_issue`

Only fall back to `git clone` if the MCP is unavailable. In that case, use the PAT from `~/.claude/CLAUDE.md`. **Never commit a token** — GitHub push protection blocks it and the token becomes compromised.

**The MCP cannot delete files.** `create_or_update_file` and `push_files` both
require `content` as a string; there is no delete tool and no `sha: null` escape
hatch. A change that removes a file therefore cannot ship through the MCP alone —
it needs real git credentials, or the file has to be removed by hand in the web
UI. Plan for this *before* building a branch that deletes something.

**Whole-file writes are the only option**, so an MCP edit means re-sending the
entire file. Verify afterwards with `git hash-object <file>` against the `sha`
the API returns — they are both git blob SHA-1, so a match proves the content is
byte-identical and a mistyped file cannot ship silently.

### Verify against production, not against the diff
The four screener bugs fixed in v11/v12 all looked correct in review. Three of
them produced confident wrong numbers, and one meant the code never shipped at
all. After deploying, actually exercise the endpoint and read `diagnostics` — it
exists precisely so a wrong result can be explained instead of guessed at. Use
`?refresh=1` so you are testing live data rather than a cache hit.

Each engine doc carries its own test set and, for the valuation model, the
expected DIRECTION of the answer. Absence of errors is not evidence of
correctness: the valuation engine returned a large positive upside for every
company for five months without once throwing.

### Step-by-step for a typical feature
1. Read this `CLAUDE.md`, then the relevant `docs/*.md`
2. Fetch the relevant Issue
3. Implement via MCP file edits
4. For PHP changes: keep `%%placeholder%%` credentials — never fill them in
5. For DB schema: append an idempotent migration to `php/db_migrate.php`
6. For new write endpoints: use `require_auth($pdo)` from `auth_check.php`
7. Commit with a message referencing the issue (e.g. `fix: ... closes #N`)
8. GitHub Actions deploys automatically (worker: ~1.5–2 min, see Deployment)
9. **Verify live** (see above) before calling it done

### Never expose real credentials
DB credentials only exist in GitHub Secrets. PHP files in the repo use `%%placeholder%%` strings substituted at deploy time. Never fill them in, log them, or include them in any file.
