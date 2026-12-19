<?php
// Runs ON one.com (piped over SSH into `php`, in the web root). Uses the same DB credentials as the live API (read from
// the deployed auth.php). Read-only: writes InvestTracker's tables as JSON lines (schema + rows) to stdout.
// Used by .github/workflows/sync.yml; import.php reads the output.
const TABLES = ['users', 'portfolios', 'portfolio', 'transactions', 'investment_notes', 'portfolio_snapshots',
    'watchlists', 'watchlist_items', 'screener_results',
    'valuation_models', 'valuation_scenarios', 'valuation_actuals', 'valuation_history'];
$src = file_get_contents('auth.php');
$c = [];
foreach (['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASS'] as $k) {
    if (!preg_match("/define\\('$k',\\s*'((?:[^'\\\\]|\\\\.)*)'\\)/", $src, $m)) { fwrite(STDERR, "no $k in auth.php\n"); exit(1); }
    $c[$k] = stripcslashes($m[1]);
}
$pdo = new PDO("mysql:host={$c['DB_HOST']};dbname={$c['DB_NAME']};charset=utf8mb4", $c['DB_USER'], $c['DB_PASS'],
    [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);

function out_line($v) { echo json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION), "\n"; }
function cell($v) { return ($v === null || mb_check_encoding((string) $v, 'UTF-8')) ? $v : ['b64' => base64_encode($v)]; }

$have = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
foreach (TABLES as $t) {
    if (!in_array($t, $have, true)) { out_line(['missing' => $t]); continue; }
    $create = $pdo->query("SHOW CREATE TABLE `$t`")->fetch(PDO::FETCH_NUM)[1];
    $cols = $pdo->query("SHOW COLUMNS FROM `$t`")->fetchAll(PDO::FETCH_COLUMN);
    out_line(['table' => $t, 'columns' => $cols, 'create' => $create]);
    $st = $pdo->query("SELECT * FROM `$t`");
    while ($r = $st->fetch(PDO::FETCH_ASSOC)) out_line(['row' => array_map('cell', array_values($r))]);
}
out_line(['end' => true, 'server' => $pdo->getAttribute(PDO::ATTR_SERVER_VERSION)]);
