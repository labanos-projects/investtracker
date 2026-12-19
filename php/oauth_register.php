<?php
// Dynamic client registration (RFC 7591), public — what an MCP client does before sending someone to sign in.
//   POST oauth_register.php {redirect_uris:[…], client_name?, token_endpoint_auth_method?, grant_types?, response_types?}
//   → 201 {client_id, client_secret? (confidential clients only), redirect_uris, …}
// Registering gives no access by itself: a person still has to sign in and allow it on oauth_authorize.php.
// redirect_uris: https, or http on a loopback address (command-line clients). ≤ 20 registrations per hour per IP.
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
mcp_migrate($pdo);

function reg_error($code, $error, $desc) {
    http_response_code($code);
    echo json_encode(['error' => $error, 'error_description' => $desc]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') reg_error(405, 'invalid_request', 'POST a JSON client metadata document');
$d = json_decode(file_get_contents('php://input'), true);
if (!is_array($d)) reg_error(400, 'invalid_client_metadata', 'Body must be a JSON object');

$n = $pdo->prepare("SELECT COUNT(*) FROM tracker_oauth_clients WHERE created_ip = ? AND created_at > NOW() - INTERVAL 1 HOUR");
$n->execute([client_ip()]);
if ((int)$n->fetchColumn() >= 20) reg_error(429, 'invalid_request', 'Too many registrations — try again later');

$uris = $d['redirect_uris'] ?? null;
if (!is_array($uris) || !$uris || count($uris) > 10) reg_error(400, 'invalid_redirect_uri', 'redirect_uris must list 1–10 URIs');
foreach ($uris as $u) {
    if (!valid_redirect_uri($u)) reg_error(400, 'invalid_redirect_uri', 'Redirect URIs must be https (or http on localhost / 127.0.0.1), without a fragment');
}
$method = $d['token_endpoint_auth_method'] ?? 'client_secret_basic'; // RFC 7591 default
if (!in_array($method, ['none', 'client_secret_post', 'client_secret_basic'], true)) {
    reg_error(400, 'invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic');
}
$grants = array_values(array_intersect((array)($d['grant_types'] ?? ['authorization_code', 'refresh_token']), ['authorization_code', 'refresh_token']));
if (!in_array('authorization_code', $grants, true)) $grants[] = 'authorization_code';
$name = mb_substr(trim((string)($d['client_name'] ?? '')), 0, 200) ?: null;

$client_id = 'dcr_' . bin2hex(random_bytes(16));
$secret = $method === 'none' ? null : 'trackercs_' . bin2hex(random_bytes(24));
$pdo->prepare("INSERT INTO tracker_oauth_clients (client_id, kind, client_name, redirect_uris, auth_method, secret_hash, created_ip)
               VALUES (?, 'dcr', ?, ?, ?, ?, ?)")
    ->execute([$client_id, $name, json_encode(array_values($uris)), $method, $secret ? hash('sha256', $secret) : null, client_ip()]);
oauth_log($pdo, 'register', $client_id, null, ($name ?? '-') . ' · ' . $method . ' · ' . implode(' ', $uris));

out(array_filter([
    'client_id' => $client_id,
    'client_secret' => $secret,
    'client_id_issued_at' => time(),
    'client_secret_expires_at' => $secret ? 0 : null,
    'client_name' => $name,
    'redirect_uris' => array_values($uris),
    'token_endpoint_auth_method' => $method,
    'grant_types' => $grants,
    'response_types' => ['code'],
    'scope' => OAUTH_SCOPE,
], fn($v) => $v !== null), 201);
