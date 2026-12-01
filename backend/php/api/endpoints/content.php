<?php
/**
 * Content endpoints: blog, ratings, email events, settings, admin stats.
 */

/* ---------- Blog ---------- */

const JCJ_BLOG_TITLE_MAX = 120;
const JCJ_BLOG_BODY_MAX  = 20000;

function h_blog_list(): void
{
    $rows = jcj_db()->query('SELECT * FROM jc_blog ORDER BY created_at DESC')->fetchAll();
    jcj_ok(['posts' => jcj_decode_rows($rows, 'jc_blog')]);
}

/**
 * Create or update a story. Author display text and role always come from the
 * authenticated session; a client-supplied id is only honoured as an update
 * target after the ownership record has been checked.
 */
function h_blog_save(): void
{
    if (jcj_is_admin()) {
        // Admin sessions may maintain legacy content without a user row.
        $who = ['id' => 'admin', 'name' => 'Admin', 'type' => 'employee', 'role' => 'Employee'];
    } else {
        $who = jcj_session_identity(jcj_require_user());
    }
    $b = jcj_json_input();
    $post = $b['post'] ?? $b;
    if (!is_array($post)) {
        jcj_fail('Missing blog post.', 422, 'bad_post');
    }

    $title = jcj_clean_text($post['title'] ?? '', JCJ_BLOG_TITLE_MAX);
    $body = jcj_clean_text($post['body'] ?? '', JCJ_BLOG_BODY_MAX, true);
    if ($title === '' || $body === '') {
        jcj_fail('Please provide a title and your story.', 422, 'bad_post');
    }

    $requested = trim((string)($post['id'] ?? ''));
    if ($requested !== '' && !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $requested)) {
        $requested = '';
    }

    $db = jcj_db();
    $sel = $db->prepare('SELECT * FROM jc_blog WHERE id = ? LIMIT 1');
    $sel->execute([$requested]);
    $existing = $requested !== '' ? $sel->fetch() : false;

    if ($existing) {
        $owner = jcj_content_owner_get('blog', $requested);
        if ($owner === null || $owner !== $who['id']) {
            // Legacy rows have no owner record: only an administrator may edit.
            if (!jcj_is_admin()) {
                jcj_fail('You can only edit your own story.', 403, 'not_owner');
            }
            $owner = 'admin';
        }
        $db->prepare('UPDATE jc_blog SET author = ?, role = ?, title = ?, body = ? WHERE id = ?')
            ->execute([$who['name'], $who['role'], $title, $body, $requested]);
        jcj_content_owner_set('blog', $requested, $owner);
        $id = $requested;
    } else {
        $id = $requested !== '' ? $requested : ('post_' . jcj_random_id(8));
        $db->prepare('INSERT INTO jc_blog (id, author, role, title, body, likes) VALUES (?, ?, ?, ?, ?, 0)')
            ->execute([$id, $who['name'], $who['role'], $title, $body]);
        jcj_content_owner_set('blog', $id, $who['id']);
    }

    $sel = $db->prepare('SELECT * FROM jc_blog WHERE id = ? LIMIT 1');
    $sel->execute([$id]);
    $row = jcj_decode_rows($sel->fetchAll(), 'jc_blog')[0];
    jcj_ok(['post' => $row]);
}

function h_blog_delete(): void
{
    $b = jcj_json_input();
    $id = trim((string)($b['id'] ?? ''));
    if ($id === '' || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id)) {
        jcj_fail('Missing blog post id.', 422, 'bad_id');
    }
    if (!jcj_is_admin()) {
        $u = jcj_require_user();
        $owner = jcj_content_owner_get('blog', $id);
        if ($owner === null || $owner !== (string)$u['id']) {
            jcj_fail('You can only delete your own story.', 403, 'not_owner');
        }
    }
    jcj_db()->prepare('DELETE FROM jc_blog WHERE id = ?')->execute([$id]);
    jcj_content_owner_delete('blog', $id);
    jcj_ok();
}

function h_blog_like(): void
{
    jcj_require_user();
    $b = jcj_json_input();
    $id = substr(trim((string)($b['id'] ?? '')), 0, 64);
    if ($id === '' || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id)) {
        jcj_fail('Missing blog post id.', 422, 'bad_id');
    }
    // Likes are incremented server-side; never trust a client-supplied total.
    $db = jcj_db();
    $db->prepare('UPDATE jc_blog SET likes = likes + 1 WHERE id = ?')->execute([$id]);
    $stmt = $db->prepare('SELECT likes FROM jc_blog WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $likes = $stmt->fetchColumn();
    if ($likes === false) {
        jcj_fail('Post not found.', 404, 'not_found');
    }
    jcj_ok(['likes' => (int)$likes]);
}

/* ---------- Ratings ---------- */

const JCJ_RATING_FEELS = ['Very satisfied', 'Satisfied', 'Neutral', 'Disappointed', ''];
const JCJ_RATING_COMMENT_MAX = 2000;

function h_ratings_list(): void
{
    $rows = jcj_db()->query('SELECT * FROM jc_ratings ORDER BY created_at DESC')->fetchAll();
    jcj_ok(['ratings' => jcj_decode_rows($rows, 'jc_ratings')]);
}

function h_ratings_save(): void
{
    if (jcj_is_admin()) {
        $who = ['id' => 'admin', 'name' => 'Admin', 'type' => 'employee', 'role' => 'Employee'];
    } else {
        $who = jcj_session_identity(jcj_require_user());
    }
    $b = jcj_json_input();
    $r = $b['rating'] ?? $b;
    if (!is_array($r)) {
        jcj_fail('Missing rating.', 422, 'bad_rating');
    }

    $stars = isset($r['stars']) ? (int)$r['stars'] : 0;
    if ($stars < 1 || $stars > 5) {
        jcj_fail('Rating must be between 1 and 5 stars.', 422, 'bad_stars');
    }
    $recommend = jcj_clean_text($r['recommend'] ?? '', 8);
    if (!in_array($recommend, ['yes', 'no'], true)) {
        jcj_fail('Please choose whether you recommend Jobcityjob.', 422, 'bad_recommend');
    }
    $feel = jcj_clean_text($r['feel'] ?? '', 60);
    if (!in_array($feel, JCJ_RATING_FEELS, true)) {
        $feel = '';
    }
    $comment = jcj_clean_text($r['comment'] ?? '', JCJ_RATING_COMMENT_MAX, true);

    $requested = trim((string)($r['id'] ?? ''));
    if ($requested !== '' && !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $requested)) {
        $requested = '';
    }

    $db = jcj_db();
    $sel = $db->prepare('SELECT * FROM jc_ratings WHERE id = ? LIMIT 1');
    $sel->execute([$requested]);
    $existing = $requested !== '' ? $sel->fetch() : false;

    if ($existing) {
        $owner = jcj_content_owner_get('rating', $requested);
        if ($owner === null || $owner !== $who['id']) {
            if (!jcj_is_admin()) {
                jcj_fail('You can only edit your own rating.', 403, 'not_owner');
            }
            $owner = 'admin';
        }
        $db->prepare('UPDATE jc_ratings SET name = ?, role = ?, stars = ?, feel = ?, recommend = ?, comment = ? WHERE id = ?')
            ->execute([$who['name'], $who['role'], $stars, $feel, $recommend, $comment, $requested]);
        jcj_content_owner_set('rating', $requested, $owner);
        $id = $requested;
    } else {
        $id = $requested !== '' ? $requested : ('rate_' . jcj_random_id(8));
        $db->prepare('INSERT INTO jc_ratings (id, name, role, stars, feel, recommend, comment) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$id, $who['name'], $who['role'], $stars, $feel, $recommend, $comment]);
        jcj_content_owner_set('rating', $id, $who['id']);
    }

    $sel = $db->prepare('SELECT * FROM jc_ratings WHERE id = ? LIMIT 1');
    $sel->execute([$id]);
    $row = jcj_decode_rows($sel->fetchAll(), 'jc_ratings')[0];
    jcj_ok(['rating' => $row]);
}

function h_ratings_delete(): void
{
    $b = jcj_json_input();
    $id = trim((string)($b['id'] ?? ''));
    if ($id === '' || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id)) {
        jcj_fail('Missing rating id.', 422, 'bad_id');
    }
    if (!jcj_is_admin()) {
        $u = jcj_require_user();
        $owner = jcj_content_owner_get('rating', $id);
        if ($owner === null || $owner !== (string)$u['id']) {
            jcj_fail('You can only delete your own rating.', 403, 'not_owner');
        }
    }
    jcj_db()->prepare('DELETE FROM jc_ratings WHERE id = ?')->execute([$id]);
    jcj_content_owner_delete('rating', $id);
    jcj_ok();
}

/* ---------- Email events ---------- */

const JCJ_EMAIL_EVENT_INPUT = [
    'email', 'status', 'message_id', 'subject', 'channel', 'invite_date',
    'invite_time', 'venue', 'note', 'candidate_id',
    'bounce_type', 'reason', 'provider',
];

function h_email_events_record(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    $evt = $b['event'] ?? $b;
    if (!is_array($evt)) {
        jcj_fail('Missing email event.', 422, 'bad_event');
    }
    $id = 'evt_' . jcj_random_id(6);
    $cols = ['id'];
    $placeholders = ['?'];
    $params = [$id];
    foreach (JCJ_EMAIL_EVENT_INPUT as $col) {
        if (!array_key_exists($col, $evt)) {
            continue;
        }
        $cols[] = $col;
        $placeholders[] = '?';
        $long = in_array($col, ['note', 'reason', 'subject'], true);
        $params[] = jcj_clean_text($evt[$col], $long ? 2000 : 255, true);
    }
    // Always bind the caller as the employer — never trust a client-supplied
    // employer_id, otherwise one account could write events against another.
    $cols[] = 'employer_id';
    $placeholders[] = '?';
    $params[] = $u['id'];
    jcj_db()->prepare('INSERT INTO jc_email_events (`' . implode('`, `', $cols) . '`) VALUES (' . implode(', ', $placeholders) . ')')->execute($params);
    jcj_ok();
}

function h_email_events_list(): void
{
    // Full delivery log contains other people's addresses — admin only.
    jcj_require_admin();
    $rows = jcj_db()->query('SELECT * FROM jc_email_events ORDER BY created_at DESC LIMIT 2000')->fetchAll();
    jcj_ok(['events' => $rows]);
}

/* ---------- Settings ---------- */

function h_settings_get(): void
{
    $key = trim((string)($_GET['key'] ?? ''));
    if ($key === '') {
        jcj_ok(['value' => null]);
        return;
    }
    // Publicly readable settings only. Anything else could leak configuration.
    if (!in_array($key, ['unlock_price_ngn'], true)) {
        jcj_fail('Setting not available.', 404, 'setting_not_found');
    }
    $stmt = jcj_db()->prepare('SELECT `value` FROM jc_settings WHERE `key` = ? LIMIT 1');
    $stmt->execute([$key]);
    $row = $stmt->fetch();
    $val = null;
    if ($row && is_string($row['value']) && $row['value'] !== '') {
        $val = json_decode($row['value'], true);
    }
    jcj_ok(['value' => $val]);
}

function h_settings_set(): void
{
    jcj_require_admin();
    $b = jcj_json_input();
    $key = jcj_clean_text($b['key'] ?? '', 120);
    if ($key === '' || !preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $key)) {
        jcj_fail('Invalid setting key.', 422, 'bad_key');
    }
    $value = $b['value'] ?? null;
    if ($key === 'unlock_price_ngn') {
        $value = round((float)$value, 2);
        if ($value <= 0) {
            jcj_fail('The unlock price must be greater than zero.', 422, 'bad_price');
        }
    }
    $encoded = json_encode($value);
    $stmt = jcj_db()->prepare(
        'INSERT INTO jc_settings (`key`, `value`, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), updated_at = CURRENT_TIMESTAMP'
    );
    $stmt->execute([$key, $encoded]);
    jcj_ok(['key' => $key, 'value' => $value]);
}

/* ---------- Admin stats / overview ---------- */

function h_admin_stats(): void
{
    jcj_require_admin();
    $db = jcj_db();

    $users = (int)$db->query('SELECT COUNT(*) FROM jc_users')->fetchColumn();
    $employers = (int)$db->query("SELECT COUNT(*) FROM jc_users WHERE type = 'employer'")->fetchColumn();
    $employees = (int)$db->query("SELECT COUNT(*) FROM jc_users WHERE type = 'employee'")->fetchColumn();
    $unlocks = (int)$db->query('SELECT COUNT(*) FROM jc_unlocks')->fetchColumn();

    // New tables may not exist on very old installs — degrade gracefully.
    $countOrZero = static function (PDO $db, string $sql): int {
        try {
            return (int)$db->query($sql)->fetchColumn();
        } catch (Throwable $ex) {
            return 0;
        }
    };
    $jobListings = $countOrZero($db, 'SELECT COUNT(*) FROM jc_jobs');
    $applications = $countOrZero($db, 'SELECT COUNT(*) FROM jc_applications');
    $blogPosts = $countOrZero($db, 'SELECT COUNT(*) FROM jc_blog');
    $ratings = $countOrZero($db, 'SELECT COUNT(*) FROM jc_ratings');

    // An "active company" is an employer who completed their profile or has
    // already transacted on the platform.
    $activeCompanies = $countOrZero(
        $db,
        "SELECT COUNT(DISTINCT u.id) FROM jc_users u
         WHERE u.type = 'employer' AND (
           u.profile_complete = 1
           OR EXISTS (SELECT 1 FROM jc_payments p WHERE p.employer_id = u.id AND p.status = 'confirmed')
         )"
    );

    $stmt = $db->query("SELECT COALESCE(SUM(amount_ngn), 0) AS total_ngn, COUNT(*) AS paid_count FROM jc_payments WHERE status = 'confirmed'");
    $row = $stmt->fetch();
    $totalPaid = (float)$row['total_ngn'];
    $paidCount = (int)$row['paid_count'];

    $txn = $db->query('SELECT status, COUNT(*) AS c FROM jc_payments GROUP BY status')->fetchAll();
    $failedPayments = 0;
    $pendingPayments = 0;
    $totalTransactions = 0;
    foreach ($txn as $t) {
        $status = (string)($t['status'] ?? '');
        $count = (int)($t['c'] ?? 0);
        $totalTransactions += $count;
        if (in_array($status, ['failed', 'declined', 'cancelled', 'abandoned', 'reversed'], true)) {
            $failedPayments += $count;
        }
        if (in_array($status, ['pending', 'pending_confirmation', 'pending_payment'], true)) {
            $pendingPayments += $count;
        }
    }

    $avgRating = 0.0;
    try {
        $avgRating = round((float)$db->query('SELECT COALESCE(AVG(stars), 0) FROM jc_ratings')->fetchColumn(), 2);
    } catch (Throwable $ex) {
        $avgRating = 0.0;
    }
    $recentSignups = $countOrZero($db, 'SELECT COUNT(*) FROM jc_users WHERE created_at >= (NOW() - INTERVAL 30 DAY)');
    $newCompanies = $countOrZero($db, "SELECT COUNT(*) FROM jc_users WHERE type = 'employer' AND created_at >= (NOW() - INTERVAL 30 DAY)");
    $newJobSeekers = $countOrZero($db, "SELECT COUNT(*) FROM jc_users WHERE type = 'employee' AND created_at >= (NOW() - INTERVAL 30 DAY)");

    jcj_ok([
        // Backwards-compatible keys (the original dashboard reads these).
        'users' => $users,
        'unlocks' => $unlocks,
        'total' => $totalPaid,
        'paidCount' => $paidCount,
        // Overview metrics.
        'employers' => $employers,
        'employees' => $employees,
        'jobListings' => $jobListings,
        'applications' => $applications,
        'activeCompanies' => $activeCompanies,
        'blogPosts' => $blogPosts,
        'ratings' => $ratings,
        'averageRating' => $avgRating,
        'totalTransactions' => $totalTransactions,
        'successfulPayments' => $paidCount,
        'failedPayments' => $failedPayments,
        'pendingPayments' => $pendingPayments,
        'recentSignups' => $recentSignups,
        'newCompanies' => $newCompanies,
        'newJobSeekers' => $newJobSeekers,
        'unlockPriceNgn' => jcj_unlock_price_ngn(),
        'currency' => 'NGN',
    ]);
}

/* ---------- Public homepage statistics (live MySQL counts) ---------- */

function h_public_stats(): void
{
    $db = jcj_db();

    // Older installs may be missing a table; a missing metric is a real zero,
    // never a marketing placeholder.
    $countOrZero = static function (PDO $db, string $sql): int {
        try {
            return (int)$db->query($sql)->fetchColumn();
        } catch (Throwable $ex) {
            return 0;
        }
    };

    $verifiedEmployees = $countOrZero(
        $db,
        'SELECT COUNT(*) FROM jc_employees WHERE id_verified = 1'
    );

    // Prefer an ISO code, then the stored country name, then nationality so a
    // country with both code and name is counted only once.
    $countries = $countOrZero(
        $db,
        "SELECT COUNT(DISTINCT country_key) FROM (
            SELECT COALESCE(
                NULLIF(UPPER(TRIM(country_code)), ''),
                NULLIF(UPPER(TRIM(country_name)), ''),
                NULLIF(UPPER(TRIM(country)), ''),
                NULLIF(UPPER(TRIM(nationality_code)), ''),
                NULLIF(UPPER(TRIM(nationality)), '')
            ) AS country_key
            FROM jc_employees
            WHERE id_verified = 1
        ) c
        WHERE country_key IS NOT NULL"
    );

    // jc_unlocks is written only after a payment is verified, so each row is
    // one successfully delivered candidate contact.
    $successfulMatches = $countOrZero($db, 'SELECT COUNT(*) FROM jc_unlocks');

    jcj_ok([
        'verifiedEmployees' => $verifiedEmployees,
        'countries' => $countries,
        'successfulMatches' => $successfulMatches,
    ]);
}

/* ---------- Unlocks (read-only overview for the employer dash) ---------- */

function h_unlocks_list(): void
{
    $u = jcj_require_user();
    $stmt = jcj_db()->prepare('SELECT * FROM jc_unlocks WHERE employer_id = ? ORDER BY unlocked_at DESC');
    $stmt->execute([$u['id']]);
    jcj_ok(['unlocks' => jcj_decode_rows($stmt->fetchAll(), 'jc_unlocks')]);
}