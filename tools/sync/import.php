<?php
// Runs on the GitHub runner: php import.php dump.jsonl
// Loads an export.php dump into DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASS (the Cloud SQL proxy on the runner).
// 1. Tables the target lacks are created from one.com's own CREATE TABLE (MariaDB-only bits made MySQL 8 compatible).
// 2. Every table's rows are replaced in ONE transaction (all or nothing); only columns both sides have are copied.
// Refuses anything but *_staging, or *_prod with ALLOW_PROD=1.
$name = getenv('DB_NAME');
if (!preg_match('/_staging$/', $name) && !(preg_match('/_prod$/', $name) && getenv('ALLOW_PROD') === '1')) {
    fwrite(STDERR, "refusing: $name is not a staging database (prod needs ALLOW_PROD=1)\n"); exit(1);
}
$pdo = new PDO('mysql:host=' . getenv('DB_HOST') . ';port=' . (getenv('DB_PORT') ?: 3306) . ";dbname=$name;charset=utf8mb4",
    getenv('DB_USER'), getenv('DB_PASS'), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);

$data = []; $cur = null; $ended = false;
$in = fopen($argv[1], 'r');
while (($line = fgets($in)) !== false) {
    $o = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
    if (isset($o['table'])) { $cur = $o['table']; $data[$cur] = $o + ['rows' => []]; }
    elseif (array_key_exists('row', $o)) $data[$cur]['rows'][] = array_map(fn($v) => is_array($v) ? base64_decode($v['b64']) : $v, $o['row']);
    elseif (isset($o['missing'])) echo "::notice::{$o['missing']} does not exist on one.com — skipped\n";
    elseif (!empty($o['end'])) { $ended = true; echo "source server: {$o['server']}\n"; }
}
if (!$ended || !isset($data['users'])) { fwrite(STDERR, "dump is incomplete — nothing changed\n"); exit(1); }

// MariaDB → MySQL 8: collations MySQL doesn't know, JSON stored as LONGTEXT + CHECK(json_valid()), and table options.
function mysqlize(string $sql): string {
    $sql = preg_replace('/COLLATE[= ]+utf8mb4_uca1400_\w+/i', 'COLLATE utf8mb4_unicode_ci', $sql);
    $sql = preg_replace('/\s*CHECK \(json_valid\(`[^`]+`\)\)/i', '', $sql);
    $sql = preg_replace('/\s+PAGE_CHECKSUM=\d+|\s+TRANSACTIONAL=\d+/i', '', $sql);
    return preg_replace('/^CREATE TABLE /', 'CREATE TABLE IF NOT EXISTS ', $sql);
}
$pdo->exec('SET FOREIGN_KEY_CHECKS = 0');
$target = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
foreach ($data as $t => $d) {
    if (in_array($t, $target, true)) continue;
    try { $pdo->exec(mysqlize($d['create'])); echo "created $t\n"; }
    catch (Throwable $e) { fwrite(STDERR, "could not create $t: {$e->getMessage()}\n" . mysqlize($d['create']) . "\n"); exit(1); }
}

$pdo->beginTransaction();
try {
    foreach ($data as $t => $d) {
        $have = $pdo->query("SHOW COLUMNS FROM `$t`")->fetchAll(PDO::FETCH_COLUMN);
        $keep = array_keys(array_filter($d['columns'], fn($c) => in_array($c, $have, true)));
        $cols = array_map(fn($i) => $d['columns'][$i], $keep);
        if ($missing = array_diff($d['columns'], $cols)) echo "::notice::$t: columns only on one.com, not copied: " . implode(', ', $missing) . "\n";
        $pdo->exec("DELETE FROM `$t`");
        foreach (array_chunk($d['rows'], 300) as $chunk) {
            $ph = '(' . implode(',', array_fill(0, count($cols), '?')) . ')';
            $args = [];
            foreach ($chunk as $r) foreach ($keep as $i) $args[] = $r[$i];
            $pdo->prepare("INSERT INTO `$t` (`" . implode('`,`', $cols) . '`) VALUES ' . implode(',', array_fill(0, count($chunk), $ph)))->execute($args);
        }
        printf("%-24s %7d rows\n", $t, count($d['rows']));
    }
    $pdo->commit();
} catch (Throwable $e) {
    $pdo->rollBack();
    fwrite(STDERR, "import failed, nothing changed: " . $e->getMessage() . "\n");
    exit(1);
}
$pdo->exec('SET FOREIGN_KEY_CHECKS = 1');
echo "done\n";
