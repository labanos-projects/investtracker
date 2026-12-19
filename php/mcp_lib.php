<?php
// MCP: lets a member's own AI assistant (Claude, ChatGPT, Cursor …) read and update their portfolios.
// mcp.php speaks the protocol; this file has the access tokens and the tools. Not served directly (.htaccess).
// Same model as Cellar's mcp_lib.php.
//
// Access tokens (tracker_api_tokens) are separate from app sessions on purpose: they only open mcp.php,
// never the app's own endpoints, each one has a name ("Claude on my laptop"), shows when it was last used,
// and can be revoked from the app (your name → AI assistants) without logging anything else out.
// Only a SHA-256 of the token is stored; the token itself is shown once, when it is made.
//
// Every tool works on the token owner's own portfolios and watchlists only, through the same ownership
// checks as the app's endpoints (auth_check.php). Screener scores and stored quotes are shared, as in the app.
require_once __DIR__ . '/oauth_lib.php';

const MCP_TOKEN_PREFIX = 'tracker_';
const MCP_MAX_TOKENS = 10;

function mcp_migrate($pdo) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_api_tokens (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        user_id       INT NOT NULL,
        grant_id      INT NULL COMMENT 'OAuth grant (oauth_lib.php); NULL = made by hand in the app',
        name          VARCHAR(80) NOT NULL,
        token_hash    CHAR(64) NOT NULL,
        token_hint    VARCHAR(8) NOT NULL COMMENT 'last 4 characters, so the user can tell tokens apart',
        created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_used_at  DATETIME NULL,
        expires_at    DATETIME NULL,
        revoked_at    DATETIME NULL,
        UNIQUE KEY uniq_api_token (token_hash),
        KEY idx_api_token_user (user_id),
        KEY idx_api_token_grant (grant_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    oauth_migrate($pdo);
}

// ── Tokens ───────────────────────────────────────────────────────────────────────────────────────────────────

function mcp_create_token($pdo, $uid, $name) {
    $n = $pdo->prepare("SELECT COUNT(*) FROM tracker_api_tokens WHERE user_id = ? AND revoked_at IS NULL AND grant_id IS NULL");
    $n->execute([$uid]);
    if ((int)$n->fetchColumn() >= MCP_MAX_TOKENS) fail(400, 'You have ' . MCP_MAX_TOKENS . ' tokens already — revoke one first.');
    $token = MCP_TOKEN_PREFIX . bin2hex(random_bytes(24));
    $pdo->prepare("INSERT INTO tracker_api_tokens (user_id, name, token_hash, token_hint) VALUES (?, ?, ?, ?)")
        ->execute([$uid, $name, hash('sha256', $token), substr($token, -4)]);
    return ['id' => (int)$pdo->lastInsertId(), 'token' => $token];
}

function mcp_tokens($pdo, $uid) {
    $s = $pdo->prepare("SELECT id, name, token_hint, created_at, last_used_at FROM tracker_api_tokens
                        WHERE user_id = ? AND revoked_at IS NULL AND grant_id IS NULL ORDER BY created_at DESC");
    $s->execute([$uid]);
    return array_map(fn($t) => ['id' => (int)$t['id']] + $t, $s->fetchAll());
}

// The member behind an access token (same shape as current_user()), or null. Disabled members are out at once.
function mcp_user($pdo) {
    $token = bearer_token();
    if (!$token || strpos($token, MCP_TOKEN_PREFIX) !== 0) return null;
    // Hand-made tokens, or access tokens of a connected app whose grant is still live and that haven't expired.
    $s = $pdo->prepare("SELECT u.id, u.name, u.email, m.is_admin, t.id AS token_id, t.last_used_at, t.grant_id
                        FROM tracker_api_tokens t
                        JOIN users u ON u.id = t.user_id
                        JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active'
                        LEFT JOIN tracker_oauth_grants g ON g.id = t.grant_id
                        WHERE t.token_hash = ? AND t.revoked_at IS NULL
                          AND (t.expires_at IS NULL OR t.expires_at > NOW())
                          AND (t.grant_id IS NULL OR (g.revoked_at IS NULL AND g.user_id = t.user_id))");
    $s->execute([hash('sha256', $token)]);
    $u = $s->fetch();
    if (!$u) return null;
    if (!$u['last_used_at'] || strtotime($u['last_used_at']) < time() - 300) {
        $pdo->prepare("UPDATE tracker_api_tokens SET last_used_at = NOW() WHERE id = ?")->execute([$u['token_id']]);
        if ($u['grant_id']) $pdo->prepare("UPDATE tracker_oauth_grants SET last_used_at = NOW() WHERE id = ?")->execute([$u['grant_id']]);
    }
    return ['id' => (int)$u['id'], 'name' => $u['name'], 'email' => $u['email'], 'is_admin' => (bool)$u['is_admin']];
}

// ── Helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

// Drops nulls and empty strings, so answers stay short (they count against the assistant's context).
function mcp_compact($a) {
    $out = [];
    foreach ($a as $k => $v) {
        if (is_array($v)) { $v = mcp_compact($v); if ($v === [] && !is_int($k)) continue; }
        if ($v === null || $v === '') continue;
        $out[$k] = $v;
    }
    return array_keys($out) === range(0, count($out) - 1) ? array_values($out) : $out;
}

function mcp_num($v, $what, $min = 0, $required = true) {
    if ($v === null || $v === '') { if ($required) fail(400, "$what is required"); return null; }
    if (!is_numeric($v) || (float)$v < $min) fail(400, "$what must be a number" . ($min > 0 ? ' above 0' : ($min === 0 ? ' of 0 or more' : '')));
    return (float)$v;
}

function mcp_ticker($v, $what = 'ticker') {
    $t = strtoupper(trim((string)$v));
    if ($t === '' || !preg_match('/^[A-Z0-9.\-^=]{1,20}$/', $t)) fail(400, "$what must be a ticker like AAPL or NOVO-B");
    return $t;
}

function mcp_date($v) {
    $d = trim((string)($v ?? ''));
    if ($d === '') return date('Y-m-d');
    $dt = DateTime::createFromFormat('!Y-m-d', $d);
    if (!$dt || $dt->format('Y-m-d') !== $d) fail(400, 'date must be YYYY-MM-DD');
    if ($dt > new DateTime('tomorrow')) fail(400, 'date can’t be in the future');
    return $d;
}

function mcp_r($v, $d = 2) { return $v === null ? null : round((float)$v, $d); }

// Last stored quote per Yahoo symbol (quotes.php keeps them fresh whenever the app loads prices).
function mcp_quotes($pdo, $symbols) {
    $symbols = array_values(array_unique(array_filter($symbols)));
    if (!$symbols) return [];
    $s = $pdo->prepare("SELECT symbol, price, chg_pct, quote_time FROM quotes WHERE symbol IN (" . implode(',', array_fill(0, count($symbols), '?')) . ")");
    $s->execute($symbols);
    $out = [];
    foreach ($s->fetchAll() as $q) $out[$q['symbol']] = $q;
    return $out;
}

// DKK per one unit of each currency, from the stored <CCY>DKK=X quotes. Missing rate → null.
function mcp_fx($pdo, $ccys) {
    $ccys = array_values(array_unique(array_map('strtoupper', array_filter($ccys))));
    $q = mcp_quotes($pdo, array_map(fn($c) => $c . 'DKK=X', array_diff($ccys, ['DKK'])));
    $fx = ['DKK' => 1.0];
    foreach ($ccys as $c) if ($c !== 'DKK') $fx[$c] = isset($q[$c . 'DKK=X']) ? (float)$q[$c . 'DKK=X']['price'] : null;
    return $fx;
}

// Price as stored for a holding. GBp (pence) quotes are 1/100 GBP, as in the app.
function mcp_quote_time($t) { return $t ? gmdate('Y-m-d H:i', (int)$t) . ' UTC' : null; }

// ── Tools ─────────────────────────────────────────────────────────────────────────────────────────────────────

function mcp_tools($pdo, $user) {
    $ro = ['readOnlyHint' => true, 'destructiveHint' => false, 'openWorldHint' => false];
    $rw = ['readOnlyHint' => false, 'destructiveHint' => false, 'openWorldHint' => false];
    $pf = ['type' => 'integer', 'description' => 'portfolio_id from list_portfolios'];
    $tk = ['type' => 'string', 'description' => 'Ticker as the app shows it, e.g. AAPL or NOVO-B'];

    $tools = [
        'list_portfolios' => [
            'title' => 'List my portfolios',
            'description' => 'My portfolios with their base currency, number of open positions and market value '
                . '(from the last stored prices, in the portfolio’s base currency).',
            'inputSchema' => ['type' => 'object', 'properties' => new stdClass()],
            'annotations' => $ro,
        ],
        'get_holdings' => [
            'title' => 'Holdings in a portfolio',
            'description' => 'Every position in one portfolio: shares held, average buy price (fees included), last stored '
                . 'price and day change, market value and unrealised gain in the stock’s currency and in the portfolio’s base '
                . 'currency, and weight. Positions sold to zero are left out unless include_closed is true.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'portfolio_id' => $pf,
                'include_closed' => ['type' => 'boolean', 'default' => false],
            ], 'required' => ['portfolio_id']],
            'annotations' => $ro,
        ],
        'get_transactions' => [
            'title' => 'Transactions',
            'description' => 'Buy and sell transactions in a portfolio, oldest first; optionally for one ticker.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'portfolio_id' => $pf, 'ticker' => $tk,
                'limit' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 1000, 'default' => 300],
            ], 'required' => ['portfolio_id']],
            'annotations' => $ro,
        ],
        'add_transaction' => [
            'title' => 'Record a buy or sell',
            'description' => 'Records a buy or sell in a portfolio. Price is per share in the stock’s own currency; fees in '
                . 'the same currency. For a ticker that is not in the portfolio yet, also give company, yh_ticker (the Yahoo '
                . 'Finance symbol, e.g. NOVO-B.CO) and ccy; the holding is created first. Selling more than is held is refused.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'portfolio_id' => $pf, 'ticker' => $tk,
                'type' => ['type' => 'string', 'enum' => ['buy', 'sell']],
                'shares' => ['type' => 'number', 'exclusiveMinimum' => 0],
                'price' => ['type' => 'number', 'exclusiveMinimum' => 0],
                'fees' => ['type' => 'number', 'minimum' => 0, 'default' => 0],
                'date' => ['type' => 'string', 'description' => 'YYYY-MM-DD; default today'],
                'note' => ['type' => 'string'],
                'company' => ['type' => 'string', 'description' => 'Only for a new holding'],
                'yh_ticker' => ['type' => 'string', 'description' => 'Only for a new holding: Yahoo Finance symbol'],
                'ccy' => ['type' => 'string', 'description' => 'Only for a new holding: trading currency, e.g. USD, DKK, EUR'],
            ], 'required' => ['portfolio_id', 'ticker', 'type', 'shares', 'price']],
            'annotations' => $rw,
        ],
        'get_notes' => [
            'title' => 'My investment notes',
            'description' => 'My private notes, newest first; optionally for one ticker.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'ticker' => $tk, 'limit' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 200, 'default' => 50],
            ]],
            'annotations' => $ro,
        ],
        'add_note' => [
            'title' => 'Write an investment note',
            'description' => 'Adds a private, dated note about a ticker (thesis, earnings takeaways, reasons for a trade …).',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'ticker' => $tk, 'text' => ['type' => 'string'],
                'date' => ['type' => 'string', 'description' => 'YYYY-MM-DD; default today'],
                'portfolio_id' => ['type' => 'integer', 'description' => 'Optional: the portfolio the note is about'],
            ], 'required' => ['ticker', 'text']],
            'annotations' => $rw,
        ],
        'get_watchlists' => [
            'title' => 'My watchlists',
            'description' => 'My watchlists with every candidate: last stored price, target price, distance to target and my note.',
            'inputSchema' => ['type' => 'object', 'properties' => new stdClass()],
            'annotations' => $ro,
        ],
        'add_to_watchlist' => [
            'title' => 'Add to a watchlist',
            'description' => 'Adds a candidate to one of my watchlists, or updates its target price and note if it is already there.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'watchlist_id' => ['type' => 'integer', 'description' => 'watchlist_id from get_watchlists'],
                'ticker' => $tk, 'company' => ['type' => 'string'],
                'yh_ticker' => ['type' => 'string', 'description' => 'Yahoo Finance symbol; default the ticker'],
                'ccy' => ['type' => 'string', 'default' => 'USD'],
                'target_price' => ['type' => 'number', 'exclusiveMinimum' => 0],
                'note' => ['type' => 'string'],
            ], 'required' => ['watchlist_id', 'ticker', 'company']],
            'annotations' => $rw,
        ],
        'get_quotes' => [
            'title' => 'Last stored prices',
            'description' => 'The last price the app stored for Yahoo Finance symbols (e.g. AAPL, NOVO-B.CO, USDDKK=X), with '
                . 'the day change and the time of the quote. Not a live feed: it is as fresh as the last time the app loaded prices.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'symbols' => ['type' => 'array', 'items' => ['type' => 'string'], 'minItems' => 1, 'maxItems' => 100],
            ], 'required' => ['symbols']],
            'annotations' => $ro,
        ],
        'get_screener_score' => [
            'title' => 'Multibagger screener score',
            'description' => 'The latest stored multibagger screener score for a ticker: total and part scores, conviction, '
                . 'growth, years to 10x/100x, red flags and when it was scored. Null if the ticker has never been scored in the app.',
            'inputSchema' => ['type' => 'object', 'properties' => [
                'ticker' => $tk, 'detail' => ['type' => 'boolean', 'default' => false, 'description' => 'Include the per-criterion breakdown'],
            ], 'required' => ['ticker']],
            'annotations' => $ro,
        ],
    ];
    // securitySchemes: ChatGPT reads it per tool; every tool needs the signed-in member (OAuth scope 'tracker').
    $list = [];
    foreach ($tools as $name => $t) $list[] = ['name' => $name] + $t + ['securitySchemes' => [['type' => 'oauth2', 'scopes' => [OAUTH_SCOPE]]]];
    return $list;
}

// Runs one tool. Returns data (JSON-encoded for the assistant); fail() inside throws ApiError → a tool error.
function mcp_call($pdo, $user, $name, $a) {
    switch ($name) {
        case 'list_portfolios':    return mcp_portfolios($pdo, $user);
        case 'get_holdings':       return mcp_holdings($pdo, $user, $a);
        case 'get_transactions':   return mcp_transactions($pdo, $user, $a);
        case 'add_transaction':    return mcp_add_transaction($pdo, $user, $a);
        case 'get_notes':          return mcp_notes($pdo, $user, $a);
        case 'add_note':           return mcp_add_note($pdo, $user, $a);
        case 'get_watchlists':     return mcp_watchlists($pdo, $user);
        case 'add_to_watchlist':   return mcp_watch($pdo, $user, $a);
        case 'get_quotes':         return mcp_get_quotes($pdo, $a);
        case 'get_screener_score': return mcp_screener($pdo, $a);
    }
    throw new ApiError("Unknown tool: $name", -32602);
}

// ── Portfolios and holdings ─────────────────────────────────────────────────────────────────────────────────

// Positions of one portfolio, the same maths as computePosition() in constants.js: shares = bought − sold,
// average cost = (bought shares × price + fees) / bought shares.
function mcp_positions($pdo, $pfId, $base, $includeClosed = false) {
    $h = $pdo->prepare("SELECT ticker, yh_ticker, company, ccy, sector, country FROM portfolio WHERE portfolio_id = ? ORDER BY ticker");
    $h->execute([$pfId]);
    $holdings = $h->fetchAll();
    $t = $pdo->prepare("SELECT ticker,
                               SUM(CASE WHEN type = 'buy'  THEN shares ELSE 0 END) AS bought,
                               SUM(CASE WHEN type = 'sell' THEN shares ELSE 0 END) AS sold,
                               SUM(CASE WHEN type = 'buy'  THEN shares * price + fees ELSE 0 END) AS cost,
                               MIN(date) AS first_buy
                        FROM transactions WHERE portfolio_id = ? GROUP BY ticker");
    $t->execute([$pfId]);
    $tx = [];
    foreach ($t->fetchAll() as $r) $tx[$r['ticker']] = $r;

    $quotes = mcp_quotes($pdo, array_column($holdings, 'yh_ticker'));
    $fx = mcp_fx($pdo, array_merge(array_map(fn($x) => $x === 'GBP' || $x === 'GBX' ? 'GBP' : $x, array_column($holdings, 'ccy')), [$base]));

    $rows = []; $total = 0.0; $missing = [];
    foreach ($holdings as $p) {
        $r = $tx[$p['ticker']] ?? ['bought' => 0, 'sold' => 0, 'cost' => 0, 'first_buy' => null];
        $shares = (float)$r['bought'] - (float)$r['sold'];
        if (abs($shares) < 1e-9 && !$includeClosed) continue;
        $avg = (float)$r['bought'] > 0 ? (float)$r['cost'] / (float)$r['bought'] : null;
        $q = $quotes[$p['yh_ticker']] ?? null;
        $ccy = strtoupper($p['ccy']);
        // Pence-quoted London lines: the app stores GBp prices; values are counted in GBP.
        $div = in_array($p['ccy'], ['GBp', 'GBX'], true) ? 100 : 1;
        $valCcy = in_array($p['ccy'], ['GBp', 'GBX'], true) ? 'GBP' : $ccy;
        $price = $q ? (float)$q['price'] : null;
        $value = $price !== null ? $shares * $price / $div : null;
        $rate = ($fx[$valCcy] ?? null) !== null && ($fx[strtoupper($base)] ?? null) ? $fx[$valCcy] / $fx[strtoupper($base)] : null;
        $valueBase = $value !== null && $rate !== null ? $value * $rate : null;
        if ($valueBase === null && abs($shares) > 1e-9) $missing[] = $p['ticker'];
        else $total += (float)$valueBase;
        $rows[] = [
            'ticker' => $p['ticker'], 'company' => $p['company'], 'yh_ticker' => $p['yh_ticker'], 'ccy' => $p['ccy'],
            'sector' => $p['sector'], 'country' => $p['country'],
            'shares' => round($shares, 6), 'avg_cost' => mcp_r($avg, 4), 'first_buy' => $r['first_buy'],
            'price' => mcp_r($price, 4), 'day_change_pct' => $q && $q['chg_pct'] !== null ? mcp_r($q['chg_pct'], 2) : null,
            'price_time' => $q ? mcp_quote_time($q['quote_time']) : null,
            'value' => mcp_r($value), 'gain' => $value !== null && $avg !== null ? mcp_r($value - $shares * $avg / $div) : null,
            'gain_pct' => $price !== null && $avg ? mcp_r(($price / $avg - 1) * 100) : null,
            'value_base' => mcp_r($valueBase),
            'gain_base' => $valueBase !== null && $avg !== null ? mcp_r(($value - $shares * $avg / $div) * $rate) : null,
        ];
    }
    foreach ($rows as &$row) if ($row['value_base'] !== null && $total > 0) $row['weight_pct'] = round($row['value_base'] / $total * 100, 1);
    unset($row);
    usort($rows, fn($x, $y) => ($y['value_base'] ?? -1) <=> ($x['value_base'] ?? -1));
    return ['rows' => $rows, 'total' => round($total, 2), 'missing' => $missing];
}

function mcp_portfolios($pdo, $user) {
    $s = $pdo->prepare("SELECT id, name, base_currency FROM portfolios WHERE user_id = ? ORDER BY id");
    $s->execute([$user['id']]);
    $out = [];
    foreach ($s->fetchAll() as $p) {
        $base = $p['base_currency'] ?: 'DKK';
        $pos = mcp_positions($pdo, (int)$p['id'], $base);
        $out[] = mcp_compact(['portfolio_id' => (int)$p['id'], 'name' => $p['name'], 'base_currency' => $base,
            'positions' => count($pos['rows']), 'market_value' => $pos['total'],
            'without_price' => $pos['missing'] ?: null]);
    }
    $w = $pdo->prepare("SELECT COUNT(*) FROM watchlists WHERE user_id = ?");
    $w->execute([$user['id']]);
    return ['portfolios' => $out, 'watchlists' => (int)$w->fetchColumn()];
}

function mcp_holdings($pdo, $user, $a) {
    $pfId = require_portfolio($pdo, $user, $a['portfolio_id'] ?? 0);
    $p = $pdo->prepare("SELECT name, base_currency FROM portfolios WHERE id = ?");
    $p->execute([$pfId]);
    $pf = $p->fetch();
    $base = $pf['base_currency'] ?: 'DKK';
    $pos = mcp_positions($pdo, $pfId, $base, !empty($a['include_closed']));
    return mcp_compact([
        'portfolio' => $pf['name'], 'base_currency' => $base, 'market_value' => $pos['total'],
        'note' => 'Prices are the last ones the app stored (price_time). *_base values are in the base currency.'
            . ($pos['missing'] ? ' No stored price or FX rate for: ' . implode(', ', $pos['missing']) . ' — left out of the total.' : ''),
        'holdings' => array_map('mcp_compact', $pos['rows']),
    ]);
}

function mcp_transactions($pdo, $user, $a) {
    $pfId = require_portfolio($pdo, $user, $a['portfolio_id'] ?? 0);
    $limit = max(1, min(1000, (int)($a['limit'] ?? 300)));
    $sql = "SELECT id, ticker, DATE_FORMAT(date,'%Y-%m-%d') AS date, type, shares, price, fees, note
            FROM transactions WHERE portfolio_id = ?";
    $args = [$pfId];
    if (!empty($a['ticker'])) { $sql .= " AND ticker = ?"; $args[] = mcp_ticker($a['ticker']); }
    $s = $pdo->prepare("$sql ORDER BY date DESC, id DESC LIMIT $limit");
    $s->execute($args);
    $rows = array_reverse(array_map(fn($r) => mcp_compact([
        'id' => (int)$r['id'], 'ticker' => $r['ticker'], 'date' => $r['date'], 'type' => $r['type'],
        'shares' => (float)$r['shares'], 'price' => (float)$r['price'], 'fees' => (float)$r['fees'] ?: null, 'note' => $r['note'],
    ]), $s->fetchAll()));
    return ['transactions' => $rows, 'count' => count($rows)];
}

function mcp_add_transaction($pdo, $user, $a) {
    $pfId = require_portfolio($pdo, $user, $a['portfolio_id'] ?? 0);
    $ticker = mcp_ticker($a['ticker'] ?? '');
    $type = $a['type'] ?? '';
    if (!in_array($type, ['buy', 'sell'], true)) fail(400, 'type must be buy or sell');
    $shares = mcp_num($a['shares'] ?? null, 'shares', 1e-9);
    $price = mcp_num($a['price'] ?? null, 'price', 1e-9);
    $fees = mcp_num($a['fees'] ?? 0, 'fees', 0, false) ?? 0.0;
    $date = mcp_date($a['date'] ?? null);
    $note = mb_substr(trim((string)($a['note'] ?? '')), 0, 500);

    $pdo->beginTransaction();
    try {
        $h = $pdo->prepare("SELECT id FROM portfolio WHERE portfolio_id = ? AND ticker = ? FOR UPDATE");
        $h->execute([$pfId, $ticker]);
        $created = false;
        if (!$h->fetchColumn()) {
            if ($type === 'sell') fail(400, "$ticker isn’t in this portfolio, so there is nothing to sell");
            $company = trim((string)($a['company'] ?? ''));
            $ccy = trim((string)($a['ccy'] ?? ''));
            if ($company === '' || $ccy === '') fail(400, "$ticker is new in this portfolio: give company, ccy and yh_ticker too");
            if (!preg_match('/^(GBp|[A-Za-z]{3})$/', $ccy)) fail(400, 'ccy must be a currency code like USD, DKK or EUR');
            $ccy = $ccy === 'GBp' ? 'GBp' : strtoupper($ccy);
            $yh = trim((string)($a['yh_ticker'] ?? '')) ?: $ticker;
            $pdo->prepare("INSERT INTO portfolio (portfolio_id, ticker, yh_ticker, company, ccy) VALUES (?,?,?,?,?)")
                ->execute([$pfId, $ticker, mb_substr($yh, 0, 30), mb_substr($company, 0, 100), $ccy]);
            $created = true;
        }
        if ($type === 'sell') {
            $s = $pdo->prepare("SELECT COALESCE(SUM(CASE WHEN type='buy' THEN shares ELSE -shares END), 0)
                                FROM transactions WHERE portfolio_id = ? AND ticker = ?");
            $s->execute([$pfId, $ticker]);
            $held = (float)$s->fetchColumn();
            if ($shares > $held + 1e-9) fail(400, "Only $held shares of $ticker are held — can’t sell $shares");
        }
        $pdo->prepare("INSERT INTO transactions (portfolio_id, ticker, date, type, shares, price, fees, note) VALUES (?,?,?,?,?,?,?,?)")
            ->execute([$pfId, $ticker, $date, $type, $shares, $price, $fees, $note]);
        $id = (int)$pdo->lastInsertId();
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
    return mcp_compact(['ok' => true, 'transaction_id' => $id, 'holding_created' => $created ?: null,
        'recorded' => "$type $shares $ticker @ $price on $date"]);
}

// ── Notes ───────────────────────────────────────────────────────────────────────────────────────────────────

function mcp_notes($pdo, $user, $a) {
    $limit = max(1, min(200, (int)($a['limit'] ?? 50)));
    $sql = "SELECT id, ticker, portfolio_id, DATE_FORMAT(date,'%Y-%m-%d') AS date, text FROM investment_notes WHERE user_id = ?";
    $args = [$user['id']];
    if (!empty($a['ticker'])) { $sql .= " AND ticker = ?"; $args[] = mcp_ticker($a['ticker']); }
    $s = $pdo->prepare("$sql ORDER BY date DESC, id DESC LIMIT $limit");
    $s->execute($args);
    return ['notes' => array_map(fn($n) => mcp_compact(['id' => (int)$n['id'], 'ticker' => $n['ticker'],
        'portfolio_id' => $n['portfolio_id'] ? (int)$n['portfolio_id'] : null, 'date' => $n['date'], 'text' => $n['text']]), $s->fetchAll())];
}

function mcp_add_note($pdo, $user, $a) {
    $ticker = mcp_ticker($a['ticker'] ?? '');
    $text = trim((string)($a['text'] ?? ''));
    if ($text === '') fail(400, 'text is required');
    if (mb_strlen($text) > 20000) fail(400, 'Keep the note under 20,000 characters');
    $pfId = !empty($a['portfolio_id']) ? require_portfolio($pdo, $user, $a['portfolio_id']) : 0; // 0 = not tied to a portfolio, as in the app
    $date = mcp_date($a['date'] ?? null);
    $pdo->prepare("INSERT INTO investment_notes (user_id, portfolio_id, ticker, date, text) VALUES (?, ?, ?, ?, ?)")
        ->execute([$user['id'], $pfId, $ticker, $date, $text]);
    return ['ok' => true, 'note_id' => (int)$pdo->lastInsertId()];
}

// ── Watchlists ──────────────────────────────────────────────────────────────────────────────────────────────

function mcp_watchlists($pdo, $user) {
    $w = $pdo->prepare("SELECT id, name, base_currency FROM watchlists WHERE user_id = ? ORDER BY id");
    $w->execute([$user['id']]);
    $lists = $w->fetchAll();
    $out = [];
    foreach ($lists as $l) {
        $i = $pdo->prepare("SELECT ticker, yh_ticker, company, ccy, sector, country, target_price, note, DATE(date_added) AS added
                            FROM watchlist_items WHERE watchlist_id = ? ORDER BY date_added, ticker");
        $i->execute([$l['id']]);
        $items = $i->fetchAll();
        $q = mcp_quotes($pdo, array_column($items, 'yh_ticker'));
        $out[] = ['watchlist_id' => (int)$l['id'], 'name' => $l['name'], 'items' => array_map(function ($it) use ($q) {
            $p = isset($q[$it['yh_ticker']]) ? (float)$q[$it['yh_ticker']]['price'] : null;
            $tgt = $it['target_price'] !== null ? (float)$it['target_price'] : null;
            return mcp_compact(['ticker' => $it['ticker'], 'company' => $it['company'], 'yh_ticker' => $it['yh_ticker'],
                'ccy' => $it['ccy'], 'sector' => $it['sector'], 'country' => $it['country'], 'price' => mcp_r($p, 4),
                'target_price' => $tgt, 'to_target_pct' => $p && $tgt ? mcp_r(($tgt / $p - 1) * 100, 1) : null,
                'note' => $it['note'], 'added' => $it['added']]);
        }, $items)];
    }
    return ['watchlists' => $out];
}

function mcp_watch($pdo, $user, $a) {
    $wlId = require_watchlist($pdo, $user, $a['watchlist_id'] ?? 0);
    $ticker = mcp_ticker($a['ticker'] ?? '');
    $company = trim((string)($a['company'] ?? ''));
    if ($company === '') fail(400, 'company is required');
    $yh = trim((string)($a['yh_ticker'] ?? '')) ?: $ticker;
    $ccy = trim((string)($a['ccy'] ?? '')) ?: 'USD';
    if (!preg_match('/^(GBp|[A-Za-z]{3})$/', $ccy)) fail(400, 'ccy must be a currency code like USD, DKK or EUR');
    $ccy = $ccy === 'GBp' ? 'GBp' : strtoupper($ccy);
    $tgt = mcp_num($a['target_price'] ?? null, 'target_price', 1e-9, false);
    $note = isset($a['note']) ? trim((string)$a['note']) : null;
    $s = $pdo->prepare("SELECT id FROM watchlist_items WHERE watchlist_id = ? AND ticker = ?");
    $s->execute([$wlId, $ticker]);
    if ($id = $s->fetchColumn()) {
        $pdo->prepare("UPDATE watchlist_items SET target_price = COALESCE(?, target_price), note = COALESCE(?, note) WHERE id = ?")
            ->execute([$tgt, $note === '' ? null : $note, $id]);
        return ['ok' => true, 'updated' => true, 'item_id' => (int)$id];
    }
    $pdo->prepare("INSERT INTO watchlist_items (watchlist_id, ticker, yh_ticker, company, ccy, target_price, note) VALUES (?,?,?,?,?,?,?)")
        ->execute([$wlId, $ticker, mb_substr($yh, 0, 30), mb_substr($company, 0, 100), $ccy, $tgt, $note === '' ? null : $note]);
    return ['ok' => true, 'added' => true, 'item_id' => (int)$pdo->lastInsertId()];
}

// ── Prices and screener ─────────────────────────────────────────────────────────────────────────────────────

function mcp_get_quotes($pdo, $a) {
    $syms = $a['symbols'] ?? [];
    if (!is_array($syms) || !$syms) fail(400, 'symbols must be a list');
    $syms = array_slice(array_values(array_filter(array_map(fn($x) => strtoupper(trim((string)$x)), $syms),
        fn($x) => preg_match('/^[A-Z0-9.\-^=]{1,30}$/', $x))), 0, 100);
    $q = mcp_quotes($pdo, $syms);
    $out = [];
    foreach ($syms as $sym) {
        $r = $q[$sym] ?? null;
        $out[] = $r ? mcp_compact(['symbol' => $sym, 'price' => (float)$r['price'],
            'day_change_pct' => $r['chg_pct'] !== null ? mcp_r($r['chg_pct'], 2) : null, 'time' => mcp_quote_time($r['quote_time'])])
            : ['symbol' => $sym, 'price' => null];
    }
    return ['quotes' => $out];
}

function mcp_screener($pdo, $a) {
    $ticker = mcp_ticker($a['ticker'] ?? '');
    $s = $pdo->prepare("SELECT * FROM screener_results WHERE ticker = ? ORDER BY scored_at DESC, id DESC LIMIT 1");
    $s->execute([$ticker]);
    $r = $s->fetch();
    if (!$r) return ['ticker' => $ticker, 'score' => null, 'note' => 'Not scored yet. Score it in the app (Screener).'];
    $j = fn($v) => is_string($v) ? json_decode($v, true) : $v;
    return mcp_compact([
        'ticker' => $r['ticker'], 'company' => $r['company'], 'sector' => $r['sector'], 'industry' => $r['industry'],
        'total' => mcp_r($r['total_score'], 1), 'max' => (int)$r['max_score'], 'pct' => mcp_r($r['pct'], 1),
        'quant' => mcp_r($r['quant_score'], 1) . ' / ' . (int)$r['quant_max'],
        'qual' => mcp_r($r['qual_score'], 1) . ' / ' . (int)$r['qual_max'],
        'conviction' => $r['conviction'], 'coverage_pct' => mcp_r($r['coverage_pct'], 0),
        'growth_rate' => $r['sgr'] !== null ? mcp_r($r['sgr'], 3) : null,
        'years_to_10x' => mcp_r($r['years_to_10x'], 1), 'years_to_100x' => mcp_r($r['years_to_100x'], 1),
        'mktcap_usd' => $r['mktcap_usd'] !== null ? (float)$r['mktcap_usd'] : null,
        'red_flags' => $j($r['red_flags']), 'scored_at' => $r['scored_at'],
        'breakdown' => !empty($a['detail']) ? $j($r['score_data']) : null,
    ]);
}
