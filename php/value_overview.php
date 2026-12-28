<?php
// ─── value_overview.php — everything the Value 3.0 overview needs from the database ─
// GET → {
//   lists:   [{kind: 'portfolio'|'watchlist', id, name, items: [{ticker, yh_ticker, company, ccy}]}],
//   views:   {ticker: {bucket, growth, margin}},        the user's own choices
//   answers: {ticker: {question: verdict}},             the user's own answers
//   drafts:  {YAHOO_SYMBOL: {question: verdict}}        AI drafts for the symbols above
// }
// Holdings sold to zero are left out. The company figures come from the Worker (?value_view=).
require_once __DIR__ . '/lib.php';
$user = require_auth($pdo);
if (method() !== 'GET') fail(405, 'Method not allowed');

function rows($pdo, $sql, $args) {
    $s = $pdo->prepare($sql);
    $s->execute($args);
    return $s->fetchAll();
}

$lists = [];
$add = function ($kind, $rows) use (&$lists) {
    foreach ($rows as $r) {
        $key = $kind . $r['id'];
        if (!isset($lists[$key])) $lists[$key] = ['kind' => $kind, 'id' => (int)$r['id'], 'name' => $r['name'], 'items' => []];
        $lists[$key]['items'][] = ['ticker' => $r['ticker'], 'yh_ticker' => $r['yh_ticker'] ?: $r['ticker'], 'company' => $r['company'], 'ccy' => $r['ccy']];
    }
};
$add('portfolio', rows($pdo,
    "SELECT p.id, p.name, h.ticker, h.yh_ticker, h.company, h.ccy
     FROM portfolios p
     JOIN portfolio h ON h.portfolio_id = p.id
     JOIN (SELECT portfolio_id, ticker, SUM(CASE WHEN type = 'buy' THEN shares ELSE -shares END) AS held
           FROM transactions GROUP BY portfolio_id, ticker) t ON t.portfolio_id = p.id AND t.ticker = h.ticker
     WHERE p.user_id = ? AND t.held > 0.000001
     ORDER BY p.id, h.ticker", [$user['id']]));
$add('watchlist', rows($pdo,
    "SELECT w.id, w.name, i.ticker, i.yh_ticker, i.company, i.ccy
     FROM watchlists w JOIN watchlist_items i ON i.watchlist_id = w.id
     WHERE w.user_id = ? ORDER BY w.id, i.ticker", [$user['id']]));

$views = [];
foreach (rows($pdo, 'SELECT ticker, bucket, growth, margin FROM value_views WHERE user_id = ?', [$user['id']]) as $r) {
    $views[$r['ticker']] = [
        'bucket' => $r['bucket'],
        'growth' => $r['growth'] === null ? null : (float)$r['growth'],
        'margin' => $r['margin'] === null ? null : (float)$r['margin'],
    ];
}
$answers = [];
foreach (rows($pdo, 'SELECT ticker, question, verdict FROM value_answers WHERE user_id = ?', [$user['id']]) as $r) {
    $answers[$r['ticker']][$r['question']] = $r['verdict'];
}

$symbols = [];
foreach ($lists as $l) foreach ($l['items'] as $i) $symbols[strtoupper($i['yh_ticker'])] = true;
$symbols = array_map('strval', array_keys($symbols));
$drafts = [];
if ($symbols) {
    $in = implode(',', array_fill(0, count($symbols), '?'));
    foreach (rows($pdo, "SELECT symbol, draft FROM value_drafts WHERE symbol IN ($in)", $symbols) as $r) {
        $d = json_decode($r['draft'], true);
        foreach (($d['answers'] ?? []) as $q => $a) $drafts[$r['symbol']][$q] = $a['verdict'] ?? 'unknown';
    }
}

out(['lists' => array_values($lists), 'views' => (object)$views, 'answers' => (object)$answers, 'drafts' => (object)$drafts]);
