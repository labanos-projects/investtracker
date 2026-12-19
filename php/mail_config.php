<?php
// Outgoing mail (sign-up, approval, password reset). TEMPLATE: docker/render-config.php fills
// these from env when the container starts; cloud-run.yml passes the org-level SMTP_* secrets.
// If SMTP_HOST is empty, mail is "not set up": sign-up and "forgot password" answer 503 and
// nothing else is affected. Copied from Cellar (php/mail_config.php there).
define('SMTP_HOST', '%%SMTP_HOST%%');            // one.com: send.one.com
define('SMTP_PORT', (int)'%%SMTP_PORT%%' ?: 465);
define('SMTP_SECURE', '%%SMTP_SECURE%%' ?: 'ssl'); // ssl (465) | tls (587, STARTTLS) | none (local testing)
define('SMTP_USER', '%%SMTP_USER%%');            // the full mailbox address, e.g. noreply@labanos.dk
define('SMTP_PASS', '%%SMTP_PASS%%');
define('MAIL_FROM', '%%MAIL_FROM%%' ?: SMTP_USER);
define('MAIL_FROM_NAME', 'InvestTracker');
// Where links in mails point. Override for local testing.
define('APP_URL', '%%APP_URL%%' ?: 'https://tracker.labanos.dk/');
