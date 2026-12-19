<?php
// OAuth discovery documents (public, read-only).
//   GET oauth_meta.php?doc=resource  → protected-resource metadata for mcp.php (RFC 9728) — mcp.php's 401 links here
//   GET oauth_meta.php[?doc=as]      → authorization-server metadata (RFC 8414)
// Also at the root well-known addresses through php/.htaccess rewrites: /.well-known/oauth-authorization-server,
// /.well-known/openid-configuration, /.well-known/oauth-protected-resource[/mcp.php].
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';

header('Cache-Control: public, max-age=300');
out(($_GET['doc'] ?? 'as') === 'resource' ? resource_metadata() : oauth_metadata());
