<?php
// Sign-up, approval and password reset — ported from Cellar's account.php (2026-12-19).
// Public: the one-time tokens in the mailed links are the authorisation. Every answer
// that could reveal whether an email has an account is the same "ok" whatever the case.
//
//   POST {action:'signup', name, email, password, note?, website?}  → {ok}  (website = honeypot)
//        mails a confirm link (24 h). Someone who already has access gets a reset link instead.
//   POST {action:'confirm', token}       → {ok, name}  email confirmed → admin gets an approve mail
//   GET  ?action=decision&t=TOKEN        → {name, email, note, created_at, status}  (admin page)
//   POST {action:'decide', token, decision:'approve'|'reject'} → {ok, status}
//   POST {action:'forgot', email}        → {ok}  reset link (1 h) if the email has access
//   GET  ?action=reset&t=TOKEN           → {ok, email}  is the reset link still good?
//   POST {action:'reset', token, password} → {id,name,email,is_admin,token}  new password, logged in
//        (all other sessions end).
// Links point to https://tracker.labanos.dk/#/<route>?t=TOKEN; the page acts only on a button tap.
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
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]
    );
} catch (PDOException $e) {
    http_response_code(500); echo json_encode(['error' => 'Database connection failed']); exit;
}
require_once __DIR__ . '/db_migrate.php';
run_migrations($pdo);
require_once __DIR__ . '/auth_check.php';
require_once __DIR__ . '/mail_lib.php';

function fail($code, $msg) { http_response_code($code); echo json_encode(['error' => $msg]); exit; }
function out($data, $code = 200) { http_response_code($code); echo json_encode($data); exit; }
function body() {
    static $b = null;
    if ($b === null) $b = json_decode(file_get_contents('php://input'), true) ?: [];
    return $b;
}
function method() {
    $m = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($m === 'POST' && isset($_GET['_method'])) {
        $o = strtoupper($_GET['_method']);
        if (in_array($o, ['PUT', 'DELETE'], true)) $m = $o;
    }
    return $m;
}

const MIN_PASSWORD = 8;
const CONFIRM_HOURS = 24;
const APPROVE_HOURS = 24 * 14;
const RESET_HOURS = 1;
// users.password_hash for accounts made by sign-up: not a valid hash, so the real password
// lives only in tracker_members.password_hash (same model as InvestTracker, ready for shared logins).
const NO_LOGIN_HASH = '!tracker-only';

$b = body();
$action = $_GET['action'] ?? ($b['action'] ?? '');
$gone = fn() => fail(410, 'This link has expired or has already been used.');

function need_mail() {
    if (!mail_ready()) fail(503, 'Sign-up isn’t open yet — mail is not set up on the server.');
}

function check_password($p) {
    if (!is_string($p) || mb_strlen($p) < MIN_PASSWORD) fail(400, 'Use at least ' . MIN_PASSWORD . ' characters for the password.');
    if (strlen($p) > 200) fail(400, 'That password is too long.');
}

function active_member_by_email($pdo, $email) {
    $s = $pdo->prepare("SELECT u.id, u.name, u.email FROM users u
                        JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active'
                        WHERE u.email = ?");
    $s->execute([$email]);
    return $s->fetch() ?: null;
}

function signup_by_token($pdo, $tok) {
    $s = $pdo->prepare("SELECT * FROM tracker_signups WHERE id = ?");
    $s->execute([$tok['ref_id']]);
    return $s->fetch() ?: null;
}

if (method() === 'GET' && $action === 'decision') {
    $tok = find_token($pdo, 'approve', $_GET['t'] ?? '');
    $su = $tok ? signup_by_token($pdo, $tok) : null;
    if (!$su) $gone();
    out(['name' => $su['name'], 'email' => $su['email'], 'note' => $su['note'],
         'created_at' => $su['created_at'], 'status' => $su['status']]);
}

if (method() === 'GET' && $action === 'reset') {
    $tok = find_token($pdo, 'reset', $_GET['t'] ?? '');
    if (!$tok) $gone();
    $s = $pdo->prepare("SELECT email FROM users WHERE id = ?");
    $s->execute([$tok['ref_id']]);
    out(['ok' => true, 'email' => $s->fetchColumn()]);
}

if (method() !== 'POST') fail(405, 'Method not allowed');

switch ($action) {

case 'signup':
    need_mail();
    if (!empty($b['website'])) out(['ok' => true]);           // honeypot: bots fill every field
    $name  = trim((string)($b['name'] ?? ''));
    $email = strtolower(trim((string)($b['email'] ?? '')));
    $note  = trim((string)($b['note'] ?? '')) ?: null;
    if ($name === '' || mb_strlen($name) > 100) fail(400, 'Please enter your name.');
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 200) fail(400, 'Please enter a valid email address.');
    check_password($b['password'] ?? '');
    if ($note && mb_strlen($note) > 500) $note = mb_substr($note, 0, 500);

    $q = $pdo->prepare("SELECT COUNT(*) FROM tracker_signups WHERE ip = ? AND created_at > NOW() - INTERVAL 1 HOUR");
    $q->execute([client_ip()]);
    if ((int)$q->fetchColumn() >= 5) fail(429, 'Too many requests from here — please try again in an hour.');
    $q = $pdo->prepare("SELECT COUNT(*) FROM tracker_signups WHERE email = ? AND created_at > NOW() - INTERVAL 1 DAY");
    $q->execute([$email]);
    if ((int)$q->fetchColumn() >= 3) out(['ok' => true]);    // quietly stop repeat mails

    if ($u = active_member_by_email($pdo, $email)) {
        $t = make_token($pdo, 'reset', (int)$u['id'], RESET_HOURS);
        try {
            send_mail($email, 'You already have access to InvestTracker',
                "Hi {$u['name']},\n\nSomeone (hopefully you) asked for access to InvestTracker with this email, "
                . "but you already have an account.\n\nLog in here: " . app_link('') . "\n\n"
                . "Forgot your password? Choose a new one here (the link works for an hour):\n"
                . app_link('reset', $t) . "\n\nIf this wasn't you, you can ignore this mail.\n");
        } catch (Throwable $e) { error_log('signup/existing mail: ' . $e->getMessage()); }
        out(['ok' => true]);
    }

    // Already confirmed and waiting for a decision: nothing more to send.
    $q = $pdo->prepare("SELECT id FROM tracker_signups WHERE email = ? AND status = 'pending'");
    $q->execute([$email]);
    if ($q->fetch()) out(['ok' => true]);

    $pdo->prepare("INSERT INTO tracker_signups (name, email, password_hash, note, ip) VALUES (?, ?, ?, ?, ?)")
        ->execute([$name, $email, password_hash($b['password'], PASSWORD_DEFAULT), $note, client_ip()]);
    $id = (int)$pdo->lastInsertId();
    $t = make_token($pdo, 'confirm', $id, CONFIRM_HOURS);
    try {
        send_mail($email, 'Confirm your email for InvestTracker',
            "Hi $name,\n\nThanks for asking to try InvestTracker. Please confirm your email address here:\n\n"
            . app_link('confirm', $t) . "\n\nThe link works for 24 hours. After that, Peter gets your request "
            . "and you'll get a mail as soon as you're let in.\n\nIf you didn't ask for this, just ignore this mail.\n");
    } catch (Throwable $e) {
        error_log('signup mail: ' . $e->getMessage());
        $pdo->prepare("DELETE FROM tracker_signups WHERE id = ?")->execute([$id]);
        fail(502, 'We couldn’t send the confirmation mail. Please try again later.');
    }
    out(['ok' => true]);

case 'confirm':
    $tok = find_token($pdo, 'confirm', $b['token'] ?? '');
    $su = $tok ? signup_by_token($pdo, $tok) : null;
    if (!$su || $su['status'] !== 'unconfirmed') $gone();
    use_token($pdo, $tok);
    $pdo->prepare("UPDATE tracker_signups SET status = 'pending', confirmed_at = NOW() WHERE id = ?")->execute([$su['id']]);
    // Older unconfirmed requests for the same email are now moot.
    $pdo->prepare("UPDATE tracker_tokens t JOIN tracker_signups s ON s.id = t.ref_id
                   SET t.used_at = NOW()
                   WHERE t.purpose = 'confirm' AND t.used_at IS NULL AND s.email = ? AND s.status = 'unconfirmed'")
        ->execute([$su['email']]);

    $t = make_token($pdo, 'approve', (int)$su['id'], APPROVE_HOURS);
    try {
        send_mail(TRACKER_ADMIN_EMAIL, "InvestTracker: {$su['name']} asks for access",
            "{$su['name']} <{$su['email']}> has confirmed their email and asks for access to InvestTracker.\n\n"
            . ($su['note'] ? "Their note: {$su['note']}\n\n" : "No note.\n\n")
            . "Approve or reject here (the link works for 14 days):\n" . app_link('approve', $t) . "\n\n"
            . "Reply to this mail to write to them directly.\n", $su['email']);
    } catch (Throwable $e) {
        error_log('admin mail: ' . $e->getMessage());   // still pending; visible in tracker_signups
    }
    out(['ok' => true, 'name' => $su['name']]);

case 'decide':
    $tok = find_token($pdo, 'approve', $b['token'] ?? '');
    $su = $tok ? signup_by_token($pdo, $tok) : null;
    if (!$su || $su['status'] !== 'pending') $gone();
    $decision = $b['decision'] ?? '';
    if (!in_array($decision, ['approve', 'reject'], true)) fail(400, 'decision must be approve or reject');

    if ($decision === 'reject') {
        use_token($pdo, $tok);
        $pdo->prepare("UPDATE tracker_signups SET status = 'rejected', decided_at = NOW() WHERE id = ?")->execute([$su['id']]);
        try {
            send_mail($su['email'], 'About your InvestTracker request',
                "Hi {$su['name']},\n\nThanks for your interest in InvestTracker. It's a small private test for now, "
                . "so I can't let you in this time.\n\nBest,\nPeter\n");
        } catch (Throwable $e) { error_log('reject mail: ' . $e->getMessage()); }
        out(['ok' => true, 'status' => 'rejected']);
    }

    $pdo->beginTransaction();
    try {
        $q = $pdo->prepare("SELECT id FROM users WHERE email = ? FOR UPDATE");
        $q->execute([$su['email']]);
        $uid = (int)$q->fetchColumn();
        if (!$uid) {
            $pdo->prepare("INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)")
                ->execute([$su['name'], $su['email'], NO_LOGIN_HASH]);
            $uid = (int)$pdo->lastInsertId();
        }
        $pdo->prepare("INSERT INTO tracker_members (user_id, status, password_hash) VALUES (?, 'active', ?)
                       ON DUPLICATE KEY UPDATE status = 'active', password_hash = VALUES(password_hash)")
            ->execute([$uid, $su['password_hash']]);
        $pdo->prepare("UPDATE tracker_signups SET status = 'approved', decided_at = NOW(), user_id = ? WHERE id = ?")
            ->execute([$uid, $su['id']]);
        use_token($pdo, $tok);
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        error_log('approve: ' . $e->getMessage());
        fail(500, 'Could not approve — please try again.');
    }
    try {
        send_mail($su['email'], 'You’re in — welcome to InvestTracker',
            "Hi {$su['name']},\n\nYou now have access to InvestTracker. Log in with this email and the password "
            . "you chose:\n\n" . app_link('') . "\n\n"
            . "Cheers,\nPeter\n");
    } catch (Throwable $e) { error_log('welcome mail: ' . $e->getMessage()); }
    out(['ok' => true, 'status' => 'approved']);

case 'forgot':
    need_mail();
    $email = strtolower(trim((string)($b['email'] ?? '')));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(400, 'Please enter a valid email address.');
    if ($u = active_member_by_email($pdo, $email)) {
        $q = $pdo->prepare("SELECT COUNT(*) FROM tracker_tokens WHERE purpose = 'reset' AND ref_id = ? AND created_at > NOW() - INTERVAL 1 HOUR");
        $q->execute([$u['id']]);
        if ((int)$q->fetchColumn() < 3) {
            $t = make_token($pdo, 'reset', (int)$u['id'], RESET_HOURS);
            try {
                send_mail($email, 'Reset your InvestTracker password',
                    "Hi {$u['name']},\n\nChoose a new password for InvestTracker here (the link works for an hour):\n\n"
                    . app_link('reset', $t) . "\n\nIf you didn't ask for this, ignore this mail — nothing changes.\n");
            } catch (Throwable $e) { error_log('reset mail: ' . $e->getMessage()); }
        }
    }
    out(['ok' => true]);

case 'reset':
    $tok = find_token($pdo, 'reset', $b['token'] ?? '');
    if (!$tok) $gone();
    check_password($b['password'] ?? '');
    $uid = (int)$tok['ref_id'];
    $q = $pdo->prepare("SELECT u.id, u.name, u.email FROM users u
                        JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active' WHERE u.id = ?");
    $q->execute([$uid]);
    $u = $q->fetch();
    if (!$u) $gone();
    use_token($pdo, $tok);
    $pdo->prepare("UPDATE tracker_members SET password_hash = ? WHERE user_id = ?")
        ->execute([password_hash($b['password'], PASSWORD_DEFAULT), $uid]);
    $pdo->prepare("DELETE FROM tracker_sessions WHERE user_id = ?")->execute([$uid]);
    $pdo->prepare("UPDATE tracker_tokens SET used_at = NOW() WHERE purpose = 'reset' AND ref_id = ? AND used_at IS NULL")->execute([$uid]);
    $adm = $pdo->prepare("SELECT is_admin FROM tracker_members WHERE user_id = ?");
    $adm->execute([$uid]);
    out(['id' => $uid, 'name' => $u['name'], 'email' => $u['email'], 'is_admin' => (bool)$adm->fetchColumn(),
         'token' => create_session($pdo, $uid)]);
}

fail(400, 'Unknown action');
