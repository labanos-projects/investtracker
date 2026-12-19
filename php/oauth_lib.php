<?php
// OAuth 2.1 for the MCP server, so ChatGPT, the Claude apps and other MCP clients can sign in
// with an InvestTracker account instead of a pasted token. Not served directly (.htaccess).
//
//   Discovery    oauth_meta.php?doc=resource  protected-resource metadata (RFC 9728), linked from mcp.php's 401
//                oauth_meta.php?doc=as        authorization-server metadata (RFC 8414); also served at
//                                             /.well-known/oauth-authorization-server (php/.htaccess)
//   Clients      oauth_register.php           dynamic client registration (RFC 7591)
//                or a Client ID Metadata Document: client_id is an https URL we fetch (ChatGPT's choice)
//   Sign-in      oauth_authorize.php          login + consent page → code (PKCE S256 only), iss in every answer (RFC 9207)
//   Tokens       oauth_token.php              authorization_code / refresh_token (rotating for public clients)
//   Revoke       oauth_revoke.php             RFC 7009 — what an app calls when you disconnect it on its side
//
// A consent is a grant (tracker_oauth_grants). Its access tokens are rows in tracker_api_tokens (grant_id + expires_at),
// so mcp.php checks them exactly like hand-made tokens. Disconnecting an app in the app (your name → AI assistants)
// revokes the grant and everything issued under it.

const OAUTH_SCOPE = 'tracker';
const OAUTH_CODE_MINUTES = 10;
const OAUTH_ACCESS_HOURS = 24;
const OAUTH_REFRESH_DAYS = 180;   // sliding: every refresh starts a new period

// The public address of this app (overridable for local tests). issuer and resource must match exactly what
// clients see: ChatGPT compares iss by plain string.
// The API's own address, which is the OAuth issuer and the MCP resource. Staging and prod are separate Cloud Run
// services, and Cloud Run routes by Host, so the Host the request came in on is the service's own URL. Any other
// Host (a proxy, a test) falls back to prod; TRACKER_TEST_ALLOW_LOCAL lets a local test server name itself.
function tracker_base() {
    $host = strtolower($_SERVER['HTTP_HOST'] ?? '');
    if (preg_match('/^investtracker-(staging|prod)-[a-z0-9.-]+\.run\.app$/', $host)) return "https://$host";
    if (getenv('TRACKER_TEST_ALLOW_LOCAL') && preg_match('/^(127\.0\.0\.1|localhost)(:\d+)?$/', $host)) return "http://$host";
    return 'https://investtracker-prod-nqmkadep6q-ew.a.run.app';
}
function oauth_issuer() { return tracker_base(); }
function mcp_resource() { return tracker_base() . '/mcp.php'; }
function oauth_resource_metadata_url() { return tracker_base() . '/.well-known/oauth-protected-resource/mcp.php'; }

function oauth_migrate($pdo) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_oauth_clients (
        client_id      VARCHAR(255) PRIMARY KEY,
        kind           ENUM('dcr','cimd') NOT NULL,
        client_name    VARCHAR(200) NULL,
        redirect_uris  TEXT NOT NULL COMMENT 'JSON array',
        auth_method    VARCHAR(30) NOT NULL DEFAULT 'none',
        secret_hash    CHAR(64) NULL,
        created_ip     VARCHAR(45) NULL,
        created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        fetched_at     DATETIME NULL COMMENT 'CIMD: when the metadata document was last read',
        KEY idx_oauth_client_ip (created_ip, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_oauth_grants (
        id                  INT AUTO_INCREMENT PRIMARY KEY,
        user_id             INT NOT NULL,
        client_id           VARCHAR(255) NOT NULL,
        client_name         VARCHAR(200) NULL,
        redirect_uri        VARCHAR(500) NOT NULL,
        scope               VARCHAR(200) NOT NULL,
        resource            VARCHAR(300) NOT NULL,
        refresh_hash        CHAR(64) NULL,
        refresh_expires_at  DATETIME NULL,
        created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_used_at        DATETIME NULL,
        revoked_at          DATETIME NULL,
        UNIQUE KEY uniq_oauth_refresh (refresh_hash),
        KEY idx_oauth_grant_user (user_id),
        CONSTRAINT fk_oauth_grant_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_oauth_codes (
        code_hash       CHAR(64) PRIMARY KEY,
        client_id       VARCHAR(255) NOT NULL,
        user_id         INT NOT NULL,
        redirect_uri    VARCHAR(500) NOT NULL,
        code_challenge  VARCHAR(128) NOT NULL,
        scope           VARCHAR(200) NOT NULL,
        resource        VARCHAR(300) NOT NULL,
        expires_at      DATETIME NOT NULL,
        used_at         DATETIME NULL,
        CONSTRAINT fk_oauth_code_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // What happened, for debugging a client we can't see (ChatGPT, Claude). No tokens, no passwords. Kept 30 days.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_oauth_log (
        id         INT AUTO_INCREMENT PRIMARY KEY,
        at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        event      VARCHAR(40) NOT NULL,
        client_id  VARCHAR(255) NULL,
        user_id    INT NULL,
        detail     VARCHAR(500) NULL,
        ip         VARCHAR(45) NULL,
        KEY idx_oauth_log_at (at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
}

function oauth_log($pdo, $event, $client_id = null, $user_id = null, $detail = null) {
    try {
        $pdo->prepare("INSERT INTO tracker_oauth_log (event, client_id, user_id, detail, ip) VALUES (?, ?, ?, ?, ?)")
            ->execute([$event, $client_id ? mb_substr($client_id, 0, 255) : null, $user_id, $detail ? mb_substr($detail, 0, 500) : null, client_ip()]);
        if (random_int(1, 50) === 1) $pdo->exec("DELETE FROM tracker_oauth_log WHERE at < NOW() - INTERVAL 30 DAY");
    } catch (Throwable $e) { error_log('oauth_log: ' . $e->getMessage()); }
}

function oauth_metadata() {
    $b = tracker_base();
    return [
        'issuer' => oauth_issuer(),
        'authorization_endpoint' => "$b/oauth_authorize.php",
        'token_endpoint' => "$b/oauth_token.php",
        'registration_endpoint' => "$b/oauth_register.php",
        'revocation_endpoint' => "$b/oauth_revoke.php",
        'revocation_endpoint_auth_methods_supported' => ['none', 'client_secret_post', 'client_secret_basic'],
        'response_types_supported' => ['code'],
        'response_modes_supported' => ['query'],
        'grant_types_supported' => ['authorization_code', 'refresh_token'],
        'code_challenge_methods_supported' => ['S256'],
        'token_endpoint_auth_methods_supported' => ['none', 'client_secret_post', 'client_secret_basic'],
        'scopes_supported' => [OAUTH_SCOPE],
        'client_id_metadata_document_supported' => true,
        'authorization_response_iss_parameter_supported' => true,
        'service_documentation' => 'https://tracker.labanos.dk/',
    ];
}

function resource_metadata() {
    return [
        'resource' => mcp_resource(),
        'authorization_servers' => [oauth_issuer()],
        'scopes_supported' => [OAUTH_SCOPE],
        'bearer_methods_supported' => ['header'],
        'resource_name' => 'InvestTracker',
        'resource_documentation' => 'https://tracker.labanos.dk/',
    ];
}

// ── Clients ─────────────────────────────────────────────────────────────────────────────────────────────────────

function is_loopback_uri($u) {
    $p = parse_url($u);
    return $p && ($p['scheme'] ?? '') === 'http' && in_array(strtolower($p['host'] ?? ''), ['127.0.0.1', 'localhost', '[::1]', '::1'], true);
}

// A redirect URI we accept at registration: https without a fragment, or an http loopback address (CLI clients).
function valid_redirect_uri($u) {
    if (!is_string($u) || strlen($u) > 500 || strpos($u, '#') !== false) return false;
    $p = parse_url($u);
    if (!$p || empty($p['host'])) return false;
    return ($p['scheme'] ?? '') === 'https' || is_loopback_uri($u);
}

// The registered redirect URI matches exactly — or, for loopback addresses, everything but the port (RFC 8252 §7.3).
function redirect_allowed($client, $uri) {
    if (!is_string($uri) || $uri === '') return false;
    foreach ($client['redirect_uris'] as $r) {
        if ($r === $uri) return true;
        if (is_loopback_uri($r) && is_loopback_uri($uri)) {
            $a = parse_url($r); $b = parse_url($uri);
            if (strtolower($a['host']) === strtolower($b['host']) && ($a['path'] ?? '/') === ($b['path'] ?? '/')
                && ($a['query'] ?? '') === ($b['query'] ?? '')) return true;
        }
    }
    return false;
}

// The client behind a client_id, or null (+ why). An https client_id is a Client ID Metadata Document:
// fetched (public hosts only, small, cached a day) and checked to name itself.
function oauth_client($pdo, $client_id, &$why = null) {
    $client_id = (string)$client_id;
    if ($client_id === '' || strlen($client_id) > 255) { $why = 'client_id missing'; return null; }
    $s = $pdo->prepare("SELECT * FROM tracker_oauth_clients WHERE client_id = ?");
    $s->execute([$client_id]);
    $row = $s->fetch() ?: null;

    $isUrl = preg_match('#^https://#i', $client_id) || (defined('TRACKER_TEST_ALLOW_LOCAL') && preg_match('#^http://127\.0\.0\.1[:/]#', $client_id));
    if ($isUrl && (!$row || strtotime((string)$row['fetched_at']) < time() - 86400)) {
        $doc = null;
        $r = safe_fetch($client_id, 65536, 6);
        if ($r && $r['code'] === 200) $doc = json_decode($r['body'], true);
        if (is_array($doc) && ($doc['client_id'] ?? null) === $client_id && is_array($doc['redirect_uris'] ?? null)) {
            $uris = array_values(array_filter($doc['redirect_uris'], 'valid_redirect_uri'));
            $methods = $doc['token_endpoint_auth_methods_supported'] ?? [$doc['token_endpoint_auth_method'] ?? 'none'];
            if (!$uris) { $why = 'client metadata document has no usable redirect_uris'; return null; }
            if (!in_array('none', (array)$methods, true)) { $why = 'client metadata document does not allow token_endpoint_auth_method none'; return null; }
            $name = mb_substr(trim((string)($doc['client_name'] ?? '')), 0, 200) ?: null;
            $pdo->prepare("INSERT INTO tracker_oauth_clients (client_id, kind, client_name, redirect_uris, auth_method, fetched_at)
                           VALUES (?, 'cimd', ?, ?, 'none', NOW())
                           ON DUPLICATE KEY UPDATE client_name = VALUES(client_name), redirect_uris = VALUES(redirect_uris), fetched_at = NOW()")
                ->execute([$client_id, $name, json_encode($uris)]);
            $s->execute([$client_id]);
            $row = $s->fetch();
        } elseif (!$row) {
            $why = 'could not read the client metadata document' . ($r ? " (HTTP {$r['code']})" : '');
            return null;
        } // else: keep using the cached copy
    }
    if (!$row) { $why = 'unknown client_id'; return null; }
    $row['redirect_uris'] = json_decode($row['redirect_uris'], true) ?: [];
    return $row;
}

// Client authentication at the token endpoint: public clients send no secret; confidential ones use the
// secret they got at registration (in the body or as HTTP Basic).
function oauth_client_authenticated($client, $secret) {
    if ($client['auth_method'] === 'none') return true;
    return is_string($secret) && $secret !== '' && $client['secret_hash'] && hash_equals($client['secret_hash'], hash('sha256', $secret));
}

// ── Tokens ──────────────────────────────────────────────────────────────────────────────────────────────────────

// A fresh access token for a grant, plus its refresh token. Public clients get a new refresh token every time (rotation:
// a stolen one stops working once either party uses it). Confidential clients ($keep_refresh = the one they just sent)
// keep theirs and only its lifetime is extended — they prove themselves with their secret anyway, and Gemini expects
// exactly this ("persistent linking"; it drops the connection if the refresh token changes).
// Old access tokens of the grant that have expired are swept.
function oauth_issue($pdo, $grant_id, $keep_refresh = null) {
    $s = $pdo->prepare("SELECT * FROM tracker_oauth_grants WHERE id = ?");
    $s->execute([$grant_id]);
    $g = $s->fetch();
    $access = MCP_TOKEN_PREFIX . bin2hex(random_bytes(24));
    $refresh = $keep_refresh ?: 'trackerrt_' . bin2hex(random_bytes(32));
    $pdo->prepare("DELETE FROM tracker_api_tokens WHERE grant_id = ? AND expires_at < NOW()")->execute([$grant_id]);
    $pdo->prepare("INSERT INTO tracker_api_tokens (user_id, name, token_hash, token_hint, grant_id, expires_at)
                   VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL " . OAUTH_ACCESS_HOURS . " HOUR)")
        ->execute([$g['user_id'], mb_substr($g['client_name'] ?: 'Connected app', 0, 80), hash('sha256', $access), substr($access, -4), $grant_id]);
    $pdo->prepare("UPDATE tracker_oauth_grants SET refresh_hash = ?, refresh_expires_at = NOW() + INTERVAL " . OAUTH_REFRESH_DAYS . " DAY,
                   last_used_at = NOW() WHERE id = ?")->execute([hash('sha256', $refresh), $grant_id]);
    return ['access_token' => $access, 'token_type' => 'Bearer', 'expires_in' => OAUTH_ACCESS_HOURS * 3600,
            'refresh_token' => $refresh, 'scope' => $g['scope']];
}

function oauth_revoke_grant($pdo, $grant_id, $user_id = null) {
    $s = $pdo->prepare("UPDATE tracker_oauth_grants SET revoked_at = NOW(), refresh_hash = NULL
                        WHERE id = ? AND revoked_at IS NULL" . ($user_id ? ' AND user_id = ?' : ''));
    $s->execute($user_id ? [$grant_id, $user_id] : [$grant_id]);
    if (!$s->rowCount()) return false; // not there, already revoked, or someone else's
    $pdo->prepare("DELETE FROM tracker_api_tokens WHERE grant_id = ?")->execute([$grant_id]);
    return true;
}

// Connected apps for the AI assistants page.
function oauth_grants($pdo, $uid) {
    $s = $pdo->prepare("SELECT id, client_id, client_name, redirect_uri, created_at, last_used_at FROM tracker_oauth_grants
                        WHERE user_id = ? AND revoked_at IS NULL AND refresh_expires_at > NOW() ORDER BY created_at DESC");
    $s->execute([$uid]);
    return array_map(fn($g) => ['id' => (int)$g['id'], 'name' => $g['client_name'] ?: 'Connected app',
        'host' => parse_url($g['redirect_uri'], PHP_URL_HOST) ?: null,
        'created_at' => $g['created_at'], 'last_used_at' => $g['last_used_at']], $s->fetchAll());
}

// The member a login form or an app session belongs to, or null. Same rules as auth.php: only active tracker_members,
// tracker_members.password_hash when set, else the shared users password.
function oauth_login($pdo, $email, $password) {
    $s = $pdo->prepare("SELECT u.id, u.name, u.email, m.is_admin, COALESCE(m.password_hash, u.password_hash) AS hash
                        FROM users u JOIN tracker_members m ON m.user_id = u.id AND m.status = 'active' WHERE u.email = ?");
    $s->execute([strtolower(trim((string)$email))]);
    $u = $s->fetch();
    if (!$u || !is_string($password) || $password === '' || !password_verify($password, $u['hash'])) return null;
    return ['id' => (int)$u['id'], 'name' => $u['name'], 'email' => $u['email'], 'is_admin' => (bool)$u['is_admin']];
}

function pkce_ok($verifier, $challenge) {
    if (!is_string($verifier) || !preg_match('/^[A-Za-z0-9\-._~]{43,128}$/', $verifier)) return false;
    $calc = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
    return hash_equals($challenge, $calc);
}

function with_query($uri, $params) {
    return $uri . (strpos($uri, '?') === false ? '?' : '&') . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
}

// ── Fetching other people's pages safely ────────────────────────────────────
// Only public http(s) hosts (no internal addresses), redirects followed by hand and re-checked,
// a hard cap on bytes and time. Returns ['code', 'body', 'url', 'type'] or null.
function public_host($host) {
    if (defined('TRACKER_TEST_ALLOW_LOCAL') && in_array($host, ['127.0.0.1', 'localhost'], true)) return true; // local tests only
    if ($host === '' || preg_match('/(^|\.)(localhost|local|internal)$/i', $host)) return false;
    $ips = filter_var($host, FILTER_VALIDATE_IP) ? [$host] : (gethostbynamel($host) ?: []);
    if (!$ips) return false;
    foreach ($ips as $ip) {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) return false;
    }
    return true;
}

function safe_fetch($url, $maxBytes = 1500000, $timeout = 7) {
    for ($hop = 0; $hop < 4; $hop++) {
        $p = parse_url($url);
        if (!$p || !in_array(strtolower($p['scheme'] ?? ''), ['http', 'https'], true) || !public_host($p['host'] ?? '')) return null;
        $body = '';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_FOLLOWLOCATION => false, CURLOPT_HEADER => false, CURLOPT_TIMEOUT => $timeout, CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS, CURLOPT_ENCODING => '',
            CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; InvestTracker/1.0; +https://tracker.labanos.dk)',
            CURLOPT_HTTPHEADER => ['Accept-Language: da,en;q=0.8'],
            CURLOPT_WRITEFUNCTION => function ($ch, $chunk) use (&$body, $maxBytes) {
                $body .= $chunk;
                return strlen($body) > $maxBytes ? 0 : strlen($chunk); // stop once we have enough
            },
        ]);
        curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
        $next = (string)curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        curl_close($ch);
        if ($code >= 300 && $code < 400 && $next) { $url = $next; continue; }
        return $code ? ['code' => $code, 'body' => $body, 'url' => $url, 'type' => strtolower($type)] : null;
    }
    return null;
}
