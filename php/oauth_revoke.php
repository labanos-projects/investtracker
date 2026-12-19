<?php
// Token revocation (RFC 7009), public: what an app calls when it is disconnected on its side (Gemini does this on unlink).
//   POST token=… [&token_type_hint=access_token|refresh_token] + client authentication as at oauth_token.php
//   → 200 {} always — also for unknown tokens, as RFC 7009 says
// Any access or refresh token of a connection ends the whole connection (the grant and every token issued under it),
// the same as Disconnect in the app. Only the client the token was issued to can revoke it.
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
mcp_migrate($pdo);
header('Cache-Control: no-store');

function rev_error($code, $error, $desc) {
    if ($code === 401) header('WWW-Authenticate: Basic realm="tracker"');
    http_response_code($code);
    echo json_encode(['error' => $error, 'error_description' => $desc]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') rev_error(405, 'invalid_request', 'POST only');
$p = $_POST ?: (json_decode(file_get_contents('php://input'), true) ?: []);
$client_id = $p['client_id'] ?? null; $secret = $p['client_secret'] ?? null;
if (preg_match('/^Basic\s+(\S+)$/i', get_auth_header(), $m)) {
    [$bid, $bsec] = array_pad(explode(':', (string)base64_decode($m[1]), 2), 2, '');
    $client_id = urldecode($bid); $secret = urldecode($bsec);
}
$client = oauth_client($pdo, $client_id, $why);
if (!$client || !oauth_client_authenticated($client, $secret)) rev_error(401, 'invalid_client', $why ?: 'Client authentication failed');
$token = (string)($p['token'] ?? '');
if ($token === '') rev_error(400, 'invalid_request', 'token required');

$hash = hash('sha256', $token);
$s = $pdo->prepare("SELECT g.id, g.user_id FROM tracker_oauth_grants g
                    LEFT JOIN tracker_api_tokens t ON t.grant_id = g.id AND t.token_hash = ?
                    WHERE g.client_id = ? AND g.revoked_at IS NULL AND (g.refresh_hash = ? OR t.id IS NOT NULL) LIMIT 1");
$s->execute([$hash, $client['client_id'], $hash]);
if ($g = $s->fetch()) {
    oauth_revoke_grant($pdo, (int)$g['id']);
    oauth_log($pdo, 'revoked_by_client', $client['client_id'], (int)$g['user_id'], "grant {$g['id']}");
}
out(new stdClass());
