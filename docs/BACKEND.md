# PHP backend and database

> Part of the InvestTracker agent context. Start at [CLAUDE.md](../CLAUDE.md).
> **Read this when:** changing anything under `php/`, the schema, or auth.

## Database schema

All tables are MySQL on one.com — **shared across investtracker, di, and fitness_buddy** (one database, all tables together). Schema is created/migrated idempotently by `db_migrate.php`, on a container's first request and then at most once an hour.

### `users` (shared with fitness_buddy)
```sql
id INT AUTO_INCREMENT PK
name VARCHAR(100)
email VARCHAR(200) UNIQUE
password_hash VARCHAR(255)   -- bcrypt ($2y$10$...); NOT recoverable
api_token VARCHAR(64)        -- unused since 2026-12-19 (sessions are in tracker_sessions)
created_at TIMESTAMP
```

### `portfolios`
```sql
id INT AUTO_INCREMENT PK
name VARCHAR(100)
user_id INT                  -- FK to users.id
base_currency VARCHAR(3)     -- e.g. 'DKK', 'USD', 'EUR'
created_at TIMESTAMP
```

### `portfolio` (holdings — one row per ticker per portfolio)
```sql
id INT AUTO_INCREMENT PK
portfolio_id INT
ticker VARCHAR(20)           -- Internal ticker key
yh_ticker VARCHAR(30)        -- Yahoo Finance symbol
company VARCHAR(100)
ccy VARCHAR(10)              -- Stock's native currency
sector VARCHAR(100)
country VARCHAR(100)
shares DECIMAL               -- computed from transactions
avg_cost DECIMAL             -- computed from transactions
UNIQUE KEY (portfolio_id, ticker)
```

### `transactions`
```sql
id INT AUTO_INCREMENT PK
portfolio_id INT
ticker VARCHAR(20)
type ENUM('buy','sell')
shares DECIMAL
price DECIMAL
date DATE
created_at TIMESTAMP
```

### `investment_notes`
```sql
id INT AUTO_INCREMENT PK
portfolio_id INT
ticker VARCHAR(20)
content TEXT
created_at / updated_at TIMESTAMP
```

### `portfolio_snapshots`
```sql
id INT AUTO_INCREMENT PK
portfolio_id INT
snapshot_date DATE
total_value DECIMAL(18,4)
base_ccy VARCHAR(10)
UNIQUE KEY (portfolio_id, snapshot_date, base_ccy)
```

### `watchlists`
```sql
id INT AUTO_INCREMENT PK
name VARCHAR(100)
user_id INT                  -- FK to users.id
base_currency VARCHAR(3)     -- display currency for the watchlist
created_at TIMESTAMP
```

### `watchlist_items` (one row per ticker per watchlist)
```sql
id INT AUTO_INCREMENT PK
watchlist_id INT
ticker VARCHAR(20)           -- Internal ticker key
yh_ticker VARCHAR(30)        -- Yahoo Finance symbol
company VARCHAR(100)
ccy VARCHAR(10)              -- Stock's native currency
sector VARCHAR(80)           -- nullable
country VARCHAR(80)          -- nullable
target_price DECIMAL(18,6)   -- nullable; entry/buy price target
note TEXT                    -- nullable; short thesis
date_added TIMESTAMP
UNIQUE KEY (watchlist_id, ticker)
```

### `screener_results` (one row per ticker)
```sql
id INT AUTO_INCREMENT PK
ticker VARCHAR(20) UNIQUE
company / sector / industry VARCHAR
score_data JSON              -- full criteria map: score, note, source, confidence
quant_score / quant_max DECIMAL, INT
qual_score  / qual_max  DECIMAL, INT
total_score DECIMAL
max_score INT                -- DYNAMIC — varies with how many criteria had data
pct DECIMAL(5,2)
coverage_pct DECIMAL(5,2)    -- % of rubric weight that had data behind it
sgr DECIMAL(7,2)             -- sustainable growth rate, %
years_to_10x / years_to_100x SMALLINT
mktcap_usd DECIMAL(20,2)     -- FX-normalised
conviction VARCHAR(50)       -- STRONG BUY / WATCH / PASS / INSUFFICIENT DATA
red_flags JSON
sources JSON                 -- grounding citations from the AI pass
diagnostics JSON             -- which providers answered, cache counters, elapsed_ms
scored_at DATE
created_at / updated_at TIMESTAMP
```

### `valuation_models`
```sql
id INT AUTO_INCREMENT PK
portfolio_id INT             -- stored for audit; NOT used as unique key
ticker VARCHAR(20)
model_date DATE
currency VARCHAR(10)
notes TEXT
data_quality VARCHAR(24)     -- ok | warn | blocked | legacy-unverified | NULL (hand-edited)
flags JSON                   -- which sanity checks fired
diagnostics JSON             -- field_sources, split_adjustment, reconciliation,
                             -- baseline_pe vs market_pe, per_scenario, citations
basis JSON                   -- serial acquirers: starting figures; NULL = standard method
created_at / updated_at TIMESTAMP
UNIQUE KEY (ticker, model_date)
```

### `valuation_actuals` (child of valuation_models)
```sql
id, model_id INT, label ENUM('Y-2','Y-1','Y0'), fiscal_year SMALLINT
revenue, gross_profit, op_income, net_income, shares DECIMAL
```

### `valuation_scenarios` (child of valuation_models)
```sql
id, model_id INT, scenario ENUM('bear','base','bull')
scenario_weight, current_price, rev_growth, tgt_gm, tgt_om, op_conv, shr_chg DECIMAL
proj_years TINYINT, disc_rt, mos DECIMAL
multiples JSON
acq_spend, acq_multiple DECIMAL   -- serial acquirers only (multiples are then EV/EBITA)
```

### `valuation_history` (child of valuation_models)
```sql
id, model_id INT, fiscal_year SMALLINT
revenue, gross_profit, op_income, net_income, shares DECIMAL
```

### Tables owned by sibling apps (also visible via `sql.php`)
- `di`: `players`, `tournaments`, `rounds`, `matches`, `match_results`, `roster_assignments`
- `fitness_buddy`: `exercise_illustrations`

## Database — how I (Claude) work with it

Since 2026-12-19 the data lives in Cloud SQL; for ad-hoc queries I POST to the platform's `claude-sql` service (`https://claude-sql-nqmkadep6q-ew.a.run.app/`, body `{"db": "investtracker_prod", …}`, token in Secret Manager `claude-sql-token`). The old `https://labanos.dk/sql.php` (frozen one.com data) took `Authorization: Bearer <CLAUDE_SQL_TOKEN>` and a JSON body:

```json
{ "sql": "SELECT id, name FROM portfolios WHERE user_id = ?", "params": [1] }
```

- The token lives in **your local `~/.claude/CLAUDE.md`**, never in this repo.
- The endpoint **refuses** statements containing `DROP`, `TRUNCATE`, `ALTER`, `GRANT`, `REVOKE`, `CREATE USER`, `DROP USER` (DDL/privilege changes go through `db_migrate.php` and a PR).
- The endpoint **logs every query** to PHP's error log (one.com server-side, not git-tracked) for audit.

### Safety rule (I follow this every session)
- `SELECT` / `SHOW` / `DESCRIBE` / `EXPLAIN` — I run them freely.
- `INSERT` / `UPDATE` / `DELETE` — I first show you the matching rows (a `SELECT … WHERE …` preview) and the exact write statement, and wait for your explicit "yes" in chat before executing.
- `DROP` / `ALTER` / `TRUNCATE` / `GRANT` — endpoint blocks these. Schema changes go in `php/db_migrate.php` and ship through a PR.

### Migrations can only be triggered by a real PHP request
`run_migrations()` runs on the first PHP request a new container gets (and hourly after that), so a schema change ships as soon
as *any* endpoint is hit. Note that `labanos.dk/*.php` appears to filter
non-browser clients — automated fetches return an empty body — so the
practical way to apply a migration is to load the app in a browser once.

## PHP gotchas

### Apache strips Authorization header on shared hosting

`auth_check.php` uses a 3-fallback approach: `HTTP_AUTHORIZATION` → `REDIRECT_HTTP_AUTHORIZATION` → `getallheaders()`. `.htaccess` also adds `SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1`. New PHP endpoints doing auth must use `require_auth($pdo)` from `auth_check.php` (or, for `sql.php`, the dedicated `CLAUDE_SQL_TOKEN` check).

### Every endpoint needs a login (since 2026-12-19)

Reads included: before this the API was public "read-only" and `portfolio.php` /
`watchlist_items.php` took writes without any token. Now every endpoint except
`auth.php` (login, setup check) and `meta.php` (static sector map, no data) starts
with `$user = require_auth($pdo)` and checks ownership with the helpers in
`auth_check.php`: `require_portfolio`, `require_watchlist`, `require_portfolio_row`
(holdings, transactions by id), `require_watchlist_item`. Someone else's row is a
404. Lists (`portfolios.php`, `watchlists.php`, notes, transactions without
`portfolio_id`) return only the user's own rows. Notes have `user_id` (migration
13; ticker-scoped, so portfolio_id can't say whose they are). Valuation models and
screener results stay shared per ticker, but only for logged-in users. The
frontend adds the token to every API call in one place (fetch wrapper in
`constants.js`) and shows the sign-in screen until there is a session.

### Logins, members and sessions (like Cellar, since 2026-12-19)

- A login = a `users` row + an active `tracker_members` row (`status` active|disabled, `is_admin`,
  optional `password_hash` that wins over `users.password_hash`). The first migration run made every
  user with a real password hash a member (Cellar-only rows copied from one.com have `'!cellar-only'`
  and stay out) and `TRACKER_ADMIN_EMAIL` admin. Disable someone: `UPDATE tracker_members SET
  status='disabled'` (their sessions stop at once).
- Sessions: `tracker_sessions` (SHA-256 of a 32-byte bearer token, 180 days, one row per device).
  Logging in no longer logs other devices out. `users.api_token` is no longer read or written.
  Stored in `localStorage` as `auth_token`; any 401 from the API clears it and reloads to the sign-in screen.
- `account.php` (public; the mailed one-time tokens are the authorisation): request access → confirm
  mail (24 h) → admin approve mail (14 days, Reply-To = requester) → approve/reject; forgot password →
  reset link (1 h) → new password, other sessions end. Tokens in `tracker_tokens` (SHA-256 only),
  requests in `tracker_signups`. Links go to `https://tracker.labanos.dk/#/confirm|approve|reset?t=…`
  (`accounts.js`); the page acts only on a tap. A login attempt with the right password for a request
  that isn't through answers 403 `{reason: unconfirmed|pending}`.
- Mail: `mail_lib.php` + `mail_config.php` (copied from Cellar), filled at container start from the
  org secrets `SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM` (passed by cloud-run.yml). No SMTP_HOST =
  sign-up and forgot answer 503, nothing else breaks.
- `me.php`: change password (other devices logged out), delete account (everything the member owns;
  shared valuations/screener/quotes stay; the last admin gets 409). **New user-owned tables must be
  added to the delete list in me.php.**
- `users.password_hash` is bcrypt — not recoverable.

### Method override for DELETE/PUT

PHP on Apache shared hosting sometimes has issues with `DELETE`/`PUT`. Endpoints support `POST?_method=DELETE` and `POST?_method=PUT`.

### DB migrations are idempotent

`db_migrate.php` checks `INFORMATION_SCHEMA` before altering. It used to run on every request, which cost each API call about 100 ms; `migrate_hourly()` now limits it to once an hour per container. A deploy starts new containers, so a new migration still runs right away. Adding new migrations means appending to this file. `valuations.php` additionally bootstraps its own tables and columns inline, in the same idempotent style and behind the same limit.

### Sector/industry/country metadata

`meta.php` uses a static ticker map with FMP fallback. (The screener gets
sector/industry from Yahoo's `assetProfile` module instead, which does work.)

### Watchlists vs portfolios

A `watchlist` is a list of candidate symbols you're *thinking* about; a `portfolio` is what you actually own. Watchlists have no transactions, no snapshots, no holdings — just `{ticker, target_price, note}` rows. They share the user-scoped naming model (`watchlists.user_id`, `watchlists.base_currency`) so the frontend can render them the same way as portfolios.

## AI assistants: MCP + OAuth (2026-12-19, ported from Cellar)

- `mcp.php` is a stateless MCP server (JSON-RPC over HTTP POST, no SSE). Tools live in `mcp_lib.php`:
  list_portfolios, get_holdings, get_transactions, add_transaction, get_notes, add_note, get_watchlists,
  add_to_watchlist, get_quotes, get_screener_score. They use the same ownership helpers as the endpoints
  (`require_portfolio` etc.), which throw `ApiError` inside MCP (`$GLOBALS['tracker_throw']`).
- Auth is `Bearer tracker_…` from `tracker_api_tokens`: hand-made in the app (your name → AI assistants,
  `tokens.php`) or issued by OAuth (`oauth_*.php`, grants in `tracker_oauth_grants`). App sessions never open
  mcp.php and MCP tokens never open the app endpoints.
- Holdings maths matches `computePosition()` in constants.js. Prices are the stored `quotes` rows, FX the
  stored `<CCY>DKK=X` quotes — MCP never calls Yahoo.
- `tracker_base()` (oauth_lib.php) is the issuer/resource URL, taken from the Host Cloud Run routed on, so
  staging and prod each name themselves. Tables are created by `mcp_migrate()` on first use.
- Shared bootstrap for the newer endpoints is `lib.php` (account, tokens, mcp, oauth). Helper files are
  denied in `.htaccess`.
