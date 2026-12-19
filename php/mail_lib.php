<?php
// Minimal SMTP client for plain-text mail (no dependencies).
//   send_mail('a@b.dk', 'Subject', "Body\n…")   → true, or throws RuntimeException
//   send_mail(…, $reply_to, [['name' => 'shot.jpg', 'type' => 'image/jpeg', 'data' => $bytes]])  → with attachments
//   mail_ready()                                  → false until the SMTP_* secrets exist
require_once __DIR__ . '/mail_config.php';

function mail_ready() {
    return SMTP_HOST !== '' && strpos(SMTP_HOST, '%%') === false;
}

// Absolute link into the app, e.g. app_link('confirm', $token) → …/app/#/confirm?t=…
// Tokens sit after the # so they never reach a server log, and the page only
// acts after a tap (mail scanners open links but don't press buttons).
function app_link($route, $token = null) {
    return rtrim(APP_URL, '/') . '/#/' . $route . ($token ? '?t=' . $token : '');
}

function send_mail($to, $subject, $text, $reply_to = null, $attachments = []) {
    if (!mail_ready()) throw new RuntimeException('mail not set up');
    if (!filter_var($to, FILTER_VALIDATE_EMAIL)) throw new RuntimeException('bad recipient');

    $host = SMTP_SECURE === 'ssl' ? 'ssl://' . SMTP_HOST : SMTP_HOST;
    $fp = @stream_socket_client("$host:" . SMTP_PORT, $errno, $errstr, 15);
    if (!$fp) throw new RuntimeException("SMTP connect failed: $errstr");
    stream_set_timeout($fp, 15);

    $read = function () use ($fp) {
        $data = '';
        while (($line = fgets($fp, 515)) !== false) {
            $data .= $line;
            if (strlen($line) < 4 || $line[3] === ' ') break;   // last line of a reply
        }
        return $data;
    };
    $cmd = function ($line, $expect) use ($fp, $read) {
        if ($line !== null) fwrite($fp, $line . "\r\n");
        $reply = $read();
        if ((int)substr($reply, 0, 3) !== $expect) {
            throw new RuntimeException('SMTP ' . ($line === null ? 'greeting' : strtok($line, ' ')) . ': ' . trim($reply));
        }
        return $reply;
    };

    try {
        $cmd(null, 220);
        $ehlo = 'EHLO labanos.dk';
        $cmd($ehlo, 250);
        if (SMTP_SECURE === 'tls') {
            $cmd('STARTTLS', 220);
            if (!stream_socket_enable_crypto($fp, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) {
                throw new RuntimeException('STARTTLS failed');
            }
            $cmd($ehlo, 250);
        }
        if (SMTP_USER !== '') {
            $cmd('AUTH LOGIN', 334);
            $cmd(base64_encode(SMTP_USER), 334);
            $cmd(base64_encode(SMTP_PASS), 235);
        }
        $cmd('MAIL FROM:<' . MAIL_FROM . '>', 250);
        $cmd('RCPT TO:<' . $to . '>', 250);
        $cmd('DATA', 354);

        $enc = fn($s) => '=?UTF-8?B?' . base64_encode($s) . '?=';
        $domain = substr(strrchr(MAIL_FROM, '@'), 1) ?: 'labanos.dk';
        $headers = [
            'Date: ' . date('r'),
            'From: ' . $enc(MAIL_FROM_NAME) . ' <' . MAIL_FROM . '>',
            'To: <' . $to . '>',
            'Subject: ' . $enc($subject),
            'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $domain . '>',
            'MIME-Version: 1.0',
        ];
        if ($reply_to && filter_var($reply_to, FILTER_VALIDATE_EMAIL)) $headers[] = 'Reply-To: <' . $reply_to . '>';
        $textPart = chunk_split(base64_encode(str_replace("\n", "\r\n", str_replace("\r\n", "\n", $text))));
        if (!$attachments) {
            $headers[] = 'Content-Type: text/plain; charset=UTF-8';
            $headers[] = 'Content-Transfer-Encoding: base64';
            $body = $textPart;
        } else {
            // multipart/mixed: the text, then each attachment (base64)
            $bnd = 'b' . bin2hex(random_bytes(12));
            $headers[] = 'Content-Type: multipart/mixed; boundary="' . $bnd . '"';
            $body = "--$bnd\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $textPart;
            foreach ($attachments as $a) {
                $name = preg_replace('/[^A-Za-z0-9._-]/', '_', (string)($a['name'] ?? 'file'));
                $type = preg_match('#^[a-z]+/[a-z0-9.+-]+$#i', (string)($a['type'] ?? '')) ? $a['type'] : 'application/octet-stream';
                $body .= "--$bnd\r\nContent-Type: $type; name=\"$name\"\r\nContent-Transfer-Encoding: base64\r\n"
                       . "Content-Disposition: attachment; filename=\"$name\"\r\n\r\n" . chunk_split(base64_encode((string)$a['data']));
            }
            $body .= "--$bnd--\r\n";
        }
        fwrite($fp, implode("\r\n", $headers) . "\r\n\r\n" . $body . "\r\n.\r\n");
        $cmd(null, 250);
        fwrite($fp, "QUIT\r\n");
    } finally {
        fclose($fp);
    }
    return true;
}
