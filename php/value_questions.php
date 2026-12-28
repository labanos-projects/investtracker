<?php
// ─── value_questions.php — Business and Management answers in the Value 3.0 view ─
// Two kinds, stored apart: the AI's draft (one per company, shared, written by the Worker
// with the user's login) and the user's own answers, which no draft can touch.
//
//   GET  value_questions.php?ticker=X&symbol=Y → {draft: {…}|null, answers: {question: {verdict, note, updated_at}}}
//   POST value_questions.php  {ticker, question, verdict, note}   verdict null = back to the draft
//   POST value_questions.php  {draft: {symbol, company, model, drafted_at, answers}}
require_once __DIR__ . '/lib.php';
$user = require_auth($pdo);

const VALUE_QUESTIONS = ['share', 'market', 'moat', 'owners', 'drivers'];
const VALUE_VERDICTS  = ['yes', 'partly', 'no', 'unknown'];

function value_key($v, $name) {
    $v = is_string($v) ? trim($v) : '';
    if ($v === '' || strlen($v) > 30) fail(400, "$name is required");
    return $v;
}
function value_text($v, $max) { return is_string($v) ? mb_substr(trim($v), 0, $max) : ''; }

// Only the known fields are kept, and only http(s) links: the page shows them to every user.
function clean_draft($d) {
    $out = [
        'symbol' => value_key($d['symbol'] ?? null, 'symbol'),
        'company' => value_text($d['company'] ?? '', 200),
        'model' => value_text($d['model'] ?? '', 60),
        'drafted_at' => value_text($d['drafted_at'] ?? '', 10),
        'answers' => [],
    ];
    foreach (VALUE_QUESTIONS as $q) {
        $a = $d['answers'][$q] ?? null;
        if (!is_array($a) || !in_array($a['verdict'] ?? null, VALUE_VERDICTS, true)) fail(400, "The draft has no usable answer for $q");
        $sources = [];
        foreach (array_slice(is_array($a['sources'] ?? null) ? $a['sources'] : [], 0, 5) as $s) {
            $url = is_string($s['url'] ?? null) && preg_match('~^https?://~i', $s['url']) ? $s['url'] : null;
            $sources[] = ['title' => value_text($s['title'] ?? '', 200), 'url' => $url];
        }
        $out['answers'][$q] = ['verdict' => $a['verdict'], 'why' => value_text($a['why'] ?? '', 1000), 'sources' => $sources];
    }
    return $out;
}

if (method() === 'GET') {
    $q = $pdo->prepare('SELECT draft FROM value_drafts WHERE symbol = ?');
    $q->execute([strtoupper(trim($_GET['symbol'] ?? ''))]);
    $draft = $q->fetchColumn();
    $q = $pdo->prepare('SELECT question, verdict, note, DATE(updated_at) AS updated_at FROM value_answers WHERE user_id = ? AND ticker = ?');
    $q->execute([$user['id'], trim($_GET['ticker'] ?? '')]);
    $answers = [];
    foreach ($q->fetchAll() as $r) $answers[$r['question']] = ['verdict' => $r['verdict'], 'note' => $r['note'] ?? '', 'updated_at' => $r['updated_at']];
    out(['draft' => $draft ? json_decode($draft, true) : null, 'answers' => (object)$answers]);
}

if (method() === 'POST') {
    $b = body();
    if (isset($b['draft'])) {
        if (!is_array($b['draft'])) fail(400, 'draft must be an object');
        $d = clean_draft($b['draft']);
        $pdo->prepare('INSERT INTO value_drafts (symbol, draft) VALUES (?, ?) ON DUPLICATE KEY UPDATE draft = VALUES(draft)')
            ->execute([strtoupper($d['symbol']), json_encode($d, JSON_UNESCAPED_UNICODE)]);
        out(['ok' => true]);
    }
    $ticker = value_key($b['ticker'] ?? null, 'ticker');
    $question = $b['question'] ?? null;
    if (!in_array($question, VALUE_QUESTIONS, true)) fail(400, 'Unknown question');
    $verdict = $b['verdict'] ?? null;
    if ($verdict === null) {
        $pdo->prepare('DELETE FROM value_answers WHERE user_id = ? AND ticker = ? AND question = ?')->execute([$user['id'], $ticker, $question]);
        out(['ok' => true]);
    }
    if (!in_array($verdict, VALUE_VERDICTS, true)) fail(400, 'Unknown verdict');
    $pdo->prepare('INSERT INTO value_answers (user_id, ticker, question, verdict, note) VALUES (?, ?, ?, ?, ?)
                   ON DUPLICATE KEY UPDATE verdict = VALUES(verdict), note = VALUES(note), updated_at = CURRENT_TIMESTAMP')
        ->execute([$user['id'], $ticker, $question, $verdict, value_text($b['note'] ?? '', 2000)]);
    out(['ok' => true]);
}

fail(405, 'Method not allowed');
