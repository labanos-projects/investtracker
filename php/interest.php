<?php
// "I'm curious" form on the collection page (labanos.dk, labanos-root/index.html). Public.
//   POST {project, name, email, message?, website?}  → {ok}   (website = honeypot)
// Mails the admin with the visitor as Reply-To. What people write is not stored: interest_log
// only holds a hash of the sender's address for a day, to limit how much one sender (or a bot) can mail.
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/mail_lib.php';

const INTEREST_PROJECTS = ['health-buddy' => 'Health Buddy'];
const PER_SENDER_HOUR = 3;
const TOTAL_DAY = 40;

if (method() !== 'POST') fail(405, 'Method not allowed');
$b = body();
$text = fn($k) => is_array($b) && is_string($b[$k] ?? null) ? trim($b[$k]) : '';

if ($text('website') !== '') out(['ok' => true]);
$project = INTEREST_PROJECTS[$text('project')] ?? null;
if (!$project) fail(400, 'Unknown project');
$name = preg_replace('/\s+/u', ' ', $text('name'));
$email = $text('email');
$message = mb_substr($text('message'), 0, 1000);
if ($name === null || $name === '' || mb_strlen($name) > 100) fail(400, 'Please enter your name.');
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 200) fail(400, 'Please enter a valid email address.');
if (!mail_ready()) fail(503, 'The form isn’t working right now. Please try again later.');

$pdo->exec("DELETE FROM interest_log WHERE created_at < NOW() - INTERVAL 1 DAY");
$sender = hash_hmac('sha256', client_ip(), DB_PASS);
$q = $pdo->prepare("SELECT COUNT(*) FROM interest_log WHERE sender = ? AND created_at > NOW() - INTERVAL 1 HOUR");
$q->execute([$sender]);
if ((int)$q->fetchColumn() >= PER_SENDER_HOUR
    || (int)$pdo->query("SELECT COUNT(*) FROM interest_log")->fetchColumn() >= TOTAL_DAY) {
    fail(429, 'Too many messages right now. Please try again later.');
}
$pdo->prepare("INSERT INTO interest_log (sender) VALUES (?)")->execute([$sender]);

try {
    send_mail(TRACKER_ADMIN_EMAIL, "$project: $name is curious",
        "$name <$email> wrote from the form on labanos.dk about $project.\n\n"
        . ($message !== '' ? "$message\n\n" : "No message.\n\n")
        . "Reply to this mail to write to them directly.\n", $email);
} catch (Throwable $e) {
    error_log('interest mail: ' . $e->getMessage());
    fail(502, 'Your message wasn’t sent. Please try again later.');
}
out(['ok' => true]);
