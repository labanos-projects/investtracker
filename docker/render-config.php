<?php
// Fills the %%NAME%% placeholders in the PHP files from environment variables (Cloud Run env / Secret Manager).
// A variable that isn't set leaves its placeholder alone, as on a deploy without that secret.
$keys = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASS', 'CLAUDE_SQL_TOKEN', 'FMP_API_KEY'];
$map = [];
foreach ($keys as $k) {
    $v = getenv($k);
    if ($v !== false && $v !== '') $map["%%$k%%"] = str_replace(['\\', "'"], ['\\\\', "\\'"], $v);
}
foreach (glob('/var/www/html/*.php') as $f) {
    $s = file_get_contents($f);
    $n = strtr($s, $map);
    if ($n !== $s) file_put_contents($f, $n);
}
