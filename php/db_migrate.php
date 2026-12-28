<?php
// ─── Schema migrations ───────────────────────────────────────────────────────
// Idempotent, so safe to repeat. About 30 statements, which cost every API call ~100 ms, so
// each container runs them on its first request and then at most once an hour (the hour is
// what heals a database that was replaced underneath it, as sync.yml does).

// Runs $migrate unless this container did so within the hour. A new deploy is a new container,
// so a schema change still ships with the first request after it. The stamp is written only
// when $migrate returns: a failed run is tried again.
function migrate_hourly($name, $migrate) {
    $stamp = sys_get_temp_dir() . "/tracker-$name-migrated";
    clearstatcache(true, $stamp);
    if (is_file($stamp) && filemtime($stamp) > time() - 3600) return;
    $migrate();
    @touch($stamp);
}

function run_migrations($pdo) {
    migrate_hourly('schema', fn() => apply_migrations($pdo));
}

function apply_migrations($pdo) {

    // 1. portfolios table
    $pdo->exec("CREATE TABLE IF NOT EXISTS portfolios (
        id         INT AUTO_INCREMENT PRIMARY KEY,
        name       VARCHAR(100) NOT NULL,
        user_id    INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // 2. Default portfolio — seed one if the table is empty
    $pfCount = (int)$pdo->query("SELECT COUNT(*) FROM portfolios")->fetchColumn();
    if ($pfCount === 0) {
        try {
            $uid = $pdo->query("SELECT id FROM users ORDER BY id LIMIT 1")->fetchColumn();
            if ($uid) {
                $pdo->prepare("INSERT INTO portfolios (name, user_id) VALUES ('My Portfolio', ?)")
                    ->execute([$uid]);
            }
        } catch (Exception $e) { /* users table may not exist yet on very first boot */ }
    }

    // Helpers
    $tableExists = function($table) use ($pdo) {
        return (int)$pdo->query(
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '$table'"
        )->fetchColumn() > 0;
    };
    $hasCol = function($table, $col) use ($pdo) {
        return (int)$pdo->query(
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME   = '$table'
               AND COLUMN_NAME  = '$col'"
        )->fetchColumn() > 0;
    };

    $defaultPf = (int)($pdo->query("SELECT id FROM portfolios ORDER BY id LIMIT 1")->fetchColumn() ?: 1);

    // 3. portfolio (holdings) — add portfolio_id if table exists and column is missing
    if ($tableExists('portfolio') && !$hasCol('portfolio', 'portfolio_id')) {
        $pdo->exec("ALTER TABLE portfolio ADD COLUMN portfolio_id INT NOT NULL DEFAULT $defaultPf FIRST");
        try { $pdo->exec("ALTER TABLE portfolio DROP INDEX ticker"); }         catch (Exception $e) {}
        try { $pdo->exec("ALTER TABLE portfolio ADD UNIQUE KEY uniq_pf_ticker (portfolio_id, ticker)"); }
        catch (Exception $e) {}
    }

    // 4. transactions — add portfolio_id if table exists and column is missing
    if ($tableExists('transactions') && !$hasCol('transactions', 'portfolio_id')) {
        $pdo->exec("ALTER TABLE transactions ADD COLUMN portfolio_id INT NOT NULL DEFAULT $defaultPf AFTER ticker");
        try { $pdo->exec("ALTER TABLE transactions ADD INDEX idx_pf_ticker (portfolio_id, ticker)"); }
        catch (Exception $e) {}
    }

    // 5. notes — add portfolio_id if table exists and column is missing
    if ($tableExists('investment_notes') && !$hasCol('investment_notes', 'portfolio_id')) {
        $pdo->exec("ALTER TABLE investment_notes ADD COLUMN portfolio_id INT NOT NULL DEFAULT $defaultPf AFTER ticker");
        try { $pdo->exec("ALTER TABLE investment_notes ADD INDEX idx_pf_ticker (portfolio_id, ticker)"); }
        catch (Exception $e) {}
    }

    // 6. portfolio_snapshots — daily total-value history per portfolio/currency
    $pdo->exec("CREATE TABLE IF NOT EXISTS portfolio_snapshots (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        portfolio_id  INT NOT NULL,
        snapshot_date DATE NOT NULL,
        total_value   DECIMAL(18,4) NOT NULL,
        base_ccy      VARCHAR(10) NOT NULL DEFAULT 'DKK',
        UNIQUE KEY uniq_pf_date_ccy (portfolio_id, snapshot_date, base_ccy),
        INDEX idx_pf_ccy (portfolio_id, base_ccy)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // 7. watchlists — named lists of candidate symbols, no transactions
    $pdo->exec("CREATE TABLE IF NOT EXISTS watchlists (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        name          VARCHAR(100) NOT NULL,
        user_id       INT NOT NULL,
        base_currency VARCHAR(3) NOT NULL DEFAULT 'DKK',
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // 8. watchlist_items — one row per ticker per watchlist
    $pdo->exec("CREATE TABLE IF NOT EXISTS watchlist_items (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        watchlist_id  INT NOT NULL,
        ticker        VARCHAR(20)  NOT NULL,
        yh_ticker     VARCHAR(30)  NOT NULL,
        company       VARCHAR(100) NOT NULL,
        ccy           VARCHAR(10)  NOT NULL DEFAULT 'USD',
        sector        VARCHAR(80)  NULL,
        country       VARCHAR(80)  NULL,
        target_price  DECIMAL(18,6) NULL,
        note          TEXT NULL,
        date_added    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_wl_ticker (watchlist_id, ticker),
        INDEX idx_wl (watchlist_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // 9. ONE-OFF migration — promote any legacy `portfolios` row named 'Watchlist'
    //    into the new `watchlists` table. Strict guards keep this safe:
    //      (a) the legacy portfolio has 0 transactions (no real holdings)
    //      (b) the user does not already have a watchlist
    //      (c) idempotent — once migrated, the legacy `portfolios` row is removed
    if ($tableExists('portfolios') && $tableExists('portfolio')) {
        $hasBaseCcy = $hasCol('portfolios', 'base_currency');
        $sql = $hasBaseCcy
            ? "SELECT id, name, user_id, base_currency FROM portfolios WHERE name = 'Watchlist'"
            : "SELECT id, name, user_id, 'DKK' AS base_currency FROM portfolios WHERE name = 'Watchlist'";
        $legacy = $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);

        foreach ($legacy as $row) {
            // guard (b)
            $chk = $pdo->prepare("SELECT id FROM watchlists WHERE user_id = ? LIMIT 1");
            $chk->execute([$row['user_id']]);
            if ($chk->fetch()) continue;

            // guard (a)
            $tx = $pdo->prepare("SELECT COUNT(*) FROM transactions WHERE portfolio_id = ?");
            $tx->execute([$row['id']]);
            if ((int)$tx->fetchColumn() > 0) continue;

            // create the watchlist
            $ins = $pdo->prepare(
                "INSERT INTO watchlists (name, user_id, base_currency) VALUES (?, ?, ?)"
            );
            $ins->execute([$row['name'], $row['user_id'], $row['base_currency'] ?: 'DKK']);
            $newWlId = (int)$pdo->lastInsertId();

            // copy holdings → watchlist_items
            $copy = $pdo->prepare(
                "INSERT INTO watchlist_items
                    (watchlist_id, ticker, yh_ticker, company, ccy, sector, country, date_added)
                 SELECT ?, ticker, yh_ticker, company, ccy, sector, country, created_at
                 FROM portfolio WHERE portfolio_id = ?"
            );
            $copy->execute([$newWlId, $row['id']]);

            // clean up legacy rows
            $pdo->prepare("DELETE FROM portfolio          WHERE portfolio_id = ?")->execute([$row['id']]);
            $pdo->prepare("DELETE FROM investment_notes   WHERE portfolio_id = ?")->execute([$row['id']]);
            $pdo->prepare("DELETE FROM portfolio_snapshots WHERE portfolio_id = ?")->execute([$row['id']]);
            $pdo->prepare("DELETE FROM portfolios          WHERE id = ?")->execute([$row['id']]);
        }
    }

    // 10. screener_results — moved here from screener.php's inline bootstrap
    $pdo->exec("CREATE TABLE IF NOT EXISTS screener_results (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        ticker      VARCHAR(20)  NOT NULL,
        company     VARCHAR(255),
        sector      VARCHAR(100),
        industry    VARCHAR(100),
        score_data  JSON         NOT NULL,
        quant_score DECIMAL(5,2),
        quant_max   INT          NOT NULL DEFAULT 48,
        qual_score  DECIMAL(5,2),
        qual_max    INT          NOT NULL DEFAULT 24,
        total_score DECIMAL(5,2),
        max_score   INT          NOT NULL DEFAULT 72,
        pct         DECIMAL(5,2),
        conviction  VARCHAR(50),
        red_flags   JSON,
        scored_at   DATE         NOT NULL,
        created_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
        updated_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY  unique_ticker (ticker),
        INDEX       idx_pct (pct),
        INDEX       idx_scored_at (scored_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // 11. screener v2 — coverage, provenance and multibagger headline metrics.
    //
    //     max_score is no longer a fixed 72. Criteria with no data score null
    //     and drop out of the denominator entirely, so the same ticker can be
    //     scored out of 66 one day and 54 the next. coverage_pct records how
    //     much of the rubric actually had data behind it, and the UI refuses to
    //     show a conviction below 70% coverage.
    $screenerCols = [
        'coverage_pct'  => "DECIMAL(5,2) NULL AFTER pct",
        'sgr'           => "DECIMAL(7,2) NULL AFTER coverage_pct",   // sustainable growth rate, %
        'years_to_10x'  => "SMALLINT NULL AFTER sgr",
        'years_to_100x' => "SMALLINT NULL AFTER years_to_10x",
        'mktcap_usd'    => "DECIMAL(20,2) NULL AFTER years_to_100x",
        'sources'       => "JSON NULL AFTER red_flags",              // grounding citations
        'diagnostics'   => "JSON NULL AFTER sources",                // which providers answered
    ];
    foreach ($screenerCols as $col => $ddl) {
        if (!$hasCol('screener_results', $col)) {
            try { $pdo->exec("ALTER TABLE screener_results ADD COLUMN `$col` $ddl"); }
            catch (Exception $e) { /* raced with another request — fine */ }
        }
    }

    // 12. Legacy screener rows were produced by the pre-v11 scorer, whose
    //     `parseInt(x) || 1` collapse made every genuine 0 into a 1 and put a
    //     hard floor of 50% under every score. Those numbers are not comparable
    //     with v11 output, so mark them rather than silently mixing the two.
    if ($hasCol('screener_results', 'coverage_pct')) {
        try {
            $pdo->exec("UPDATE screener_results
                        SET conviction = 'STALE — RESCORE'
                        WHERE coverage_pct IS NULL AND max_score = 72");
        } catch (Exception $e) {}
    }

    // 13. Notes get an owner (2026-12-19). They are ticker-scoped, so portfolio_id can't say whose
    //     they are (0 = written from the screener/watchlist). Backfill from the portfolio, else
    //     the first user — the only user with data when this ran.
    if ($tableExists('investment_notes') && !$hasCol('investment_notes', 'user_id')) {
        try {
            $pdo->exec("ALTER TABLE investment_notes ADD COLUMN user_id INT NULL AFTER id, ADD INDEX idx_user_ticker (user_id, ticker)");
            $pdo->exec("UPDATE investment_notes n JOIN portfolios p ON p.id = n.portfolio_id SET n.user_id = p.user_id WHERE n.user_id IS NULL");
            $first = (int)$pdo->query("SELECT id FROM users ORDER BY id LIMIT 1")->fetchColumn();
            if ($first) $pdo->prepare("UPDATE investment_notes SET user_id = ? WHERE user_id IS NULL")->execute([$first]);
        } catch (Exception $e) { /* raced with another request — fine */ }
    }

    // 14. quotes — last known quote per symbol (stocks and FX pairs), shared market data
    //     written by the app after each live fetch, read back when the live source fails.
    //     See quotes.php. quote_time = the exchange's epoch seconds, NULL = unknown.
    $pdo->exec("CREATE TABLE IF NOT EXISTS quotes (
        symbol     VARCHAR(30)   NOT NULL PRIMARY KEY,
        price      DECIMAL(20,6) NOT NULL,
        chg_pct    DECIMAL(12,6) NULL,
        quote_time INT UNSIGNED  NULL,
        tz         VARCHAR(40)   NULL,
        source     VARCHAR(20)   NOT NULL DEFAULT 'yahoo',
        fetched_at TIMESTAMP     DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // 15. Logins like Cellar's (2026-12-19): members, sessions per device, access requests
    //     and mailed one-time links. See auth_check.php and account.php.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_members (
        user_id        INT PRIMARY KEY,
        status         ENUM('active','disabled') NOT NULL DEFAULT 'active',
        is_admin       TINYINT(1) NOT NULL DEFAULT 0,
        password_hash  VARCHAR(255) NULL COMMENT 'tracker password; NULL = users.password_hash',
        created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_sessions (
        token_hash  CHAR(64) PRIMARY KEY,
        user_id     INT NOT NULL,
        created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at  DATETIME NOT NULL,
        KEY idx_ts_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_signups (
        id             INT AUTO_INCREMENT PRIMARY KEY,
        name           VARCHAR(100) NOT NULL,
        email          VARCHAR(200) NOT NULL,
        password_hash  VARCHAR(255) NOT NULL,
        note           VARCHAR(500) NULL,
        status         ENUM('unconfirmed','pending','approved','rejected') NOT NULL DEFAULT 'unconfirmed',
        ip             VARCHAR(45) NULL,
        user_id        INT NULL COMMENT 'set on approval',
        created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        confirmed_at   DATETIME NULL,
        decided_at     DATETIME NULL,
        KEY idx_tsu_email (email),
        KEY idx_tsu_ip (ip, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS tracker_tokens (
        token_hash  CHAR(64) PRIMARY KEY,
        purpose     ENUM('confirm','approve','reset') NOT NULL,
        ref_id      INT NOT NULL,
        created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at  DATETIME NOT NULL,
        used_at     DATETIME NULL,
        KEY idx_tt_ref (purpose, ref_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // 16. interest_log — rate limit for interest.php; no names, mails or messages, rows live a day.
    $pdo->exec("CREATE TABLE IF NOT EXISTS interest_log (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        sender      CHAR(64) NOT NULL COMMENT 'keyed hash of the IP address',
        created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_il_sender (sender, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // 17. value_views — a user's own bucket and assumptions in the Value 3.0 view. NULL = automatic.
    $pdo->exec("CREATE TABLE IF NOT EXISTS value_views (
        user_id     INT NOT NULL,
        ticker      VARCHAR(30) NOT NULL,
        bucket      VARCHAR(20) NULL,
        growth      DECIMAL(5,1) NULL COMMENT 'percent a year',
        margin      DECIMAL(5,1) NULL COMMENT 'operating margin, percent',
        updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, ticker)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // 18. value_drafts — AI drafts for the Business and Management questions, shared like screener
    //     scores; value_answers — a user's own answers. Apart, so a new draft can't overwrite an answer.
    $pdo->exec("CREATE TABLE IF NOT EXISTS value_drafts (
        symbol      VARCHAR(30) NOT NULL PRIMARY KEY COMMENT 'Yahoo symbol, as in the Worker',
        draft       MEDIUMTEXT NOT NULL COMMENT 'JSON, see cloudflare/value_questions.js',
        updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $pdo->exec("CREATE TABLE IF NOT EXISTS value_answers (
        user_id     INT NOT NULL,
        ticker      VARCHAR(30) NOT NULL,
        question    VARCHAR(20) NOT NULL,
        verdict     VARCHAR(10) NOT NULL,
        note        TEXT NULL,
        updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, ticker, question)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // First run only: everyone who could log in before keeps access — a users row with a
    // real password hash (Cellar-only rows copied over have '!cellar-only' and stay out) —
    // and the admin address becomes admin. Never runs again once a member exists.
    if ($tableExists('users') && (int)$pdo->query("SELECT COUNT(*) FROM tracker_members")->fetchColumn() === 0) {
        try {
            $pdo->exec("INSERT IGNORE INTO tracker_members (user_id, status)
                        SELECT id, 'active' FROM users WHERE password_hash LIKE '$%'");
            $pdo->prepare("UPDATE tracker_members m JOIN users u ON u.id = m.user_id SET m.is_admin = 1 WHERE u.email = ?")
                ->execute([defined('TRACKER_ADMIN_EMAIL') ? TRACKER_ADMIN_EMAIL : 'labanos@gmail.com']);
        } catch (Exception $e) { /* users table not there yet on a very first boot */ }
    }
}
