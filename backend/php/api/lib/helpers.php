<?php
/**
 * Jobcityjob API — shared helpers: CORS, sessions, JSON I/O,
 * auth guards, row decoding, error envelope, CSRF, rate limiting.
 */

/**
 * Only honour forwarded headers when the immediate peer is an explicitly
 * configured trusted proxy. A boolean switch alone would let any caller spoof
 * X-Forwarded-* headers.
 */
function jcj_trusted_proxy(): bool
{
    $app = jcj_config()['app'] ?? [];
    if (empty($app['trust_proxy'])) {
        return false;
    }
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    $trusted = $app['trusted_proxies'] ?? [];
    return is_array($trusted) && in_array($remote, $trusted, true);
}

/**
 * Client IP for rate limiting.
 *
 * X-Forwarded-For is spoofable by the caller, so it is only honoured from a
 * configured trusted proxy. Otherwise REMOTE_ADDR wins, so attackers cannot
 * bypass rate limits by rotating the header.
 */
function jcj_client_ip(): string
{
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    if (jcj_trusted_proxy()) {
        $xf = (string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
        if ($xf !== '') {
            $first = trim(explode(',', $xf)[0]);
            if ($first !== '') {
                $ip = $first;
            }
        }
    }
    return substr($ip, 0, 64);
}

/**
 * Detect HTTPS without trusting arbitrary forwarded headers.
 * Local XAMPP HTTP requests keep Secure=false; HTTPS (direct or from a
 * configured proxy) gets Secure=true.
 */
function jcj_request_is_https(): bool
{
    $https = strtolower((string)($_SERVER['HTTPS'] ?? ''));
    if ($https !== '' && $https !== 'off') {
        return true;
    }
    if (!jcj_trusted_proxy()) {
        return false;
    }
    $forwarded = strtolower(trim((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')));
    $first = trim(explode(',', $forwarded)[0]);
    return $first === 'https';
}

/**
 * CSRF — issue a per-session token and verify it on every state-changing call.
 *
 * Token lifecycle:
 *  - Generated lazily on first need, stored ONLY in the PHP session
 *    (never in the browser, never returned in a URL).
 *  - Exposed to the app via `auth.session` -> csrf_token and also
 *    `auth.profile` (the token the app fetches on page load).
 *  - The client echoes it back in the `X-CSRF-Token` header (or `csrf_token`
 *    form field) on every non-read-only request; index.php compares it with
 *    hash_equals() before dispatching.
 */
function jcj_csrf_token(): string
{
    jcj_start_session();
    if (empty($_SESSION['jcj_csrf']) || !is_string($_SESSION['jcj_csrf'])) {
        $_SESSION['jcj_csrf'] = jcj_random_id(32);
        session_commit();
    }
    return $_SESSION['jcj_csrf'];
}

/**
 * Enforce CSRF for mutating routes. index.php calls this automatically for any
 * route not in $READ_ONLY_ROUTES; individual handlers do not need to re-check.
 */
function jcj_require_csrf(): void
{
    jcj_start_session();
    $expected = (string)($_SESSION['jcj_csrf'] ?? '');
    if ($expected === '') {
        jcj_fail('Missing security token. Please reload the page and try again.', 403, 'csrf_required');
    }
    $incoming = (string)($GLOBALS['jcj_incoming_csrf'] ?? '');
    if ($incoming === '' || !hash_equals($expected, $incoming)) {
        jcj_fail('Your security token has expired. Please reload the page and try again.', 403, 'csrf_mismatch');
    }
}

/**
 * Replace the session CSRF token and return the new value.
 *
 * Called after privilege transitions (signup, user login, admin login) so any
 * token captured before authentication cannot be replayed afterwards, and on
 * admin logout when a user session remains. The new token is included in the
 * JSON response, which the frontend request helper automatically adopts.
 */
function jcj_rotate_csrf_token(): string
{
    jcj_start_session();
    $_SESSION['jcj_csrf'] = jcj_random_id(32);
    return $_SESSION['jcj_csrf'];
}

/**
 * Simple fixed-window rate limiter backed by jc_rate_limits.
 * Calls jcj_fail() (HTTP 429) when the caller has exceeded the cap,
 * otherwise bumps the counter and returns.
 *
 * @param string $bucket stable logical bucket, e.g. 'auth.signin'
 * @param int    $max    max requests allowed per window
 * @param int    $window window length in seconds
 */
function jcj_rate_limit(string $bucket, int $max = 5, int $window = 300): void
{
    $key = jcj_client_ip() . '|' . $bucket;
    $rlKey = 'rl-' . substr(hash('sha256', $key), 0, 44);
    $db = jcj_db();
    $now = time();
    $stmt = $db->prepare(
        'INSERT INTO jc_rate_limits (rl_key, bucket, window_start, count)
         VALUES (?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           count        = IF(? - window_start >= ?, 1, count + 1),
           window_start = IF(? - window_start >= ?, ?, window_start)'
    );
    $stmt->execute([$rlKey, $bucket, $now, $now, $window, $now, $window, $now]);

    $sel = $db->prepare('SELECT count FROM jc_rate_limits WHERE rl_key = ? LIMIT 1');
    $sel->execute([$rlKey]);
    $count = (int)($sel->fetchColumn() ?: 0);
    if ($count > $max) {
        jcj_fail('Too many attempts. Please wait a moment and try again.', 429, 'rate_limited', ['retry_after' => $window]);
    }
}

/**
 * Safe exception logging: context plus type/code only.
 * Exception messages can contain SQL fragments, file paths, host names, tokens
 * or payment data, so they are deliberately never logged.
 */
function jcj_log_exception(string $context, Throwable $ex): void
{
    error_log('[jobcityjob] ' . $context . ' (' . get_class($ex) . ', code ' . $ex->getCode() . ')');
}

/**
 * Global JSON error envelope.
 * Registered as PHP's last-resort exception handler and also called from the
 * router's try/catch so a DB failure or unexpected error produces a consistent
 * `{ok:false,...}` JSON 500 instead of an HTML stack trace.
 */
function jcj_fatal(Throwable $ex): void
{
    jcj_log_exception('unhandled exception', $ex);
    http_response_code(500);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode([
        'ok'      => false,
        'code'    => 'server_error',
        'message' => 'Internal server error. Please try again or contact support.',
    ]);
    exit;
}

/**
 * Read a JSON or form-encoded request body into one consistent array shape.
 * Malformed JSON is rejected safely instead of being treated as an empty body,
 * and transport-only fields (CSRF token / method override) are never passed
 * into endpoint handlers.
 */
function jcj_json_input(): array
{
    $contentType = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
    $raw = file_get_contents('php://input');
    $trimmed = is_string($raw) ? ltrim($raw) : '';
    $looksJson = str_contains($contentType, 'application/json')
        || ($trimmed !== '' && ($trimmed[0] === '{' || $trimmed[0] === '['));

    if ($looksJson) {
        $body = json_decode($trimmed, true);
        if (json_last_error() === JSON_ERROR_NONE) {
            return is_array($body) ? $body : [];
        }
        jcj_fail('Malformed JSON request body.', 400, 'bad_json');
    }
    if (!empty($_POST) && is_array($_POST)) {
        $form = $_POST;
        unset($form['csrf_token'], $form['_method']);
        return $form;
    }
    return [];
}

function jcj_out($data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function jcj_ok(array $data = []): void
{
    jcj_out(array_merge(['ok' => true], $data));
}

function jcj_fail(string $message, int $status = 400, ?string $code = null): void
{
    $d = ['ok' => false, 'message' => $message];
    if ($code !== null) {
        $d['code'] = $code;
    }
    jcj_out($d, $status);
}

function jcj_route(): string
{
    $r = $_GET['r'] ?? '';
    return is_string($r) ? trim($r) : '';
}

function jcj_start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $name = (jcj_config()['app']['session_name'] ?? 'jcj_sess') ?: 'jcj_sess';
    session_name($name);
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'domain'   => '',
        'secure'   => jcj_request_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
}

/** Session deadlines in seconds, with safe defaults if config is missing. */
function jcj_session_timeouts(): array
{
    $app = jcj_config()['app'] ?? [];
    $idle = (int)($app['session_idle_timeout'] ?? 1800);
    $absolute = (int)($app['session_absolute_timeout'] ?? 28800);
    return [
        'idle'     => $idle > 0 ? $idle : 1800,
        'absolute' => $absolute > 0 ? $absolute : 28800,
    ];
}

/** Invalidate the session on the server and expire its browser cookie. */
function jcj_destroy_session(): void
{
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', [
            'expires'  => time() - 42000,
            'path'     => ($p['path'] ?? '') !== '' ? $p['path'] : '/',
            'domain'   => $p['domain'] ?? '',
            'secure'   => !empty($p['secure']),
            'httponly' => !empty($p['httponly']),
            'samesite' => $p['samesite'] ?? 'Lax',
        ]);
    }
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_destroy();
    }
}

/**
 * Start a fresh authenticated session clock. Called only after a successful
 * login, never on ordinary requests.
 */
function jcj_session_mark_authenticated(): void
{
    jcj_start_session();
    $now = time();
    $_SESSION['jcj_auth_at'] = $now;
    $_SESSION['jcj_last_activity'] = $now;
}

/**
 * Enforce idle and absolute expirations for authenticated sessions, then
 * touch only the activity timestamp. The absolute deadline never moves.
 */
function jcj_session_check(): void
{
    jcj_start_session();
    if (empty($_SESSION['jcj_user_id']) && empty($_SESSION['jcj_admin'])) {
        return;
    }

    $timeouts = jcj_session_timeouts();
    $now = time();
    $authAt = isset($_SESSION['jcj_auth_at']) && is_numeric($_SESSION['jcj_auth_at'])
        ? (int)$_SESSION['jcj_auth_at'] : 0;
    $last = isset($_SESSION['jcj_last_activity']) && is_numeric($_SESSION['jcj_last_activity'])
        ? (int)$_SESSION['jcj_last_activity'] : 0;

    // Sessions created before these checks existed get one consistent window.
    if ($authAt <= 0 || $last <= 0) {
        jcj_session_mark_authenticated();
        return;
    }

    if (($now - $last) > $timeouts['idle'] || ($now - $authAt) > $timeouts['absolute']) {
        jcj_destroy_session();
        jcj_fail('Your session has expired. Please sign in again.', 401, 'session_expired');
    }

    $_SESSION['jcj_last_activity'] = $now;
}

function jcj_session_user(): ?array
{
    jcj_start_session();
    jcj_session_check();
    if (empty($_SESSION['jcj_user_id'])) {
        return null;
    }
    $stmt = jcj_db()->prepare('SELECT * FROM jc_users WHERE id = ? LIMIT 1');
    $stmt->execute([$_SESSION['jcj_user_id']]);
    $row = $stmt->fetch();
    if (!$row) {
        return null;
    }
    return jcj_decode_rows([$row], 'jc_users')[0];
}

/**
 * CENTRAL PUBLIC USER SHAPE — allowlist only.
 *
 * Every API response containing jc_users information must pass through this
 * function. Anything not explicitly listed here (password_hash, password,
 * session_token, CSRF/API secrets, internal flags, ...) is dropped before a
 * row can reach a JSON response. Do not add fields here unless the browser
 * genuinely needs them.
 */
function jcj_public_user(array $u): array
{
    $out = [];

    // Profile fields the frontend legitimately uses.
    foreach (['id', 'email', 'type', 'name', 'country', 'avatar', 'created_at', 'updated_at'] as $key) {
        $value = $u[$key] ?? null;
        $out[$key] = (is_scalar($value) || $value === null) ? $value : null;
    }

    // Owner-scoped employer message centre / ATS pipeline.
    foreach (['messages', 'pipeline'] as $key) {
        $value = $u[$key] ?? [];
        if (is_string($value) && $value !== '') {
            $decoded = json_decode($value, true);
            $value = is_array($decoded) ? $decoded : [];
        }
        $out[$key] = is_array($value) ? $value : [];
    }

    $out['profile_complete'] = (bool)($u['profile_complete'] ?? false);

    return $out;
}

function jcj_user_shape(array $u): array
{
    // Session/sign-in shape is also derived from the public allowlist.
    $safe = jcj_public_user($u);
    return [
        'id'       => $safe['id'],
        'email'    => $safe['email'],
        'avatar'   => $safe['avatar'],
        'user_metadata' => [
            'type'    => $safe['type'],
            'name'    => $safe['name'],
            'country' => $safe['country'],
        ],
    ];
}

function jcj_session_shape(?array $u): ?array
{
    if (!$u) {
        return null;
    }
    return ['user' => jcj_user_shape($u)];
}

function jcj_require_user(): array
{
    $u = jcj_session_user();
    if (!$u) {
        jcj_fail('Authentication required. Please log in.', 401, 'not_authenticated');
    }
    return $u;
}

function jcj_is_admin(): bool
{
    jcj_start_session();
    jcj_session_check();
    return !empty($_SESSION['jcj_admin']);
}

function jcj_require_admin(): void
{
    jcj_start_session();
    jcj_session_check();
    if (empty($_SESSION['jcj_admin'])) {
        jcj_fail('Admin access required.', 403, 'admin_required');
    }
}

/**
 * Resolve the origin of a browser request. Origin is preferred; Referer is a
 * fallback for older clients. An empty value means a non-browser caller (CLI,
 * server-to-server), where the CSRF token remains the actual gate.
 */
function jcj_request_origin(): string
{
    $origin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
    if ($origin !== '' && strcasecmp($origin, 'null') !== 0) {
        return rtrim($origin, '/');
    }
    $referer = trim((string)($_SERVER['HTTP_REFERER'] ?? ''));
    if ($referer === '') {
        return '';
    }
    $parts = parse_url($referer);
    if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) {
        return '';
    }
    $scheme = strtolower((string)$parts['scheme']);
    if (!in_array($scheme, ['http', 'https'], true)) {
        return '';
    }
    $port = isset($parts['port']) ? ':' . (int)$parts['port'] : '';
    return $scheme . '://' . (string)$parts['host'] . $port;
}

/** Only configured production origins and the current same-origin host may write. */
function jcj_origin_allowed(string $origin): bool
{
    if ($origin === '') {
        return true;
    }
    $allowed = jcj_config()['app']['allowed_origins'] ?? [];
    if (!is_array($allowed)) {
        $allowed = [];
    }
    foreach ($allowed as $entry) {
        if (is_string($entry) && rtrim($entry, '/') === $origin) {
            return true;
        }
    }
    $host = trim((string)($_SERVER['HTTP_HOST'] ?? ''));
    if ($host === '') {
        return false;
    }
    $self = (jcj_request_is_https() ? 'https' : 'http') . '://' . $host;
    return $self === $origin;
}

/** CORS: same-origin always allowed; extra origins opt in via config. */
function jcj_cors(): void
{
    $origin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
    if ($origin !== '' && jcj_origin_allowed(rtrim($origin, '/'))) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Vary: Origin');
        header('Access-Control-Allow-Credentials: true');
        header('Access-Control-Allow-Headers: X-Requested-With, Content-Type, X-CSRF-Token');
        header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    }
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') {
        http_response_code(204);
        exit;
    }
}

function jcj_random_id(int $bytes = 16): string
{
    return bin2hex(random_bytes($bytes));
}

/**
 * Read a jc_settings value (JSON-decoded). Returns $default when the key is
 * missing or the settings table is unavailable.
 */
function jcj_setting_get(string $key, $default = null)
{
    try {
        $stmt = jcj_db()->prepare('SELECT `value` FROM jc_settings WHERE `key` = ? LIMIT 1');
        $stmt->execute([$key]);
        $row = $stmt->fetch();
        if (!$row) {
            return $default;
        }
        $raw = $row['value'] ?? null;
        if (!is_string($raw) || $raw === '') {
            return $default;
        }
        $decoded = json_decode($raw, true);
        return $decoded === null ? $default : $decoded;
    } catch (Throwable $ex) {
        jcj_log_exception('setting read failed (' . $key . ')', $ex);
        return $default;
    }
}

/** Current employer unlock price in NGN (server-side source of truth). */
function jcj_unlock_price_ngn(): float
{
    $value = jcj_setting_get('unlock_price_ngn', 100);
    if (is_array($value)) {
        $value = $value['amount'] ?? 100;
    }
    $price = (float)$value;
    return $price > 0 ? round($price, 2) : 100.0;
}

/**
 * Persist one notification for a recipient. Notifications are stored in the
 * database so every role can read them later. Failures never break the
 * calling business action (payment verification, signup, ...).
 *
 * @param string      $recipientId   jc_users.id or 'admin'
 * @param string      $recipientType employee | employer | admin
 */
function jcj_notify(
    string $recipientId,
    string $recipientType,
    string $title,
    string $body,
    string $type = 'system',
    ?string $batchId = null,
    ?string $link = null,
    ?string $createdBy = null,
    string $audience = 'user'
): ?string {
    $title = trim($title);
    if ($recipientId === '' || $title === '') {
        return null;
    }
    try {
        $id = 'ntf_' . jcj_random_id(8);
        $stmt = jcj_db()->prepare(
            'INSERT INTO jc_notifications
               (id, batch_id, recipient_id, recipient_type, audience, title, body, type, link, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $id,
            $batchId,
            $recipientId,
            in_array($recipientType, ['employee', 'employer', 'admin'], true) ? $recipientType : 'employee',
            $audience,
            substr($title, 0, 255),
            $body !== '' ? $body : null,
            $type,
            $link !== '' ? $link : null,
            $createdBy,
        ]);
        return $id;
    } catch (Throwable $ex) {
        jcj_log_exception('notification insert failed', $ex);
        return null;
    }
}

/* JSON + numeric columns decoded per table. */
$GLOBALS['jcj_json_columns'] = [
    'jc_users'     => ['messages', 'pipeline'],
    'jc_employees' => ['skills', 'extra'],
    'jc_payments'  => ['candidate_ids'],
    'jc_unlocks'   => ['skills'],
    'jc_settings'  => ['value'],
];

function jcj_decode_rows(array $rows, string $table): array
{
    if (!$rows) {
        return $rows;
    }
    $jsonCols = $GLOBALS['jcj_json_columns'][$table] ?? [];
    $floatCols = ['age', 'experience_years', 'salary_min', 'amount_ngn', 'amount_usd'];
    $intCols = ['amount_kobo', 'likes', 'stars'];
    $boolCols = ['profile_complete', 'id_verified'];
    foreach ($rows as &$row) {
        foreach ($jsonCols as $col) {
            $row[$col] = isset($row[$col]) && is_string($row[$col]) && $row[$col] !== ''
                ? (json_decode($row[$col], true) ?? [])
                : [];
        }
        foreach ($floatCols as $col) {
            if (array_key_exists($col, $row) && $row[$col] !== null && $row[$col] !== '') {
                $row[$col] = (float)$row[$col];
            }
        }
        foreach ($intCols as $col) {
            if (array_key_exists($col, $row) && $row[$col] !== null && $row[$col] !== '') {
                $row[$col] = (int)$row[$col];
            }
        }
        foreach ($boolCols as $col) {
            if (array_key_exists($col, $row)) {
                $row[$col] = (bool)$row[$col];
            }
        }
    }
    return $rows;
}

/**
 * FIX 5 — neutralise untrusted content before it is stored.
 *
 * Strips HTML tags and control characters, normalises whitespace and caps the
 * length. Existing rows are never rewritten; this applies only to new writes,
 * so historical content is preserved. The browser still uses escapeHtml()
 * when rendering, giving defence in depth against stored XSS.
 */
function jcj_clean_text($value, int $max = 255, bool $keepNewlines = false): string
{
    if (is_array($value) || is_object($value)) {
        return '';
    }
    $s = $value === null ? '' : (string)$value;
    $s = str_replace(["\0", "\x0B", "\x0C"], '', $s);
    $s = preg_replace('/[\x00-\x08\x0E-\x1F\x7F]/u', '', $s) ?? '';
    $s = strip_tags($s);
    $s = $keepNewlines ? preg_replace('/\R{3,}/u', "\n\n", $s) ?? '' : preg_replace('/\s+/u', ' ', $s) ?? '';
    $s = trim($s);
    if (function_exists('mb_substr')) {
        return mb_substr($s, 0, $max);
    }
    return substr($s, 0, $max);
}

/** Recursively clean JSON-shaped user content (messages, pipeline, skills…). */
function jcj_clean_structured($value, int $maxItems = 200, int $depth = 0): array
{
    if (!is_array($value) || $depth > 4) {
        return [];
    }
    $out = [];
    $i = 0;
    foreach ($value as $k => $v) {
        if ($i++ >= $maxItems) {
            break;
        }
        $key = is_int($k) ? $k : jcj_clean_text($k, 64);
        if (is_array($v)) {
            $out[$key] = jcj_clean_structured($v, $maxItems, $depth + 1);
        } elseif (is_bool($v) || is_int($v) || is_float($v) || $v === null) {
            $out[$key] = $v;
        } else {
            $out[$key] = jcj_clean_text($v, 2000, true);
        }
    }
    return $out;
}

/**
 * Author/display identity for community content — always session-derived.
 * Browser-supplied author names and role labels are deliberately ignored.
 */
function jcj_session_identity(array $u): array
{
    $name = jcj_clean_text($u['name'] ?? '', 80);
    if ($name === '') {
        $name = 'Member';
    }
    $type = (string)($u['type'] ?? '') === 'employer' ? 'employer' : 'employee';
    return [
        'id'   => (string)$u['id'],
        'name' => $name,
        'type' => $type,
        'role' => $type === 'employer' ? 'Employer' : 'Employee',
    ];
}

/* Ownership for community content lives in its own table so existing
   blog/rating rows are never altered and no ALTER TABLE is required. */

function jcj_content_owner_get(string $type, string $id): ?string
{
    if ($id === '' || !in_array($type, ['blog', 'rating'], true)) {
        return null;
    }
    try {
        $stmt = jcj_db()->prepare(
            'SELECT owner_id FROM jc_content_owners WHERE content_type = ? AND content_id = ? LIMIT 1'
        );
        $stmt->execute([$type, $id]);
        $owner = $stmt->fetchColumn();
        return $owner === false ? null : (string)$owner;
    } catch (Throwable $ex) {
        // Older installs without the ownership table: treat as legacy content.
        return null;
    }
}

function jcj_content_owner_set(string $type, string $id, string $ownerId): void
{
    if ($id === '' || $ownerId === '' || !in_array($type, ['blog', 'rating'], true)) {
        return;
    }
    try {
        jcj_db()->prepare(
            'INSERT INTO jc_content_owners (content_type, content_id, owner_id)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id)'
        )->execute([$type, $id, $ownerId]);
    } catch (Throwable $ex) {
        // Ownership is best-effort on installs that predate the table;
        // updates/deletes of such rows remain admin-only.
    }
}

function jcj_content_owner_delete(string $type, string $id): void
{
    if ($id === '' || !in_array($type, ['blog', 'rating'], true)) {
        return;
    }
    try {
        jcj_db()->prepare('DELETE FROM jc_content_owners WHERE content_type = ? AND content_id = ?')
            ->execute([$type, $id]);
    } catch (Throwable $ex) {
        // Nothing to do if the table is unavailable.
    }
}