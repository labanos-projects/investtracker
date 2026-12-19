<?php
// ─── CORS ────────────────────────────────────────────────────────────────────
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');
header('Content-Type: application/json; charset=utf-8');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

// ─── Database config ─────────────────────────────────────────────────────────
define('DB_HOST', '%%DB_HOST%%');
define('DB_NAME', '%%DB_NAME%%');
define('DB_USER', '%%DB_USER%%');
define('DB_PASS', '%%DB_PASS%%');

// ─── Connect ─────────────────────────────────────────────────────────────────
try {
    $pdo = new PDO(
        (DB_HOST !== '' && DB_HOST[0] === '/' ? 'mysql:unix_socket=' : 'mysql:host=') . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4',
        DB_USER, DB_PASS,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );
} catch (PDOException $e) {
    http_response_code(500); echo json_encode(['error' => 'Database connection failed']); exit;
}

// ─── Create table if needed ───────────────────────────────────────────────────
$pdo->exec("
    CREATE TABLE IF NOT EXISTS users (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        name          VARCHAR(100)  NOT NULL,
        email         VARCHAR(200)  NOT NULL UNIQUE,
        password_hash VARCHAR(255)  NOT NULL,
        api_token     VARCHAR(64)   DEFAULT NULL,
        created_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_email (email),
        INDEX idx_token (api_token)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
");

require_once __DIR__ . '/db_migrate.php';
run_migrations($pdo);
require_once __DIR__ . '/auth_check.php';

// ─── Method override ─────────────────────────────────────────────────────────
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST' && isset($_GET['_method'])) {
    $override = strtoupper(trim($_GET['_method']));
    if ($override === 'DELETE') $method = 'DELETE';
}
$body = json_decode(file_get_contents('php://input'), true) ?: [];

function auth_out($data, $code = 200) { http_response_code($code); echo json_encode($data); exit; }

// Sessions per device in tracker_sessions (see auth_check.php); only active
// tracker_members log in. Their password is tracker_members.password_hash when set
// (accounts made by sign-up, or after a reset), else users.password_hash.
switch ($method) {

    // ── GET /auth.php                → {id,name,email,is_admin} for the bearer token, or 401
    // ── GET /auth.php?setup_check=1  → {setupNeeded: true/false}
    case 'GET':
        if (isset($_GET['setup_check'])) {
            $count = (int)$pdo->query("SELECT COUNT(*) FROM users")->fetchColumn();
            auth_out(['setupNeeded' => $count === 0]);
        }
        auth_out(require_auth($pdo));

    // ── POST /auth.php             → login {email, password} → {id,name,email,is_admin,token}
    //                                  403 {error, reason:'unconfirmed'|'pending'} for a request that isn't through yet
    // ── POST /auth.php?setup=1     → create the first user (admin) {name,email,password} — only if no users exist
    case 'POST':
        if (isset($_GET['setup'])) {
            $count = (int)$pdo->query("SELECT COUNT(*) FROM users")->fetchColumn();
            if ($count > 0) auth_out(['error' => 'Setup already completed'], 403);
            $name  = trim($body['name']     ?? '');
            $email = strtolower(trim($body['email'] ?? ''));
            $pass  = $body['password'] ?? '';
            if (!$name || !$email || strlen($pass) < 8) {
                auth_out(['error' => 'name, email and a password of at least 8 characters are required'], 400);
            }
            $pdo->prepare("INSERT INTO users (name, email, password_hash) VALUES (?,?,?)")
                ->execute([$name, $email, password_hash($pass, PASSWORD_DEFAULT)]);
            $id = (int)$pdo->lastInsertId();
            $pdo->prepare("INSERT INTO tracker_members (user_id, status, is_admin) VALUES (?, 'active', 1)")->execute([$id]);
            auth_out(['id' => $id, 'name' => $name, 'email' => $email, 'is_admin' => true, 'token' => create_session($pdo, $id)], 201);
        }
        $email = strtolower(trim($body['email'] ?? ''));
        $pass  = $body['password'] ?? '';
        if (!$email || !$pass) auth_out(['error' => 'email and password required'], 400);
        $stmt = $pdo->prepare("SELECT u.id, u.name, u.email, m.is_admin, COALESCE(m.password_hash, u.password_hash) AS hash
                               FROM users u JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active'
                               WHERE u.email = ?");
        $stmt->execute([$email]);
        $u = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$u || !password_verify($pass, $u['hash'])) {
            // Right password for a request that isn't through yet → say so, not "wrong password".
            $q = $pdo->prepare("SELECT status, password_hash FROM tracker_signups
                                WHERE email = ? AND status IN ('unconfirmed','pending') ORDER BY id DESC");
            $q->execute([$email]);
            foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $su) {
                if (!password_verify($pass, $su['password_hash'])) continue;
                auth_out(['error' => $su['status'] === 'pending'
                        ? 'Your request is waiting for approval — you’ll get a mail when you’re in.'
                        : 'Please confirm your email first — check your inbox for the link.',
                     'reason' => $su['status']], 403);
            }
            sleep(1); // slow down guessing
            auth_out(['error' => 'Invalid email or password'], 401);
        }
        $id = (int)$u['id'];
        auth_out(['id' => $id, 'name' => $u['name'], 'email' => $u['email'],
                  'is_admin' => (bool)$u['is_admin'], 'token' => create_session($pdo, $id)]);

    // ── DELETE /auth.php  (via POST?_method=DELETE) → log out this device
    case 'DELETE':
        if ($t = bearer_token()) {
            $pdo->prepare("DELETE FROM tracker_sessions WHERE token_hash = ?")->execute([hash('sha256', $t)]);
        }
        auth_out(['success' => true]);

    default:
        auth_out(['error' => 'Method not allowed'], 405);
}
