<?php
/**
 * Jobcityjob API — configuration loader + PDO connection.
 * Access is server-side only; config.php is never served to the browser.
 */

function jcj_config(): array
{
    static $cfg = null;
    if ($cfg !== null) {
        return $cfg;
    }
    $file = __DIR__ . '/../../config/config.php';
    if (!is_file($file)) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            'ok' => false,
            'message' => 'Server not configured: copy backend/php/config/config.example.php to backend/php/config/config.php and fill it in.',
        ]);
        exit;
    }
    $cfg = (array)(require $file);
    if (empty($cfg['db']) || !is_array($cfg['db'])) {
        $cfg['db'] = [];
    }
    return $cfg;
}

function jcj_db(): PDO
{
    static $pdo = null;
    if ($pdo !== null) {
        return $pdo;
    }
    $c = jcj_config()['db'];
    foreach (['host', 'name', 'user'] as $key) {
        if (!isset($c[$key]) || !is_string($c[$key]) || trim($c[$key]) === '') {
            throw new RuntimeException('Database configuration incomplete.');
        }
    }
    $host = trim((string)$c['host']);
    $name = trim((string)$c['name']);
    $charset = trim((string)($c['charset'] ?? 'utf8mb4')) ?: 'utf8mb4';
    $dsn = "mysql:host={$host};dbname={$name};charset={$charset}";
    try {
        $pdo = new PDO($dsn, trim((string)$c['user']), (string)($c['pass'] ?? ''), [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    } catch (PDOException $e) {
        // The native message includes the DSN and host. Log only a generic
        // signal; callers receive the standard JSON 500 envelope.
        error_log('[jobcityjob] database connection failed.');
        throw new RuntimeException('Database unavailable.');
    }
    return $pdo;
}