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

try {
    $pdo = new PDO(
        (DB_HOST !== '' && DB_HOST[0] === '/' ? 'mysql:unix_socket=' : 'mysql:host=') . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4',
        DB_USER, DB_PASS,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );
} catch (PDOException $e) {
    http_response_code(500); echo json_encode(['error' => 'Database connection failed']); exit;
}

require_once __DIR__ . '/db_migrate.php';
run_migrations($pdo);

// ─── Method override ─────────────────────────────────────────────────────────
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST' && isset($_GET['_method'])) {
    $override = strtoupper(trim($_GET['_method']));
    if (in_array($override, ['PUT', 'DELETE'])) $method = $override;
}
$id   = isset($_GET['id']) ? (int)$_GET['id'] : null;
$body = json_decode(file_get_contents('php://input'), true) ?: [];

// ─── Auth helper ─────────────────────────────────────────────────────────────
require_once __DIR__ . '/auth_check.php';
$user = require_auth($pdo);

switch ($method) {

    // GET /portfolios.php — the logged-in user's portfolios
    case 'GET':
        // A new member starts with one empty portfolio, so the app has something to switch to.
        $has = $pdo->prepare("SELECT COUNT(*) FROM portfolios WHERE user_id = ?");
        $has->execute([$user['id']]);
        if (!(int)$has->fetchColumn()) {
            $pdo->prepare("INSERT INTO portfolios (name, base_currency, user_id) VALUES ('My Portfolio', 'DKK', ?)")->execute([$user['id']]);
        }
        $stmt = $pdo->prepare("SELECT id, name, base_currency, user_id FROM portfolios WHERE user_id = ? ORDER BY created_at ASC");
        $stmt->execute([$user['id']]);
        echo json_encode($stmt->fetchAll(PDO::FETCH_ASSOC));
        break;

    // POST /portfolios.php — create {name, base_currency?}
    case 'POST':
        $name    = trim($body['name'] ?? '');
        $baseCcy = strtoupper(trim($body['base_currency'] ?? 'DKK'));
        if (!$name) { http_response_code(400); echo json_encode(['error' => 'name is required']); exit; }
        $stmt = $pdo->prepare("INSERT INTO portfolios (name, base_currency, user_id) VALUES (?, ?, ?)");
        $stmt->execute([$name, $baseCcy, $user['id']]);
        $newId = (int)$pdo->lastInsertId();
        http_response_code(201);
        echo json_encode(['id' => $newId, 'name' => $name, 'base_currency' => $baseCcy, 'user_id' => $user['id']]);
        break;

    // PUT /portfolios.php?id=X — update {name?, base_currency?}
    case 'PUT':
        require_portfolio($pdo, $user, $id);
        $updates = [];
        $params  = [];
        if (isset($body['name']) && trim($body['name']) !== '') {
            $updates[] = 'name = ?';
            $params[]  = trim($body['name']);
        }
        if (isset($body['base_currency'])) {
            $updates[] = 'base_currency = ?';
            $params[]  = strtoupper(trim($body['base_currency']));
        }
        if (empty($updates)) { http_response_code(400); echo json_encode(['error' => 'nothing to update']); exit; }
        $params[] = $id;
        $pdo->prepare("UPDATE portfolios SET " . implode(', ', $updates) . " WHERE id = ?")->execute($params);
        echo json_encode(['ok' => true]);
        break;

    // DELETE /portfolios.php?id=X — delete (only if no holdings)
    case 'DELETE':
        require_portfolio($pdo, $user, $id);
        $holdings = (int)$pdo->query("SELECT COUNT(*) FROM portfolio WHERE portfolio_id = $id")->fetchColumn();
        if ($holdings > 0) {
            http_response_code(409);
            echo json_encode(['error' => "Cannot delete — portfolio still has $holdings holding(s). Remove all holdings first."]);
            exit;
        }
        $pdo->prepare("DELETE FROM portfolios WHERE id = ?")->execute([$id]);
        echo json_encode(['ok' => true]);
        break;

    default:
        http_response_code(405); echo json_encode(['error' => 'Method not allowed']);
}
