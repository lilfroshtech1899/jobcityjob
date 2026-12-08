<?php
/**
 * Jobcityjob API — configuration TEMPLATE
 * --------------------------------------
 * Copy this file to backend/php/config/config.php (it is git-ignored) and fill
 * in the values. The browser NEVER sees this file.
 *
 * Hard rules for this file:
 *   - MySQL host/user/password live ONLY here (server side).
 *   - PAYSTACK_SECRET_KEY lives ONLY here (server side).
 *   - The Paystack PUBLIC key may be embedded in frontend/js/config/runtime-config.js
 *     because it is public by design.
 */
return [
    'db' => [
        // Set these to the real values for your host. No database name, user
        // or host is assumed by the installer or the API.
        'host'    => 'your-mysql-host',     // e.g. 127.0.0.1 or a hosting-provided host
        'name'    => 'your_database_name',
        'user'    => 'your_database_user',  // use a dedicated least-privilege account
        'pass'    => '',
        'charset' => 'utf8mb4',
    ],

    'app' => [
        // Optional canonical URL, e.g. "https://jobcityjob.com" (informational).
        'base_url' => '',
        // Exact origins allowed to call the API with credentials (CORS).
        // Same-origin requests need no entry. In production, list only the
        // real front-end origin(s); never use a wildcard.
        // e.g. ['https://jobcityjob.com', 'http://localhost:5500'].
        'allowed_origins' => [],
        'session_name'    => 'jcj_sess',
        // Must stay false in production. API errors are deliberately generic.
        'debug'           => false,
        // Authenticated sessions expire after 30 minutes of inactivity or
        // 8 hours total, whichever comes first. Values are seconds.
        'session_idle_timeout'     => 1800,
        'session_absolute_timeout' => 28800,
        // Keep false for local HTTP development. Enable ONLY behind a known
        // reverse proxy/CDN, and list its exact REMOTE_ADDR below; forwarded
        // headers from any other peer are ignored.
        'trust_proxy'     => false,
        'trusted_proxies' => [],   // e.g. ['127.0.0.1', '10.0.0.5']
    ],

    'payments' => [
        // Paystack charges are accepted only in these ISO currency codes.
        'supported_currencies' => ['NGN'],
    ],

    'paystack' => [
        'public_key' => 'pk_live_REPLACE',   // public — used inline in the browser
        'secret_key' => '',                  // SERVER ONLY — never exposed to the browser
    ],

    'admin' => [
        // /desk password. Store ONLY a password_hash() value here, generated
        // locally with: php -r "echo password_hash('YOUR_PASSWORD', PASSWORD_DEFAULT);"
        // Leave empty only until you generate a hash; never store a plaintext
        // password here and never deploy with a predictable one.
        'password_hash' => '',
    ],
];