<?php
// ─── Auth helper ─────────────────────────────────────────────────────────────
// Included by other PHP endpoints after $pdo is established and run_migrations() ran.
// Every endpoint except auth.php, account.php and meta.php calls require_auth($pdo) for
// every method, reads included (since 2026-12-19), then the ownership checks below.
//
// Login model (same as Cellar's, 2026-12-19): a login is a row in `users` plus an
// active `tracker_members` row. Sessions live in `tracker_sessions` (SHA-256 of a
// bearer token, SESSION_DAYS days, one per device), so logging in on the phone no
// longer logs the computer out. `users.api_token` is no longer used.

const TRACKER_ADMIN_EMAIL = 'labanos@gmail.com';   // access requests and admin mails
const SESSION_DAYS = 180;

// Apache on shared hosting (CGI/FastCGI) often strips HTTP_AUTHORIZATION.
function get_auth_header() {
    if (!empty($_SERVER['HTTP_AUTHORIZATION']))          return $_SERVER['HTTP_AUTHORIZATION'];
    if (!empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) return $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
    if (function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            if (strtolower($k) === 'authorization') return $v;
        }
    }
    return '';
}

function bearer_token() {
    return preg_match('/^Bearer\s+(\S+)$/', get_auth_header(), $m) ? $m[1] : null;
}

// ['id','name','email','is_admin'] for an app session token, or null. Only active
// members count: disabling a member ends their sessions at once.
function current_user($pdo) {
    $token = bearer_token();
    if (!$token) return null;
    $stmt = $pdo->prepare("
        SELECT u.id, u.name, u.email, m.is_admin
        FROM tracker_sessions s
        JOIN users u ON u.id = s.user_id
        JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active'
        WHERE s.token_hash = ? AND s.expires_at > NOW()");
    $stmt->execute([hash('sha256', $token)]);
    $u = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$u) return null;
    $u['id'] = (int)$u['id'];
    $u['is_admin'] = (bool)$u['is_admin'];
    return $u;
}

function require_auth($pdo) {
    $user = current_user($pdo);
    if (!$user) {
        http_response_code(401);
        echo json_encode(['error' => 'Authentication required — please log in']);
        exit;
    }
    return $user;
}

function create_session($pdo, $user_id) {
    $token = bin2hex(random_bytes(32));
    $pdo->prepare("INSERT INTO tracker_sessions (token_hash, user_id, expires_at)
                   VALUES (?, ?, DATE_ADD(NOW(), INTERVAL " . SESSION_DAYS . " DAY))")
        ->execute([hash('sha256', $token), $user_id]);
    $pdo->exec("DELETE FROM tracker_sessions WHERE expires_at < NOW()");
    return $token;
}

function client_ip() {
    return substr($_SERVER['REMOTE_ADDR'] ?? '', 0, 45);
}

// One-time links sent by mail (tracker_tokens; only a SHA-256 is stored).
function make_token($pdo, $purpose, $ref_id, $hours) {
    $token = bin2hex(random_bytes(24));
    $pdo->prepare("INSERT INTO tracker_tokens (token_hash, purpose, ref_id, expires_at)
                   VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL " . (int)$hours . " HOUR))")
        ->execute([hash('sha256', $token), $purpose, $ref_id]);
    return $token;
}

// The token row if it is valid (right purpose, unused, not expired), else null.
function find_token($pdo, $purpose, $token) {
    if (!is_string($token) || !preg_match('/^[a-f0-9]{48}$/', $token)) return null;
    $stmt = $pdo->prepare("SELECT * FROM tracker_tokens
                           WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()");
    $stmt->execute([hash('sha256', $token), $purpose]);
    return $stmt->fetch(PDO::FETCH_ASSOC) ?: null;
}

function use_token($pdo, $row) {
    $pdo->prepare("UPDATE tracker_tokens SET used_at = NOW() WHERE token_hash = ?")->execute([$row['token_hash']]);
}

// ─── Ownership checks ────────────────────────────────────────────────────────
// Every portfolio and watchlist belongs to one user (portfolios.user_id /
// watchlists.user_id). Holdings, transactions and watchlist items hang off those,
// so each check resolves the owner and answers 404 — never 403 — for someone
// else's row, so ids don't reveal what exists.
// Inside mcp.php ($GLOBALS['tracker_throw'], lib.php) these throw an ApiError instead of answering.
function deny_not_found($what = 'Not found') {
    if (!empty($GLOBALS['tracker_throw'])) throw new ApiError($what, 404);
    http_response_code(404);
    echo json_encode(['error' => $what]);
    exit;
}

function deny_bad_request($what) {
    if (!empty($GLOBALS['tracker_throw'])) throw new ApiError($what, 400);
    http_response_code(400);
    echo json_encode(['error' => $what]);
    exit;
}

function require_portfolio($pdo, $user, $pfId) {
    $pfId = (int)$pfId;
    if ($pfId <= 0) deny_bad_request('portfolio_id required');
    $s = $pdo->prepare("SELECT 1 FROM portfolios WHERE id = ? AND user_id = ?");
    $s->execute([$pfId, $user['id']]);
    if (!$s->fetchColumn()) deny_not_found('Portfolio not found');
    return $pfId;
}

function require_watchlist($pdo, $user, $wlId) {
    $wlId = (int)$wlId;
    if ($wlId <= 0) deny_bad_request('watchlist_id required');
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
