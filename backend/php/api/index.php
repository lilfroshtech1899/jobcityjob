<?php
/**
 * Jobcityjob — PHP REST-style API front controller.
 *
 * This file lives at backend/php/api/index.php; Apache maps the stable public
 * URL /api/index.php to it. Every request uses an `r` action, e.g.
 *     POST /api/index.php?r=auth.signin   body: {"email":..., "password":...}
 *     GET  /api/index.php?r=employees.list
 *
 * Secrets (MySQL credentials, Paystack secret key) live only in
 * backend/php/config/config.php — never in the browser or frontend code.
 */

require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/helpers.php';
require __DIR__ . '/lib/paystack.php';
require __DIR__ . '/endpoints/auth.php';
require __DIR__ . '/endpoints/users.php';
require __DIR__ . '/endpoints/employees.php';
require __DIR__ . '/endpoints/payments.php';
require __DIR__ . '/endpoints/content.php';
require __DIR__ . '/endpoints/notifications.php';
require __DIR__ . '/endpoints/admin.php';

// Apply the same CSP audit policy to PHP/JSON responses as to static pages.
// Enforcing policy, applied to API/JSON responses as well as static pages.
$jcj_csp = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://js.paystack.co; style-src 'self' https://fonts.googleapis.com https://paystack.com https://*.paystack.com 'sha256-wpfNbTFg1zVt8rdm/3holLiDWGovbFak6qX9Bc0EKdo='; style-src-elem 'self' https://fonts.googleapis.com https://paystack.com https://*.paystack.com 'sha256-wpfNbTFg1zVt8rdm/3holLiDWGovbFak6qX9Bc0EKdo='; style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com https://paystack.com https://*.paystack.com data:; img-src 'self' data: blob: https://images.unsplash.com https://jobcityjob.com https://paystack.com https://*.paystack.com; media-src 'self' https://assets.mixkit.co; connect-src 'self' https://api.paystack.co https://*.paystack.co https://*.paystack.com https://open.er-api.com https://api.exchangerate-api.com; frame-src https://*.paystack.co https://*.paystack.com; worker-src 'self' blob:; manifest-src 'self'";
header('Content-Security-Policy: ' . $jcj_csp, true);

if (!function_exists('h_blog_list')) {
    // Keep PHP lint happy if any endpoint file failed to parse.
}

jcj_cors();
jcj_start_session();

// Last-resort handler: any uncaught Throwable after this point becomes a
// consistent JSON 500 envelope instead of PHP's HTML error page.
set_exception_handler('jcj_fatal');

// Incoming CSRF token, if the caller attached one (header or form field).
$GLOBALS['jcj_incoming_csrf'] =
    (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '') !== ''
        ? (string)$_SERVER['HTTP_X_CSRF_TOKEN']
        : (string)($_POST['csrf_token'] ?? '');

// FIX 6: method overrides are never accepted — a caller cannot disguise a
// write as a read (or vice versa) to skip CSRF or method checks.
$jcj_override = trim((string)($_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE'] ?? ''));
if ($jcj_override === '') {
    $jcj_override = trim((string)($_POST['_method'] ?? ''));
}
if ($jcj_override === '') {
    $jcj_override = trim((string)($_GET['_method'] ?? ''));
}
if ($jcj_override !== '') {
    jcj_fail('Method overrides are not permitted.', 400, 'method_override_not_allowed');
}

/**
 * Routes that may be called cross-origin-but-trusted (same-site assets) or are
 * read-only. Everything else — anything that mutates state or deals with money —
 * must carry a valid CSRF token (see jcj_require_csrf).
 */
$READ_ONLY_ROUTES = [
    'auth.session', 'auth.profile',
    'users.get', 'users.by_email',
    'employees.list', 'employees.get', 'employees.by_user',
    'payments.list', 'payments.pending', 'payments.get',
    'unlocks.list',
    'blog.list',
    'public.stats',
    'ratings.list',
    'email_events.list',
    'settings.get',
    'admin.stats',
    'admin.employers',
    'admin.employees',
    'admin.payments',
    'notifications.list',
    'notifications.unread',
    'admin.notifications.list',
    'admin.notifications.sent',
];

$routes = [
    // Auth
    'auth.signup'        => 'h_auth_signup',
    'auth.signin'        => 'h_auth_signin',
    'auth.signout'       => 'h_auth_signout',
    'auth.session'       => 'h_auth_session',
    'auth.profile'       => 'h_auth_profile',
    'auth.admin_login'   => 'h_auth_admin_login',
    'auth.admin_logout'  => 'h_auth_admin_logout',
    // Users
    'users.ensure'       => 'h_users_ensure',
    'profile.update'     => 'h_profile_update',
    'users.get'          => 'h_users_get',
    'users.by_email'     => 'h_users_by_email',
    // Employees
    'employees.list'     => 'h_employees_list',
    'employees.get'      => 'h_employees_get',
    'employees.by_user'  => 'h_employees_by_user',
    'employees.save'     => 'h_employees_save',
    // Payments
    'payments.create'    => 'h_payments_create',
    'payments.list'      => 'h_payments_list',
    'payments.pending'   => 'h_payments_pending',
    'payments.get'       => 'h_payments_get',
    'payments.verify'    => 'h_payments_verify',
    'unlocks.list'       => 'h_unlocks_list',
    // Content
    'public.stats'       => 'h_public_stats',
    'blog.list'          => 'h_blog_list',
    'blog.save'          => 'h_blog_save',
    'blog.delete'        => 'h_blog_delete',
    'blog.like'          => 'h_blog_like',
    'ratings.list'       => 'h_ratings_list',
    'ratings.save'       => 'h_ratings_save',
    'ratings.delete'     => 'h_ratings_delete',
    'email_events.record' => 'h_email_events_record',
    'email_events.list'  => 'h_email_events_list',
    'settings.get'       => 'h_settings_get',
    'settings.set'       => 'h_settings_set',
    // Admin
    'admin.stats'        => 'h_admin_stats',
    'admin.employers'    => 'h_admin_employers',
    'admin.employees'    => 'h_admin_employees',
    'admin.payments'     => 'h_admin_payments',
    // Notifications
    'notifications.list'   => 'h_notifications_list',
    'notifications.unread' => 'h_notifications_unread',
    'notifications.read'   => 'h_notifications_read',
    'admin.notifications.list'   => 'h_admin_notifications_list',
    'admin.notifications.read'   => 'h_admin_notifications_read',
    'admin.notifications.send'   => 'h_admin_notifications_send',
    'admin.notifications.sent'   => 'h_admin_notifications_sent',
];

$r = jcj_route();
if ($r === '' || !isset($routes[$r])) {
    jcj_fail('Unknown API action.', 404, 'not_found');
}

$jcj_readOnly = in_array($r, $READ_ONLY_ROUTES, true);
$jcj_method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$jcj_allowedMethods = $jcj_readOnly ? ['GET', 'HEAD'] : ['POST'];
if (!in_array($jcj_method, $jcj_allowedMethods, true)) {
    header('Allow: ' . implode(', ', $jcj_allowedMethods));
    jcj_fail('Method not allowed for this action.', 405, 'method_not_allowed');
}

if (!$jcj_readOnly) {
    // Defence in depth: CSRF is the primary gate; also refuse write requests
    // whose browser origin is neither configured nor the current site.
    if (!jcj_origin_allowed(jcj_request_origin())) {
        jcj_fail('Cross-origin request blocked.', 403, 'origin_not_allowed');
    }
    // Every state-changing endpoint must be CSRF-protected so a third-party
    // site can't forge requests against a logged-in Jobcityjob user.
    jcj_require_csrf();
}
jcj_rate_limit($r, 30, 60); // coarse per-route guard; tight buckets set inside endpoints

$routes[$r]();