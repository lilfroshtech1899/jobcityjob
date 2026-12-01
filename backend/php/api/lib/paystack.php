<?php
/**
 * Jobcityjob API � Paystack server-side verification.
 * The secret key is read from backend/php/config/config.php and NEVER leaves the server.
 * Transport details stay on the server; callers receive only generic errors.
 */

/**
 * @throws RuntimeException with a client-safe message on failure.
 */
function jcj_paystack_verify(string $reference): array
{
    $secret = (string)(jcj_config()['paystack']['secret_key'] ?? '');
    if ($secret === '') {
        error_log('[jobcityjob] Paystack secret key is not configured.');
        throw new RuntimeException('Paystack verification is temporarily unavailable.');
    }

    $url = 'https://api.paystack.co/transaction/verify/' . rawurlencode($reference);
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $secret, 'Content-Type: application/json'],
        CURLOPT_TIMEOUT => 30,
        CURLOPT_CONNECTTIMEOUT => 10,
    ]);
    $raw = curl_exec($ch);
    $errno = (int)curl_errno($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);

    if ($raw === false || $raw === null) {
        // Log only an error number � never the key, URL contents, or response body.
        error_log('[jobcityjob] Paystack transport failure (curl errno ' . $errno . ').');
        throw new RuntimeException('Paystack verification is temporarily unavailable.');
    }

    $json = json_decode((string)$raw, true);
    return [
        'http' => $code,
        'body' => is_array($json) ? $json : [],
    ];
}