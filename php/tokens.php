<?php
// Access tokens for AI assistants. They open mcp.php only — never the app's own endpoints.
//   GET    tokens.php                → {mcp_url, tokens:[{id, name, token_hint, created_at, last_used_at}]}
//   POST   tokens.php {name}         → {id, name, token}   (the token is shown this once; only its SHA-256 is kept)
//   DELETE tokens.php?id=N           → {ok}                (revoked at once; the row stays, marked revoked)
//   DELETE tokens.php?app=N          → {ok}                disconnect an app connected by OAuth sign-in (its grant + tokens)
// GET also lists apps = [{id, name, host, created_at, last_used_at}] connected by OAuth (oauth_lib.php).
// Needs an app session (a token can't make more tokens).
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
$user = require_auth($pdo);
mcp_migrate($pdo);
$uid = $user['id'];

switch (method()) {
    case 'GET':
        out(['mcp_url' => mcp_resource(), 'tokens' => mcp_tokens($pdo, $uid), 'apps' => oauth_grants($pdo, $uid)]);

    case 'POST':
        $name = trim(preg_replace('/\s+/u', ' ', (string)(body()['name'] ?? '')));
        if ($name === '') $name = 'AI assistant';
        if (mb_strlen($name) > 80) fail(400, 'Keep the name under 80 characters');
        $t = mcp_create_token($pdo, $uid, $name);
        out(['id' => $t['id'], 'name' => $name, 'token' => $t['token'], 'mcp_url' => mcp_resource()], 201);

    case 'DELETE':
        if (isset($_GET['app'])) {
            if (!oauth_revoke_grant($pdo, (int)$_GET['app'], $uid)) fail(404, 'app not found');
            oauth_log($pdo, 'disconnected', null, $uid, 'grant ' . (int)$_GET['app']);
            out(['ok' => true]);
        }
        $s = $pdo->prepare("UPDATE tracker_api_tokens SET revoked_at = NOW() WHERE id = ? AND user_id = ? AND revoked_at IS NULL");
        $s->execute([(int)($_GET['id'] ?? 0), $uid]);
        if (!$s->rowCount()) fail(404, 'token not found');
        out(['ok' => true]);
}
fail(405, 'Method not allowed');
