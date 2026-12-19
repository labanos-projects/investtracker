<?php
// ─── quotes.php — last known quote per symbol ────────────────────────────────
// The app's only live price source is the Worker's ?symbols= (Yahoo). When that
// fails or drops a symbol, the app shows the last quote it stored here, with the
// exchange time it really had, instead of 0 (the old cachedPrice) or the
// hand-typed CACHED_FX from February. Replaces the Google Sheet fallback.
//
// Market data, not personal data: one row per symbol, shared by all users, but
// both methods need a login.
//
//   GET  quotes.php?symbols=A,B,USDDKK=X → { "A": {price, chgPct, quoteTime, tz, source, fetchedAt}, … }
//                                          quoteTime = epoch seconds or null (unknown, never "now")
//   POST quotes.php  [{symbol, price, chgPct, quoteTime, tz, source}, …]  (≤ 200 rows)
//                                          keeps a row only if its quoteTime is newer than the stored one
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');
header('Content-Type: application/json; charset=utf-8');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

define('DB_HOST', '%%DB_HOST%%');
define('DB_NAME', '%%DB_NAME%%');
define('DB_USER', '%%DB_USER%%');
define('DB_PASS', '%%DB_PASS%%');

try {
    $pdo = new PDO(
        (DB_HOST !== '' && DB_HOST[0] === '/' ? 'mysql:unix_socket=' : 'mysql:host=') . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4',
        DB_USER, DB_PASS,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );
} catch (PDOException $e) {
    http_response_code(500); echo json_encode(['error' => 'Database connection failed']); exit;
}

require_once __DIR__ . '/db_migrate.php';
run_migrations($pdo);
require_once __DIR__ . '/auth_check.php';
require_auth($pdo);

const QUOTE_SYMBOL = '/^[A-Za-z0-9.\-=^]{1,30}$/';

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    $syms = array_values(array_unique(array_filter(
        array_map('trim', explode(',', $_GET['symbols'] ?? '')),
        fn($s) => preg_match(QUOTE_SYMBOL, $s)
    )));
    if (!$syms) { echo '{}'; exit; }
    $syms = array_slice($syms, 0, 200);
    $in   = implode(',', array_fill(0, count($syms), '?'));
    $stmt = $pdo->prepare("SELECT symbol, price, chg_pct, quote_time, tz, source, fetched_at FROM quotes WHERE symbol IN ($in)");
    $stmt->execute($syms);
    $out = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[$r['symbol']] = [
            'price'     => (float)$r['price'],
            'chgPct'    => $r['chg_pct'] === null ? null : (float)$r['chg_pct'],
            'quoteTime' => $r['quote_time'] === null ? null : (int)$r['quote_time'],
            'tz'        => $r['tz'],
            'source'    => $r['source'],
            'fetchedAt' => $r['fetched_at'],
        ];
    }
    echo json_encode((object)$out);
    exit;
}

if ($method === 'POST') {
    $rows = json_decode(file_get_contents('php://input'), true);
    if (!is_array($rows) || !array_is_list($rows)) { http_response_code(400); echo json_encode(['error' => 'Expected an array']); exit; }
    $rows = array_slice($rows, 0, 200);
    // Newer quote time wins; a stored row with no time is always replaced. A row
    // without a time only fills a symbol we know nothing about.
    $stmt = $pdo->prepare("
        INSERT INTO quotes (symbol, price, chg_pct, quote_time, tz, source)
        VALUES (?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
            price      = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), VALUES(price),      quotes.price),
            chg_pct    = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), VALUES(chg_pct),    quotes.chg_pct),
            tz         = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), VALUES(tz),         quotes.tz),
            source     = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), VALUES(source),     quotes.source),
            fetched_at = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), CURRENT_TIMESTAMP, quotes.fetched_at),
            quote_time = IF(quotes.quote_time IS NULL OR (VALUES(quote_time) IS NOT NULL AND VALUES(quote_time) >= quotes.quote_time), VALUES(quote_time), quotes.quote_time)
    ");
    $saved = 0;
    foreach ($rows as $q) {
        $sym   = trim((string)($q['symbol'] ?? ''));
        $price = $q['price'] ?? null;
        if (!preg_match(QUOTE_SYMBOL, $sym) || !is_numeric($price) || (float)$price <= 0) continue;
        $chg = isset($q['chgPct']) && is_numeric($q['chgPct']) ? (float)$q['chgPct'] : null;
        $t   = isset($q['quoteTime']) && is_numeric($q['quoteTime']) && $q['quoteTime'] > 0 ? (int)$q['quoteTime'] : null;
        $tz  = isset($q['tz']) && is_string($q['tz']) ? mb_substr($q['tz'], 0, 40) : null;
        $src = isset($q['source']) && is_string($q['source']) ? mb_substr($q['source'], 0, 20) : 'yahoo';
        $stmt->execute([$sym, (float)$price, $chg, $t, $tz, $src]);
        $saved++;
    }
    echo json_encode(['saved' => $saved]);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Method not allowed']);
