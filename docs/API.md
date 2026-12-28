# API endpoints

> Part of the InvestTracker agent context. Start at [CLAUDE.md](../CLAUDE.md).
> **Read this when:** calling or adding an endpoint on either the PHP backend or the Cloudflare Worker.

## PHP backend (https://labanos.dk/)

All endpoints return JSON. Every endpoint except `auth.php`, `account.php`, `interest.php` and `meta.php` requires `Authorization: Bearer <user-token>`, reads included, and only returns or changes the user's own portfolios, watchlists, holdings, transactions and notes (someone else's id → 404).

| File | Method | Path / Query | Description |
|---|---|---|---|
| `auth.php` | GET | `?setup_check=1` | Check if first-user setup is needed |
| `auth.php` | GET | (with token) | Verify token → `{id, name, email}` |
| `auth.php` | POST | `?setup=1` | Create first user (one-time) |
| `auth.php` | POST | (login) | `{email, password}` → `{id, name, email, token}` |
| `auth.php` | DELETE | (via POST `?_method=DELETE`) | Log out this device |
| `account.php` | POST | `{action: signup\|confirm\|decide\|forgot\|reset, …}` | Public. Request access, confirm, approve/reject, password reset (see BACKEND.md) |
| `account.php` | GET | `?action=decision\|reset&t=TOKEN` | Public. Read a mailed link before acting on it |
| `interest.php` | POST | `{project:'health-buddy', name, email, message?}` | Public. The form on labanos.dk; mails the admin, stores nothing but a rate-limit hash |
| `me.php` | POST | `{action:'password', current, password}` / `{action:'delete', password}` | Change password / delete account |
| `tokens.php` | GET / POST / DELETE | `{name}` · `?id=N` · `?app=N` | MCP access tokens (shown once) and connected OAuth apps. App session only |
| `mcp.php` | POST | JSON-RPC 2.0 (MCP, stateless JSON) | AI assistants. `Bearer tracker_…` (token or OAuth), never an app session |
| `oauth_meta.php`, `oauth_register.php`, `oauth_authorize.php`, `oauth_token.php`, `oauth_revoke.php` | | OAuth 2.1 (PKCE S256, DCR, CIMD) | Public. Sign-in for MCP clients; also `/.well-known/oauth-*` via `.htaccess` |
| `portfolios.php` | GET | `?user_id=N` | List portfolios for a user |
| `portfolios.php` | POST | | Create portfolio |
| `portfolios.php` | PUT | `?id=N` | Rename portfolio or change base_currency |
| `portfolios.php` | DELETE | `?id=N` | Delete portfolio |
| `portfolio.php` | GET | `?portfolio_id=N` | List holdings |
| `portfolio.php` | POST | | Add holding |
| `portfolio.php` | POST | `?batch=1&portfolio_id=N` | Bulk seed holdings |
| `portfolio.php` | PUT | `?id=N` | Update holding |
| `portfolio.php` | DELETE | `?id=N` | Remove holding |
| `transactions.php` | GET | `?portfolio_id=N&ticker=X` | List transactions |
| `transactions.php` | POST | | Add transaction |
| `transactions.php` | DELETE | `?id=N` | Delete transaction |
| `notes.php` | GET | `?portfolio_id=N&ticker=X` | Get notes |
| `notes.php` | POST | | Save note |
| `notes.php` | DELETE | `?id=N` | Delete note |
| `meta.php` | GET | `?ticker=X` | Get `{sector, industry, country}` |
| `portfolio_history.php` | GET | `?portfolio_id=N` | Get snapshot history |
| `portfolio_history.php` | POST | | Save snapshot |
| `valuations.php` | GET | `?ticker=X` | Get latest DCF model |
| `valuations.php` | POST | | Upsert full DCF model |
| `valuations.php` | DELETE | `?id=N` | Delete model and child records |
| `watchlists.php` | GET | | List all watchlists |
| `watchlists.php` | POST | | Create watchlist `{name, base_currency?}` |
| `watchlists.php` | PUT | `?id=N` | Rename or change base_currency |
| `watchlists.php` | DELETE | `?id=N` | Delete (only if no items remain) |
| `watchlist_items.php` | GET | `?watchlist_id=N` | List items on a watchlist |
| `watchlist_items.php` | POST | | Add item |
| `watchlist_items.php` | POST | `?batch=1&watchlist_id=N` | Bulk seed items |
| `watchlist_items.php` | PUT | `?id=N` | Update fields |
| `watchlist_items.php` | DELETE | `?id=N` | Remove item |
| `quotes.php` | GET | `?symbols=A,B,USDDKK=X` | Last stored quote per symbol `{price, chgPct, quoteTime, tz, source, fetchedAt}` |
| `quotes.php` | POST | `[{symbol, price, chgPct, quoteTime, tz, source}]` | Store live quotes (newer quote time wins) |
| `value_views.php` | GET | `?ticker=X` | The user's own bucket, growth and margin for the Value 3.0 view, or `null` |
| `value_views.php` | POST | `{ticker, bucket, growth, margin}` | Save them; `null` = automatic, all three `null` deletes the row |
| `value_overview.php` | GET | | `{lists, views, answers, drafts}`: every open holding and watchlist company, with the user's Value 3.0 choices and answers |
| `value_questions.php` | GET | `?ticker=X&symbol=Y` | `{draft, answers}`: the shared AI draft for the Yahoo symbol, and the user's own answers for the ticker |
| `value_questions.php` | POST | `{ticker, question, verdict, note}` | Save an own answer; `verdict: null` removes it |
| `value_questions.php` | POST | `{draft}` | Store a draft (called by the Worker) |
| `screener.php` | GET | | List all screener results |
| `screener.php` | GET | `?ticker=X` | Full result incl. `score_data` |
| `screener.php` | POST | | Upsert (called by the Worker after scoring) |
| `screener.php` | DELETE | `?ticker=X` | Delete a result |
| **`sql.php`** | **POST** | (Bearer `CLAUDE_SQL_TOKEN`) | **Claude's admin SQL proxy — see [BACKEND.md](BACKEND.md)** |

## Cloudflare Worker (https://yf-proxy.labanos.workers.dev/)

`?score_ticker=` and `?generate_valuation=` accept `&stream=1`: the answer is then one JSON
object per line, `{stage: 'data' | 'research', data}` as each part lands and
`{stage: 'done', status, data}` last, where `status` and `data` are what the plain request
would have returned. The HTTP status is 200 once the login is accepted. `fetchStaged()` in
`constants.js` reads it.

| Query Param | Description |
|---|---|
| `?symbols=AAPL,NVDA,NOVO-B.CO` | Batch real-time prices |
| `?quote=NVDA` | Full ticker snapshot for the ticker page: price, chgPct, currency, company, sector, industry, market cap, P/E |
| `?value_view=JYSK.CO[&refresh=1]` | Figures behind the Value 3.0 view: last 12 months, fiscal years, balance, in the quote currency. No AI. See [VALUE_VIEW.md](VALUE_VIEW.md) |
| `?value_questions=JYSK.CO[&refresh=1][&stream=1][&dry=1]` | AI drafts for the Business and Management questions. Requires login; saved unless `dry=1` |
| `?chart=AAPL&range=1y` | Historical chart data |
| `?search=novo nordisk` | Ticker autocomplete |
| `?news=AAPL` | Latest news headlines |
| `?generate_valuation=AAPL&portfolio_id=1[&current_price=...][&refresh=1]` | AI DCF valuation (Bearer-auth). Actuals from filings, assumptions from grounded Gemini. 422 = inputs failed the reconciliation gate and nothing was saved. See [VALUATION.md](VALUATION.md). |
| `?index_movers=SP500[&refresh=1]` | Index constituents ranked by contribution (weight × return) for `SP500`, `NDX`, `DJI`, `OMXC25`, `DAX`. Weights come from iShares ETF holdings files (SP500/NDX/DAX), price (DJI) or Nasdaq's published monthly weights (OMXC25); `weights.basis` says which. Returns `index`, `explained` (Σ contributions — compare with `index.chgPct`), `breadth`, `coverage`, `constituents[]` and `diagnostics`. See `cloudflare/markets.js`. |
| `?score_ticker=NVDA[&refresh=1]` | Screener score (Bearer-auth). `refresh=1` bypasses all caches. See [SCREENER.md](SCREENER.md). |

Chart ranges: `1d`, `5d`, `1mo`, `3mo`, `6mo`, `1y`, `2y`, `5y`, `max`.

Note: `chgPct` is returned as a **fraction** from `?quote=` and as a
**percentage** from `?symbols=`. See [FRONTEND.md](FRONTEND.md#display-traps).
