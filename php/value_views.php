<?php
// ─── value_views.php — the user's own choices in the Value 3.0 view ──────────
// One row per user and ticker (the app's ticker, as for notes). A null field means
// "automatic": the app works it out from the company's figures (value_engine.js).
//
//   GET  value_views.php?ticker=X → {bucket, growth, margin} or null
//   POST value_views.php  {ticker, bucket, growth, margin}   all three null = delete the row
require_once __DIR__ . '/lib.php';
$user = require_auth($pdo);

const VALUE_BUCKETS = ['reinvesting', 'compounder', 'cyclical', 'bank', 'early'];

function value_percent($v, $name) {
    if ($v === null) return null;
    if (!is_int($v) && !is_float($v) || $v < 0 || $v > 100) fail(400, "$name must be a number from 0 to 100, or null");
    return round($v, 1);
}

if (method() === 'GET') {
    $q = $pdo->prepare('SELECT bucket, growth, margin FROM value_views WHERE user_id = ? AND ticker = ?');
    $q->execute([$user['id'], trim($_GET['ticker'] ?? '')]);
    $r = $q->fetch();
    out($r ? [
        'bucket' => $r['bucket'],
        'growth' => $r['growth'] === null ? null : (float)$r['growth'],
        'margin' => $r['margin'] === null ? null : (float)$r['margin'],
    ] : null);
}

if (method() === 'POST') {
    $b = body();
    $ticker = trim((string)($b['ticker'] ?? ''));
    if ($ticker === '' || strlen($ticker) > 30) fail(400, 'ticker is required');
    $bucket = $b['bucket'] ?? null;
    if ($bucket !== null && !in_array($bucket, VALUE_BUCKETS, true)) fail(400, 'Unknown bucket');
    $growth = value_percent($b['growth'] ?? null, 'growth');
    $margin = value_percent($b['margin'] ?? null, 'margin');

    if ($bucket === null && $growth === null && $margin === null) {
        $pdo->prepare('DELETE FROM value_views WHERE user_id = ? AND ticker = ?')->execute([$user['id'], $ticker]);
    } else {
        $pdo->prepare('INSERT INTO value_views (user_id, ticker, bucket, growth, margin) VALUES (?, ?, ?, ?, ?)
                       ON DUPLICATE KEY UPDATE bucket = VALUES(bucket), growth = VALUES(growth), margin = VALUES(margin)')
            ->execute([$user['id'], $ticker, $bucket, $growth, $margin]);
    }
    out(['ok' => true]);
}

fail(405, 'Method not allowed');
