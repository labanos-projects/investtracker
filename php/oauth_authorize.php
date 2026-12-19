<?php
// OAuth sign-in and consent page (authorization code + PKCE S256), for MCP clients such as ChatGPT and Claude.
//   GET  oauth_authorize.php?response_type=code&client_id&redirect_uri&state&code_challenge&code_challenge_method=S256
//        [&scope][&resource]   → HTML page: who is asking, what it may do, log in, Allow / Cancel
//   POST the same fields + decision=allow|deny + email, password
//        → 302 to redirect_uri with code + state + iss, or error + state + iss
// A bad client_id or redirect_uri is shown on the page and never redirected (no open redirect). Everything else
// goes back to the client as an OAuth error, always with iss (RFC 9207).
// Only active members can allow access.
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
mcp_migrate($pdo);

$nonce = base64_encode(random_bytes(12));
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('X-Frame-Options: DENY');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-$nonce'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
header('Referrer-Policy: no-referrer');

$isPost = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';
$q = $isPost ? $_POST : $_GET;
$keys = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];
$req = [];
foreach ($keys as $k) if (isset($q[$k]) && is_string($q[$k]) && $q[$k] !== '') $req[$k] = mb_substr($q[$k], 0, 2000);

$e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

function page($title, $body, $nonce, $script = '') {
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
       . '<meta name="robots" content="noindex"><title>' . htmlspecialchars($title) . ' · InvestTracker</title><style>'
       . ':root{--garnet:#111827;--ink:#111827;--slate:#6B7280;--rule:#E5E7EB;--bg:#F9FAFB}'
       . '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}'
       . 'main{max-width:440px;margin:0 auto;padding:32px 20px 48px}h1{font:700 1.5rem/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0 0 6px}'
       . '.brand{font:600 .8rem system-ui;letter-spacing:.08em;text-transform:uppercase;color:var(--garnet);margin:0 0 18px}'
       . '.card{background:#fff;border:1px solid var(--rule);border-radius:14px;padding:18px;margin:16px 0}.card>p:first-child{margin-top:0}.card>p:last-child{margin-bottom:0}'
       . '.who{font-weight:600}.host{color:var(--slate);font-size:.88rem}ul{margin:8px 0 0;padding-left:20px}li{margin:3px 0}'
       . 'label{display:grid;gap:4px;margin-top:12px;font-size:.85rem;font-weight:600;color:var(--slate)}'
       . 'input{font:inherit;padding:11px 12px;border:1px solid var(--rule);border-radius:10px;background:#FBFAF8;width:100%}'
       . '.actions{display:flex;gap:10px;margin-top:18px}button{flex:1;font:600 1rem system-ui;min-height:48px;border-radius:12px;border:1px solid var(--rule);background:#fff;cursor:pointer}'
       . '.primary{background:var(--garnet);border-color:var(--garnet);color:#fff}.err{color:#8E2B1F;margin:10px 0 0}.hint{color:var(--slate);font-size:.85rem}'
       . '.link{background:none;border:0;color:var(--garnet);font:inherit;padding:0;min-height:0;text-decoration:underline;flex:none}'
       . '</style></head><body><main><p class="brand">InvestTracker</p>' . $body . '</main>'
       . ($script ? '<script nonce="' . $nonce . '">' . $script . '</script>' : '') . '</body></html>';
    exit;
}

function stop_page($msg, $nonce) {
    http_response_code(400);
    page('Can’t connect', '<h1>Can’t connect</h1><div class="card"><p>' . htmlspecialchars($msg) . '</p>'
        . '<p class="hint">Go back to the app you came from and try connecting again.</p></div>', $nonce);
}

// Back to the client with an OAuth answer. Always carries state (if sent) and iss.
function send_back($uri, $params, $req) {
    if (isset($req['state'])) $params['state'] = $req['state'];
    $params['iss'] = oauth_issuer();
    header('Location: ' . with_query($uri, $params), true, 302);
    exit;
}

// 1. The client and where to send the answer — checked before anything is sent anywhere.
$client = oauth_client($pdo, $req['client_id'] ?? '', $why);
if (!$client) { oauth_log($pdo, 'authorize_bad_client', $req['client_id'] ?? null, null, $why); stop_page("The app isn’t known to InvestTracker ($why).", $nonce); }
$redirect = $req['redirect_uri'] ?? (count($client['redirect_uris']) === 1 ? $client['redirect_uris'][0] : null);
if (!$redirect || !redirect_allowed($client, $redirect)) {
    oauth_log($pdo, 'authorize_bad_redirect', $client['client_id'], null, (string)($req['redirect_uri'] ?? '-'));
    stop_page('The app asked to send the answer to an address it hasn’t registered.', $nonce);
}

// 2. The rest of the request — errors go back to the client.
if (($req['response_type'] ?? '') !== 'code') send_back($redirect, ['error' => 'unsupported_response_type', 'error_description' => 'Only response_type=code'], $req);
if (empty($req['code_challenge']) || ($req['code_challenge_method'] ?? '') !== 'S256' || !preg_match('/^[A-Za-z0-9\-_]{43,128}$/', $req['code_challenge'])) {
    send_back($redirect, ['error' => 'invalid_request', 'error_description' => 'PKCE with code_challenge_method=S256 is required'], $req);
}
if (isset($req['resource']) && $req['resource'] !== mcp_resource()) {
    send_back($redirect, ['error' => 'invalid_target', 'error_description' => 'Unknown resource — use ' . mcp_resource()], $req);
}
// Whatever scopes were asked for, access is the one 'tracker' scope (read and change your portfolios).
$req['scope'] = OAUTH_SCOPE;

$appName = $client['client_name'] ?: 'An app';
$host = parse_url($redirect, PHP_URL_HOST) ?: '';
$error = '';
$who = null;

if ($isPost) {
    if (($q['decision'] ?? '') !== 'allow') {
        oauth_log($pdo, 'authorize_denied', $client['client_id']);
        send_back($redirect, ['error' => 'access_denied', 'error_description' => 'The user said no'], $req);
    }
    $who = oauth_login($pdo, $q['email'] ?? '', $q['password'] ?? '');
    if (!$who) {
        sleep(1); // slow down guessing
        oauth_log($pdo, 'authorize_login_failed', $client['client_id'], null, strtolower(trim((string)($q['email'] ?? ''))));
        $error = 'Wrong email or password.';
    } else {
        $code = bin2hex(random_bytes(32));
        $pdo->prepare("INSERT INTO tracker_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, NOW() + INTERVAL " . OAUTH_CODE_MINUTES . " MINUTE)")
            ->execute([hash('sha256', $code), $client['client_id'], $who['id'], $redirect, $req['code_challenge'], $req['scope'], mcp_resource()]);
        $pdo->exec("DELETE FROM tracker_oauth_codes WHERE expires_at < NOW() - INTERVAL 1 DAY");
        oauth_log($pdo, 'authorize_allowed', $client['client_id'], $who['id'], $host);
        send_back($redirect, ['code' => $code], $req);
    }
}

// 3. The page.
$hidden = '';
foreach ($req as $k => $v) $hidden .= '<input type="hidden" name="' . $e($k) . '" value="' . $e($v) . '">';
if (!isset($req['redirect_uri'])) $hidden .= '<input type="hidden" name="redirect_uri" value="' . $e($redirect) . '">';
$email = $e($q['email'] ?? '');

$body = '<h1>Connect ' . $e($appName) . '?</h1>'
    . '<div class="card"><p class="who">' . $e($appName) . '</p><p class="host">will send you back to ' . $e($host) . '</p>'
    . '<p style="margin:12px 0 0">It wants to use InvestTracker on your behalf. It will be able to:</p><ul>'
    . '<li>see your portfolios, holdings, transactions, notes and watchlists</li>'
    . '<li>add transactions, notes and watchlist entries</li></ul>'
    . '<p class="hint" style="margin-top:10px">You can disconnect it any time in InvestTracker: tap your name → AI assistants.</p></div>'
    . '<form method="post" action="oauth_authorize.php" autocomplete="on">' . $hidden
    . '<div id="login"><label>Email<input type="email" name="email" value="' . $email . '" autocomplete="username" inputmode="email"></label>'
    . '<label>Password<input type="password" name="password" autocomplete="current-password"></label></div>'
    . ($error ? '<p class="err" role="alert">' . $e($error) . '</p>' : '')
    . '<div class="actions"><button type="submit" name="decision" value="deny">Cancel</button>'
    . '<button type="submit" name="decision" value="allow" class="primary">Allow</button></div></form>';

page("Connect $appName", $body, $nonce);
