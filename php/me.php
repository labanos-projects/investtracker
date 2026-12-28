<?php
// The logged-in member's own account.
//   POST {action:'password', current, password}  → {ok}  new password; other devices are logged out
//   POST {action:'delete', password}             → {ok}  deletes the member and everything they own:
//        portfolios (holdings, transactions, snapshots), watchlists (items), notes, sessions,
//        sign-ups, mailed links. Shared research (valuation models, screener results, quotes) stays.
//        The last active admin can't delete themselves (409).
//        New user-owned tables must be added to the list below.
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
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
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]
    );
} catch (PDOException $e) {
    http_response_code(500); echo json_encode(['error' => 'Database connection failed']); exit;
}
require_once __DIR__ . '/db_migrate.php';
run_migrations($pdo);
require_once __DIR__ . '/auth_check.php';
$user = require_auth($pdo);
$uid  = (int)$user['id'];

function me_out($data, $code = 200) { http_response_code($code); echo json_encode($data); exit; }
if ($_SERVER['REQUEST_METHOD'] !== 'POST') me_out(['error' => 'Method not allowed'], 405);
$b = json_decode(file_get_contents('php://input'), true) ?: [];

// The member's current password hash (tracker_members first, else users).
$q = $pdo->prepare("SELECT COALESCE(m.password_hash, u.password_hash) FROM users u JOIN tracker_members m ON m.user_id = u.id WHERE u.id = ?");
$q->execute([$uid]);
$hash = (string)$q->fetchColumn();

switch ($b['action'] ?? '') {

case 'password':
    if (!password_verify((string)($b['current'] ?? ''), $hash)) { sleep(1); me_out(['error' => 'Your current password is not right.'], 403); }
    $new = $b['password'] ?? '';
    if (!is_string($new) || mb_strlen($new) < 8 || strlen($new) > 200) me_out(['error' => 'Use at least 8 characters for the password.'], 400);
    $pdo->prepare("UPDATE tracker_members SET password_hash = ? WHERE user_id = ?")->execute([password_hash($new, PASSWORD_DEFAULT), $uid]);
    $pdo->prepare("DELETE FROM tracker_sessions WHERE user_id = ? AND token_hash <> ?")->execute([$uid, hash('sha256', bearer_token())]);
    me_out(['ok' => true]);

case 'delete':
    if (!password_verify((string)($b['password'] ?? ''), $hash)) { sleep(1); me_out(['error' => 'Your password is not right.'], 403); }
    if ($user['is_admin']) {
        $n = (int)$pdo->query("SELECT COUNT(*) FROM tracker_members WHERE is_admin = 1 AND status = 'active'")->fetchColumn();
        if ($n <= 1) me_out(['error' => 'You are the only admin — make someone else admin first.'], 409);
    }
    $pdo->beginTransaction();
    try {
        $pf = "SELECT id FROM portfolios WHERE user_id = $uid";
        $wl = "SELECT id FROM watchlists WHERE user_id = $uid";
        $pdo->exec("DELETE FROM transactions WHERE portfolio_id IN ($pf)");
        $pdo->exec("DELETE FROM portfolio WHERE portfolio_id IN ($pf)");
        $pdo->exec("DELETE FROM portfolio_snapshots WHERE portfolio_id IN ($pf)");
        $pdo->exec("DELETE FROM investment_notes WHERE user_id = $uid");
        $pdo->exec("DELETE FROM value_views WHERE user_id = $uid");
        $pdo->exec("DELETE FROM value_answers WHERE user_id = $uid");
        $pdo->exec("DELETE FROM portfolios WHERE user_id = $uid");
        $pdo->exec("DELETE FROM watchlist_items WHERE watchlist_id IN ($wl)");
        $pdo->exec("DELETE FROM watchlists WHERE user_id = $uid");
        $pdo->exec("DELETE FROM tracker_sessions WHERE user_id = $uid");
        $pdo->exec("DELETE FROM tracker_tokens WHERE purpose = 'reset' AND ref_id = $uid");
        $pdo->prepare("DELETE t FROM tracker_tokens t JOIN tracker_signups s ON s.id = t.ref_id
                       WHERE t.purpose IN ('confirm','approve') AND s.email = ?")->execute([$user['email']]);
        $pdo->prepare("DELETE FROM tracker_signups WHERE email = ? OR user_id = ?")->execute([$user['email'], $uid]);
        foreach (['tracker_api_tokens', 'tracker_oauth_grants', 'tracker_oauth_codes'] as $t) {
            try { $pdo->exec("DELETE FROM $t WHERE user_id = $uid"); } catch (Throwable $e) { /* table not there yet */ }
        }
        $pdo->exec("DELETE FROM tracker_members WHERE user_id = $uid");
        // The users row goes too; it holds only name, email and the password hash.
        $pdo->exec("DELETE FROM users WHERE id = $uid");
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        error_log('delete account: ' . $e->getMessage());
        me_out(['error' => 'Could not delete the account — please try again.'], 500);
    }
    me_out(['ok' => true]);
}
me_out(['error' => 'Unknown action'], 400);
