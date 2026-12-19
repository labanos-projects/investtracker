<?php
// MCP server: the member's own AI assistant talks to their portfolios. Same protocol code as Cellar's mcp.php.
//
//   POST mcp.php   JSON-RPC 2.0 over MCP "Streamable HTTP", stateless: every request gets a plain JSON
//                  answer (no SSE stream, no Mcp-Session-Id).
//                  Handles initialize, ping, tools/list, tools/call; notifications get 202.
//                  Batches (arrays, protocol 2025-03-26) are answered as arrays.
//   GET / DELETE   405 — there is no server-to-client stream and no session to end.
//
// Auth: Authorization: Bearer tracker_… — an access token made in the app (your name → AI assistants, tokens.php)
// or issued by OAuth sign-in (oauth_*.php), never an app session token. The tools are in mcp_lib.php.
//
//   claude mcp add --transport http investtracker https://investtracker-prod-nqmkadep6q-ew.a.run.app/mcp.php \
//       --header "Authorization: Bearer tracker_…"
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mcp_lib.php';
mcp_migrate($pdo);

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MCP_INSTRUCTIONS = <<<TXT
InvestTracker is the user's personal stock portfolio tracker: portfolios of holdings built from buy/sell transactions, private notes, watchlists and a multibagger screener.
- Start with list_portfolios; ids from one call feed the next (portfolio_id, watchlist_id).
- Prices are the last ones the app stored (get_quotes, get_holdings), not a live feed; say how old they are when it matters. FX rates are <CCY>DKK=X quotes.
- Positions come from transactions: shares = bought − sold, average cost includes fees. Transaction prices are per share in the stock's own currency.
- add_transaction records a real trade in the user's books: confirm ticker, buy/sell, shares, price, date and portfolio with the user before calling it. For a new ticker also give company, yh_ticker (Yahoo symbol, e.g. NOVO-B.CO) and ccy.
- Notes and watchlists are private to the user; screener scores are shared with all users of the app.
- This is not investment advice; present numbers as the user's own records.
TXT;

function rpc_result($id, $result) { return ['jsonrpc' => '2.0', 'id' => $id, 'result' => $result]; }
function rpc_error($id, $code, $msg) { return ['jsonrpc' => '2.0', 'id' => $id, 'error' => ['code' => $code, 'message' => $msg]]; }

function http_out($code, $data = null) {
    http_response_code($code);
    if ($data !== null) echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

$m = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($m !== 'POST') {
    header('Allow: POST, OPTIONS');
    http_out(405, rpc_error(null, -32000, 'Method not allowed — this MCP server answers POST only (no event stream).'));
}

// 401 points OAuth clients (ChatGPT, Claude apps) at the protected-resource metadata, which leads to sign-in
// (oauth_lib.php). Clients with a hand-made token just get told it's missing or wrong.
$user = mcp_user($pdo);
if (!$user) {
    $sent = bearer_token() !== null;
    header('WWW-Authenticate: Bearer realm="tracker", resource_metadata="' . oauth_resource_metadata_url() . '", scope="' . OAUTH_SCOPE . '"'
        . ($sent ? ', error="invalid_token", error_description="The access token is missing, expired or revoked"' : ''));
    http_out(401, rpc_error(null, -32001, 'Sign in to InvestTracker, or use an access token from the app (your name → AI assistants).'));
}

$raw = file_get_contents('php://input');
$msg = json_decode($raw, true);
if (!is_array($msg)) http_out(400, rpc_error(null, -32700, 'Parse error'));

$GLOBALS['tracker_throw'] = true; // fail() in the shared helpers throws instead of answering

function handle($pdo, $user, $req) {
    if (!is_array($req) || ($req['jsonrpc'] ?? null) !== '2.0') return rpc_error($req['id'] ?? null, -32600, 'Invalid request');
    $isRequest = array_key_exists('id', $req) && isset($req['method']);
    if (!$isRequest) return null; // notification (initialized, cancelled …) or a response: nothing to answer
    $id = $req['id'];
    $p = is_array($req['params'] ?? null) ? $req['params'] : [];
    switch ($req['method']) {
        case 'initialize':
            $asked = $p['protocolVersion'] ?? '';
            return rpc_result($id, [
                'protocolVersion' => in_array($asked, MCP_VERSIONS, true) ? $asked : MCP_VERSIONS[0],
                'capabilities' => ['tools' => ['listChanged' => false]],
                'serverInfo' => ['name' => 'investtracker', 'title' => 'InvestTracker', 'version' => '1.0.0',
                                 'websiteUrl' => 'https://tracker.labanos.dk/'],
                'instructions' => MCP_INSTRUCTIONS,
            ]);
        case 'ping':
            return rpc_result($id, new stdClass());
        case 'tools/list':
            return rpc_result($id, ['tools' => mcp_tools($pdo, $user)]);
        case 'tools/call':
            $name = (string)($p['name'] ?? '');
            $known = array_column(mcp_tools($pdo, $user), 'name');
            if (!in_array($name, $known, true)) return rpc_error($id, -32602, "Unknown tool: $name");
            $args = is_array($p['arguments'] ?? null) ? $p['arguments'] : [];
            try {
                $data = mcp_call($pdo, $user, $name, $args);
                $text = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                return rpc_result($id, ['content' => [['type' => 'text', 'text' => $text]], 'isError' => false]);
            } catch (ApiError $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                return rpc_result($id, ['content' => [['type' => 'text', 'text' => $e->getMessage()]], 'isError' => true]);
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                error_log("mcp $name: " . $e->getMessage());
                return rpc_result($id, ['content' => [['type' => 'text', 'text' => 'Something went wrong on the server. Check with get_holdings or get_transactions before trying again.']], 'isError' => true]);
            }
        case 'resources/list':
            return rpc_result($id, ['resources' => []]);
        case 'prompts/list':
            return rpc_result($id, ['prompts' => []]);
    }
    return rpc_error($id, -32601, 'Method not found: ' . $req['method']);
}

$batch = $msg !== [] && array_keys($msg) === range(0, count($msg) - 1);
$answers = array_values(array_filter(array_map(fn($r) => handle($pdo, $user, $r), $batch ? $msg : [$msg])));
if (!$answers) http_out(202);
http_out(200, $batch ? $answers : $answers[0]);


