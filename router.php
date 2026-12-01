<?php
/**
 * Jobcityjob — router for PHP's built-in development server.
 *
 * Usage (from the project root):
 *     php -S 127.0.0.1:8000 router.php
 *
 * PHP's built-in server does not process .htaccess, so this file performs the
 * same two jobs for local development:
 *   1. Map the stable browser URL /api/index.php to the moved controller at
 *      backend/php/api/index.php.
 *   2. Serve only the generated public/ tree, with an SPA fallback.
 *
 * Apache, Vercel and Netlify keep their own root configs; this router does not
 * change them and is not used in production.
 */

$root = __DIR__;
$path = rawurldecode((string)(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/'));
if ($path === '') {
    $path = '/';
}

function jcj_builtin_csp(string $root): string
{
    $raw = @file_get_contents($root . '/vercel.json');
    $cfg = is_string($raw) ? json_decode($raw, true) : null;
    if (is_array($cfg)) {
        foreach (($cfg['headers'] ?? []) as $group) {
            foreach (($group['headers'] ?? []) as $header) {
                if (($header['key'] ?? '') === 'Content-Security-Policy') {
                    return (string)$header['value'];
                }
            }
        }
    }
    return "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://js.paystack.co";
}

function jcj_builtin_static_headers(string $root): void
{
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    header('Strict-Transport-Security: max-age=31536000; includeSubDomains');
    header('Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()');
    header('Content-Security-Policy: ' . jcj_builtin_csp($root));
}

function jcj_builtin_serve(string $file, string $root): void
{
    jcj_builtin_static_headers($root);

    $types = [
        'html' => 'text/html; charset=utf-8',
        'css'  => 'text/css; charset=utf-8',
        'js'   => 'text/javascript; charset=utf-8',
        'json' => 'application/json; charset=utf-8',
        'xml'  => 'application/xml; charset=utf-8',
        'txt'  => 'text/plain; charset=utf-8',
        'png'  => 'image/png',
        'jpg'  => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'gif'  => 'image/gif',
        'webp' => 'image/webp',
        'svg'  => 'image/svg+xml',
        'mp3'  => 'audio/mpeg',
        'woff' => 'font/woff',
        'woff2'=> 'font/woff2',
    ];

    $ext = strtolower((string)pathinfo($file, PATHINFO_EXTENSION));
    $type = $types[$ext] ?? (basename($file) === '_redirects' ? 'text/plain; charset=utf-8' : 'application/octet-stream');
    header('Content-Type: ' . $type);
    header('Content-Length: ' . (string)filesize($file));

    if (strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET')) !== 'HEAD') {
        readfile($file);
    }
}

function jcj_builtin_json_404(): void
{
    http_response_code(404);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    echo json_encode(['ok' => false, 'message' => 'Not found.', 'code' => 'not_found']);
}

// 1. Stable API URL -> moved front controller. Also allow the direct path,
//    but never any other file under backend/ (config, endpoints, lib, install).
if ($path === '/api/index.php' || $path === '/backend/php/api/index.php') {
    require $root . '/backend/php/api/index.php';
    return true;
}
if (str_starts_with($path, '/api/')) {
    jcj_builtin_json_404();
    return true;
}

// 2. Private source trees and dotfiles are never served by the dev server.
if (preg_match('#^/(backend|frontend|database|docs|deployment|scripts|server)(/|$)#i', $path)
    || preg_match('#/\.#', $path)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Forbidden\n";
    return true;
}

// 3. Static files come only from the generated public/ tree.
$relative = ltrim($path, '/');
if ($relative === '') {
    $relative = 'index.html';
}
if (str_ends_with($relative, '/')) {
    $relative .= 'index.html';
}
if ($relative === 'desk') {
    $relative = 'desk/index.html';
}

$publicRoot = realpath($root . '/public');
$candidate = realpath($root . '/public/' . str_replace('/', DIRECTORY_SEPARATOR, $relative));
if ($publicRoot !== false && $candidate !== false
    && ($candidate === $publicRoot || str_starts_with($candidate, $publicRoot . DIRECTORY_SEPARATOR))
    && is_file($candidate)) {
    jcj_builtin_serve($candidate, $root);
    return true;
}

// 4. Missing real files should 404, not fall back to the SPA.
if (pathinfo($relative, PATHINFO_EXTENSION) !== '') {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Not found\n";
    return true;
}

// 5. SPA fallback for client-side routes such as /desk or /#desk.
if (in_array(strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET')), ['GET', 'HEAD'], true)) {
    $fallback = realpath($root . '/public/index.html');
    if ($fallback !== false && is_file($fallback)) {
        jcj_builtin_serve($fallback, $root);
        return true;
    }
}

http_response_code(404);
header('Content-Type: text/plain; charset=utf-8');
echo "Not found\n";
return true;
