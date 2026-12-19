<?php
// Shared bootstrap for the newer endpoints (accounts, MCP, OAuth): headers, DB, migrations, auth
// helpers and small JSON helpers. Same shape as Cellar's lib.php so the two can later move into the
// shared labanos-platform library. Not served directly (.htaccess).
//   require_once __DIR__ . '/lib.php';
//   $user = require_auth($pdo);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, Mcp-Protocol-Version, Mcp-Session-Id');
header('Access-Control-Expose-Headers: Mcp-Session-Id, WWW-Authenticate');
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') { http_response_code(204); exit; }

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

// Inside mcp.php the helpers must not end the request: there fail() throws an ApiError
// ($GLOBALS['tracker_throw'] = true) and the tool call reports it as a tool error.
class ApiError extends Exception {}

function fail($code, $msg) {
    if (!empty($GLOBALS['tracker_throw'])) throw new ApiError($msg, $code);
    http_response_code($code);
    echo json_encode(['error' => $msg]);
    exit;
}

function out($data, $code = 200) {
    http_response_code($code);
    echo json_encode($data);
    exit;
}

function body() {
    static $b = null;
    if ($b === null) $b = json_decode(file_get_contents('php://input'), true) ?: [];
    return $b;
}

// Real method, honouring POST ?_method=PUT|DELETE.
function method() {
    $m = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($m === 'POST' && isset($_GET['_method'])) {
        $o = strtoupper($_GET['_method']);
        if (in_array($o, ['PUT', 'DELETE'], true)) $m = $o;
    }
    return $m;
}
