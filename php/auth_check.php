<?php
// ─── Auth helper ─────────────────────────────────────────────────────────────
// Included by other PHP endpoints after $pdo is established.
// Every endpoint except auth.php and meta.php calls require_auth($pdo) for every method, reads included
// (since 2026-12-19), then the ownership checks below.

// Apache on shared hosting (CGI/FastCGI) often strips HTTP_AUTHORIZATION from
// $_SERVER.  This helper tries every known fallback before giving up.
function get_auth_header() {
    // Standard path
    if (!empty($_SERVER['HTTP_AUTHORIZATION'])) {
        return $_SERVER['HTTP_AUTHORIZATION'];
    }
    // Some Apache rewrite setups prefix with REDIRECT_
    if (!empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
        return $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
    }
    // CGI/FastCGI fallback via getallheaders()
    if (function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            if (strtolower($k) === 'authorization') return $v;
        }
    }
    return '';
}

function require_auth($pdo) {
    $header = get_auth_header();
    if (!preg_match('/^Bearer (.+)$/', $header, $m)) {
        http_response_code(401);
        echo json_encode(['error' => 'Authentication required — please log in']);
        exit;
    }
    $token = trim($m[1]);
    $stmt  = $pdo->prepare("SELECT id, name, email FROM users WHERE api_token = ?");
    $stmt->execute([$token]);
    $user  = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$user) {
        http_response_code(401);
        echo json_encode(['error' => 'Invalid or expired session — please log in again']);
        exit;
    }
    return $user;
}

// ─── Ownership checks ────────────────────────────────────────────────────────
// Every portfolio and watchlist belongs to one user (portfolios.user_id /
// watchlists.user_id). Holdings, transactions and watchlist items hang off those,
// so each check resolves the owner and answers 404 — never 403 — for someone
// else's row, so ids don't reveal what exists.
function deny_not_found($what = 'Not found') {
    http_response_code(404);
    echo json_encode(['error' => $what]);
    exit;
}

function require_portfolio($pdo, $user, $pfId) {
    $pfId = (int)$pfId;
    if ($pfId <= 0) { http_response_code(400); echo json_encode(['error' => 'portfolio_id required']); exit; }
    $s = $pdo->prepare("SELECT 1 FROM portfolios WHERE id = ? AND user_id = ?");
    $s->execute([$pfId, $user['id']]);
    if (!$s->fetchColumn()) deny_not_found('Portfolio not found');
    return $pfId;
}

function require_watchlist($pdo, $user, $wlId) {
    $wlId = (int)$wlId;
    if ($wlId <= 0) { http_response_code(400); echo json_encode(['error' => 'watchlist_id required']); exit; }
    $s = $pdo->prepare("SELECT 1 FROM watchlists WHERE id = ? AND user_id = ?");
    $s->execute([$wlId, $user['id']]);
    if (!$s->fetchColumn()) deny_not_found('Watchlist not found');
    return $wlId;
}

// A row in $table (portfolio, transactions) whose portfolio_id must be the user's.
function require_portfolio_row($pdo, $user, $table, $id) {
    $s = $pdo->prepare("SELECT 1 FROM `$table` r JOIN portfolios p ON p.id = r.portfolio_id WHERE r.id = ? AND p.user_id = ?");
    $s->execute([(int)$id, $user['id']]);
    if (!$s->fetchColumn()) deny_not_found();
}

function require_watchlist_item($pdo, $user, $id) {
    $s = $pdo->prepare("SELECT 1 FROM watchlist_items i JOIN watchlists w ON w.id = i.watchlist_id WHERE i.id = ? AND w.user_id = ?");
    $s->execute([(int)$id, $user['id']]);
    if (!$s->fetchColumn()) deny_not_found();
}
