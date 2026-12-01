<?php
/**
 * Jobcityjob — database installer (CLI only).
 * ============================================
 *
 * WHAT THIS DOES
 *   * Reads DB credentials from backend/php/config/config.php (server-side only; the browser
 *     never loads this file).
 *   * Connects to MySQL, creates the configured database if it does not exist.
 *   * Applies database/schema.sql — every statement is
 *     CREATE TABLE IF NOT EXISTS, so this is IDEMPOTENT and safe to re-run.
 *
 * WHAT THIS DOES *NOT* DO
 *   * No DROP, no TRUNCATE, no ALTER TABLE, no data deletion,
 *     no seeding of demo users, and it never touches Paystack.
 *   * It will not overwrite existing tables or drop existing data.
 *   * Admin login needs NO database row: auth.admin_login verifies the
 *     server-side admin password hash in backend/php/config/config.php.
 *     Nothing admin-related is seeded here.
 *
 * USAGE
 *   php backend/php/install/install.php            -> print help (safe, no DB writes)
 *   php backend/php/install/install.php --yes      -> create DB + apply schema (idempotent)
 *
 * SAFETY
 *   * Every DDL uses "IF NOT EXISTS" — re-runs are harmless.
 *   * There is NO drop/truncate/alter/delete anywhere in this script.
 *   * Nothing runs unless --yes is passed.
 */

// CLI-only: never expose the installer through the web server.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

// Keep fatal details out of stdout/stderr in every environment. The API uses
// a generic JSON 500 envelope; this CLI script uses equally generic messages.
error_reporting(E_ALL);
ini_set('display_errors', '0');

/* ---------- 1. Argument handling (help never needs DB config) ---------- */

$argv1 = $argv[1] ?? '';
if (in_array($argv1, ['-h', '--help', '--helpme', '-?'], true) || $argv1 === '') {
    fwrite(STDOUT, <<<TXT
Jobcityjob database installer

Usage:
  php backend/php/install/install.php           Show this help.
  php backend/php/install/install.php --yes     Create/verify the schema. Refuses to run otherwise.

This script will:
  1. Create/verify the database configured in backend/php/config/config.php.
  2. Apply database/schema.sql (all CREATE TABLE IF NOT EXISTS — idempotent).

It will NOT drop or modify existing tables, delete data, or seed any rows.
No Paystack or admin credentials are required or touched.

TXT
    );
    exit(0);
}

if ($argv1 !== '--yes') {
    fwrite(STDERR, "Unknown argument. Pass '--yes' to actually install, or nothing for help.\n");
    exit(2);
}

/* ---------- 2. Config ---------- */

$configFile = __DIR__ . '/../config/config.php';
if (!is_file($configFile)) {
    fwrite(STDERR, "Missing backend/php/config/config.php. Copy backend/php/config/config.example.php to backend/php/config/config.php and fill in the DB credentials first.\n");
    exit(1);
}

$cfg = (array)(require $configFile);
$dbCfg = (array)($cfg['db'] ?? []);

$host    = trim((string)($dbCfg['host'] ?? ''));
$dbname  = trim((string)($dbCfg['name'] ?? ''));
$user    = trim((string)($dbCfg['user'] ?? ''));
$pass    = (string)($dbCfg['pass'] ?? '');
$charset = trim((string)($dbCfg['charset'] ?? 'utf8mb4'));

if ($host === '' || $dbname === '' || $user === '') {
    fwrite(STDERR, "Database configuration is incomplete. Check the DB settings in backend/php/config/config.php.\n");
    exit(1);
}
if (!preg_match('/^[A-Za-z0-9_]+$/', $dbname) || !preg_match('/^[A-Za-z0-9_]+$/', $charset)) {
    fwrite(STDERR, "Database configuration is invalid. Check the DB settings in backend/php/config/config.php.\n");
    exit(1);
}

/* ---------- 3. Connect (server, no DB selected yet) ---------- */

$serverDsn = "mysql:host={$host};charset={$charset}";
try {
    $pdo = new PDO($serverDsn, $user, $pass, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
} catch (PDOException $e) {
    fwrite(STDERR, "Cannot connect to MySQL with the configured settings. Check backend/php/config/config.php and that the database server is running.\n");
    exit(1);
}
fwrite(STDOUT, "Connected to MySQL.\n");

/* ---------- 4. Create database if missing ---------- */

try {
    $pdo->prepare(
        'CREATE DATABASE IF NOT EXISTS `' . $dbname . '` ' .
        'CHARACTER SET ' . $charset . ' COLLATE utf8mb4_unicode_ci'
    )->execute();
    $pdo->exec('USE `' . $dbname . '`');
} catch (PDOException $e) {
    fwrite(STDERR, "Database setup failed. Check the DB settings in backend/php/config/config.php.\n");
    exit(1);
}
fwrite(STDOUT, "Database ready.\n");

/* ---------- 5. Apply schema.sql (idempotent) ---------- */

$schemaFile = dirname(__DIR__, 3) . '/database/schema.sql';
if (!is_file($schemaFile)) {
    fwrite(STDERR, "database/schema.sql is missing. Installation stopped.\n");
    exit(1);
}

$contents = @file_get_contents($schemaFile);
if (!is_string($contents) || $contents === '') {
    fwrite(STDERR, "database/schema.sql could not be read. Installation stopped.\n");
    exit(1);
}
/* Strip -- line comments (they may appear after a semicolon). */
$contents = preg_replace('/^--.*$/m', '', $contents);

/* Normalise statement terminators: MySQL supports ";" as delimiter. */
$statements = preg_split('/;\s*\R/', $contents);
foreach ($statements as $sql) {
    $sql = trim($sql);
    if ($sql === '') {
        continue;
    }
    try {
        $pdo->exec($sql);
    } catch (Throwable $e) {
        // Never echo the exception message or the SQL itself: either can reveal
        // schema details, internal paths or credentials.
        fwrite(STDERR, "Schema installation failed. Installation stopped.\n");
        exit(1);
    }
}
fwrite(STDOUT, "Schema applied.\n");

/* ---------- 6. Verify ---------- */

try {
    $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
} catch (Throwable $e) {
    fwrite(STDERR, "Schema verification failed. Installation stopped.\n");
    exit(1);
}
fwrite(STDOUT, "OK — database ready. Fill backend/php/config/config.php before deploying if you have not already, then serve the folder.\n");
exit(0);
