<?php
// OAuth token endpoint (public; the code / refresh token and PKCE verifier are the proof).
//   POST grant_type=authorization_code  code, redirect_uri, code_verifier, client_id [, client_secret] [, resource]
//   POST grant_type=refresh_token       refresh_token, client_id [, client_secret] [, resource]
//   → {access_token, token_type: Bearer, expires_in, refresh_token, scope}
// Form-encoded (application/x-www-form-urlencoded) as RFC 6749 says; a JSON body is accepted too.
// Codes are single use and live 10 minutes. Refresh tokens rotate on every use for public clients; confidential clients
// (with a secret) keep theirs (see oauth_issue()).
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
mcp_migrate($pdo);
header('Cache-Control: no-store');
header('Pragma: no-cache');

function tok_error($code, $error, $desc, $pdo = null, $client = null) {
    if ($pdo) oauth_log($pdo, "token_error", $client, null, "$error: $desc");
    if ($code === 401) header('WWW-Authenticate: Basic realm="tracker"');
    http_response_code($code);
    echo json_encode(['error' => $error, 'error_description' => $desc]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') tok_error(405, 'invalid_request', 'POST only');
$p = $_POST ?: (json_decode(file_get_contents('php://input'), true) ?: []);

// Client credentials: HTTP Basic (client_secret_basic) or the body.
$client_id = $p['client_id'] ?? null; $secret = $p['client_secret'] ?? null;
if (preg_match('/^Basic\s+(\S+)$/i', get_auth_header(), $m)) {
    [$bid, $bsec] = array_pad(explode(':', (string)base64_decode($m[1]), 2), 2, '');
    $client_id = urldecode($bid); $secret = urldecode($bsec);
}
$client = oauth_client($pdo, $client_id, $why);
if (!$client) tok_error(401, 'invalid_client', $why, $pdo, $client_id);
if (!oauth_client_authenticated($client, $secret)) tok_error(401, 'invalid_client', 'Client authentication failed', $pdo, $client_id);
if (isset($p['resource']) && $p['resource'] !== mcp_resource()) tok_error(400, 'invalid_target', 'Unknown resource — use ' . mcp_resource(), $pdo, $client_id);

$type = $p['grant_type'] ?? '';
if ($type === 'authorization_code') {
    $s = $pdo->prepare("SELECT * FROM tracker_oauth_codes WHERE code_hash = ?");
    $s->execute([hash('sha256', (string)($p['code'] ?? ''))]);
    $c = $s->fetch();
    if (!$c || $c['used_at'] !== null || strtotime($c['expires_at']) < time() || $c['client_id'] !== $client['client_id']) {
        tok_error(400, 'invalid_grant', 'The code is unknown, used, expired or for another client', $pdo, $client_id);
    }
    if (($p['redirect_uri'] ?? '') !== $c['redirect_uri']) tok_error(400, 'invalid_grant', 'redirect_uri does not match the authorization request', $pdo, $client_id);
    if (!pkce_ok($p['code_verifier'] ?? null, $c['code_challenge'])) tok_error(400, 'invalid_grant', 'PKCE verification failed', $pdo, $client_id);
    $u = $pdo->prepare("UPDATE tracker_oauth_codes SET used_at = NOW() WHERE code_hash = ? AND used_at IS NULL");
    $u->execute([$c['code_hash']]);
    if (!$u->rowCount()) tok_error(400, 'invalid_grant', 'The code was already used', $pdo, $client_id);

    $pdo->beginTransaction();
    // Connecting the same app again replaces the earlier connection: same client, or (dynamic registration makes a new
    // client for every connection) the same app name sending you back to the same address.
    $old = $pdo->prepare("SELECT id FROM tracker_oauth_grants WHERE user_id = ? AND revoked_at IS NULL
                          AND (client_id = ? OR (client_name <=> ? AND redirect_uri = ?))");
    $old->execute([$c['user_id'], $client['client_id'], $client['client_name'], $c['redirect_uri']]);
    foreach ($old->fetchAll(PDO::FETCH_COLUMN) as $gid) oauth_revoke_grant($pdo, (int)$gid);
    $pdo->prepare("INSERT INTO tracker_oauth_grants (user_id, client_id, client_name, redirect_uri, scope, resource) VALUES (?, ?, ?, ?, ?, ?)")
        ->execute([$c['user_id'], $client['client_id'], $client['client_name'], $c['redirect_uri'], $c['scope'], $c['resource']]);
    $gid = (int)$pdo->lastInsertId();
    $tokens = oauth_issue($pdo, $gid);
    $pdo->commit();
    oauth_log($pdo, 'token_issued', $client['client_id'], (int)$c['user_id'], "grant $gid");
    out($tokens);
}

if ($type === 'refresh_token') {
    $s = $pdo->prepare("SELECT g.* FROM tracker_oauth_grants g
                        JOIN tracker_members m ON m.user_id = g.user_id AND m.status = 'active'
                        WHERE g.refresh_hash = ? AND g.revoked_at IS NULL AND g.refresh_expires_at > NOW()");
    $s->execute([hash('sha256', (string)($p['refresh_token'] ?? ''))]);
    $g = $s->fetch();
    if (!$g || $g['client_id'] !== $client['client_id']) tok_error(400, 'invalid_grant', 'The refresh token is unknown, expired or revoked', $pdo, $client_id);
    $pdo->beginTransaction();
    $tokens = oauth_issue($pdo, (int)$g['id'], $client['auth_method'] === 'none' ? null : $p['refresh_token']);
    $pdo->commit();
    oauth_log($pdo, 'token_refreshed', $client['client_id'], (int)$g['user_id'], "grant {$g['id']}");
    out($tokens);
}

tok_error(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token', $pdo, $client_id);
