<?php
// Fills the %%NAME%% placeholders in the PHP files from environment variables (Cloud Run env / Secret Manager).
// A variable that isn't set leaves its placeholder alone, as on a deploy without that secret.
$keys = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASS', 'CLAUDE_SQL_TOKEN', 'FMP_API_KEY',
         'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'APP_URL'];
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

// mail_config.php relies on empty values for its defaults ('%%MAIL_FROM%%' ?: SMTP_USER), so any
// placeholder still left there becomes ''. An empty SMTP_HOST = mail not set up (sign-up answers 503).
$mc = '/var/www/html/mail_config.php';
if (is_file($mc)) file_put_contents($mc, preg_replace('/%%[A-Z_]+%%/', '', file_get_contents($mc)));
