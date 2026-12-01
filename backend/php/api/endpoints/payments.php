<?php
/**
 * Payment (jc_payments) endpoints + the Paystack verification flow
 * that also delivers candidate credentials.
 *
 * Security rules:
 *   - Every action is scoped to the authenticated employer's own rows.
 *   - `payments.verify` is the ONLY thing that flips a payment to
 *     "confirmed" and writes jc_unlocks. It verifies the reference
 *     against Paystack using the server-side secret key first.
 *   - There is deliberately NO browser endpoint for "confirmPayment" or
 *     "writeUnlock" — a client can never mark an order paid by itself.
 */

const JCJ_PAYMENT_INPUT = [
    'employer_email', 'candidate_ids', 'method', 'status',
    'currency', 'amount_ngn', 'amount_usd', 'amount_kobo', 'amount_label',
];

/**
 * Pay references are always server-generated. The browser never supplies one,
 * so a client cannot reuse, guess, or point a paid transaction at another order.
 */
function jcj_generate_payment_reference($db): string
{
    for ($i = 0; $i < 5; $i++) {
        $ref = 'JCJ_' . bin2hex(random_bytes(16));
        $stmt = $db->prepare('SELECT id FROM jc_payments WHERE ref = ? LIMIT 1');
        $stmt->execute([$ref]);
        if (!$stmt->fetchColumn()) {
            return $ref;
        }
    }
    throw new RuntimeException('Unable to allocate a unique payment reference.');
}

/** Currencies this application is configured to accept for Paystack charges. */
function jcj_supported_payment_currencies(): array
{
    $raw = jcj_config()['payments']['supported_currencies'] ?? ['NGN'];
    if (!is_array($raw) || !$raw) {
        return ['NGN'];
    }
    $out = [];
    foreach ($raw as $code) {
        $code = strtoupper(trim((string)$code));
        if (preg_match('/^[A-Z]{3}$/', $code)) {
            $out[] = $code;
        }
    }
    return $out ? array_values(array_unique($out)) : ['NGN'];
}

function jcj_fetch_payment(string $id): ?array
{
    $stmt = jcj_db()->prepare('SELECT * FROM jc_payments WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $raw = $stmt->fetch();
    return $raw ? jcj_decode_rows([$raw], 'jc_payments')[0] : null;
}

function h_payments_create(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    $p = isset($b['payment']) && is_array($b['payment']) ? $b['payment'] : $b;
    if (!is_array($p)) {
        jcj_fail('Missing payment payload.', 422, 'bad_payment');
    }

    $id = substr(trim((string)($p['id'] ?? '')), 0, 64);
    if ($id === '' || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id)) {
        $id = 'pay' . round(microtime(true) * 1000);
    }
    $db = jcj_db();

    $existing = jcj_fetch_payment($id);
    if ($existing) {
        if ((string)$existing['employer_id'] !== (string)$u['id']) {
            jcj_fail('Payment not found.', 404, 'payment_not_found');
        }
        if (in_array($existing['status'], ['confirmed', 'refunded'], true)) {
            jcj_ok(['payment' => $existing]); // never downgrade a settled order
            return;
        }
    }

    try {
        $serverRef = jcj_generate_payment_reference($db);
    } catch (Throwable $ex) {
        error_log('[jobcityjob] payment reference allocation failed.');
        jcj_fail('Could not prepare a secure payment. Please try again.', 500, 'payment_setup_failed');
    }

    $data = [];
    foreach (JCJ_PAYMENT_INPUT as $col) {
        if (!array_key_exists($col, $p)) {
            continue;
        }
        $v = $p[$col];
        if ($col === 'candidate_ids') {
            $v = is_array($v) ? array_values(array_map('strval', $v)) : [];
            // Hard cap: prevents a single order from carrying an unbounded list
            // (DB/CPU abuse) and keeps the unlock loop bounded.
            $v = array_slice($v, 0, 100);
        } elseif ($col === 'method') {
            $v = substr(trim((string)$v), 0, 40);
        }
        $data[$col] = $v;
    }
    if (empty($data['status'])) {
        $data['status'] = 'pending';
    }

    if ($existing) {
        // Prices are snapshotted by the server when an order is created. Never
        // let a client rewrite the financial fields of an existing order: that
        // would allow a tampered checkout amount to pass verification.
        unset($data['amount_ngn'], $data['amount_kobo'], $data['amount_usd'], $data['currency'], $data['amount_label']);
        // Each checkout attempt gets a fresh server-generated reference.
        $data['ref'] = $serverRef;
        $fields = [];
        $params = [];
        foreach ($data as $col => $v) {
            if ($col === 'status') {
                // A retry may move a failed/pending order back to pending, but
                // a settled order can never be downgraded.
                $oldStatus = (string)($existing['status'] ?? '');
                $newStatus = (string)$v;
                if (in_array($oldStatus, ['confirmed', 'refunded'], true)) {
                    continue;
                }
                if (!in_array($newStatus, ['pending', 'pending_confirmation', 'pending_payment'], true)) {
                    continue;
                }
            }
            $fields[] = "`$col` = ?";
            $params[] = is_array($v) ? json_encode($v) : $v;
        }
        if ($fields) {
            $params[] = $existing['id'];
            $db->prepare('UPDATE jc_payments SET ' . implode(', ', $fields) . ' WHERE id = ?')->execute($params);
        }
        jcj_ok(['payment' => jcj_fetch_payment($existing['id'])]);
        return;
    }

    // Server-side pricing: the admin-controlled unlock price is the source of
    // truth for every NEW order, so a price change applies to future payments
    // even if the browser is holding an older value. New orders also always
    // start pending; only payments.verify can mark an order confirmed.
    $priceNgn = jcj_unlock_price_ngn();
    $data['status'] = 'pending';
    $data['amount_ngn'] = $priceNgn;
    $data['amount_kobo'] = (int)round($priceNgn * 100);
    $data['currency'] = 'NGN';
    $data['amount_label'] = '₦' . number_format($priceNgn) . ' per job';
    $data['ref'] = $serverRef;

    $cols = ['id', 'employer_id'];
    $placeholders = ['?', '?'];
    $params = [$id, $u['id']];
    foreach ($data as $col => $v) {
        $cols[] = $col;
        $placeholders[] = '?';
        $params[] = is_array($v) ? json_encode($v) : $v;
    }
    $db->prepare('INSERT INTO jc_payments (`' . implode('`, `', $cols) . '`) VALUES (' . implode(', ', $placeholders) . ')')->execute($params);
    jcj_ok(['payment' => jcj_fetch_payment($id)]);
}

function h_payments_list(): void
{
    $u = jcj_require_user();
    $stmt = jcj_db()->prepare('SELECT * FROM jc_payments WHERE employer_id = ? ORDER BY created_at DESC');
    $stmt->execute([$u['id']]);
    jcj_ok(['payments' => jcj_decode_rows($stmt->fetchAll(), 'jc_payments')]);
}

function h_payments_pending(): void
{
    $u = jcj_require_user();
    $stmt = jcj_db()->prepare(
        "SELECT * FROM jc_payments WHERE employer_id = ? AND status = 'pending_confirmation' ORDER BY created_at DESC"
    );
    $stmt->execute([$u['id']]);
    jcj_ok(['payments' => jcj_decode_rows($stmt->fetchAll(), 'jc_payments')]);
}

function h_payments_get(): void
{
    $u = jcj_require_user();
    $id = (string)($_GET['id'] ?? '');
    $row = $id !== '' ? jcj_fetch_payment($id) : null;
    if (!$row || (string)$row['employer_id'] !== (string)$u['id']) {
        jcj_ok(['payment' => null]);
        return;
    }
    jcj_ok(['payment' => $row]);
}

/**
 * payments.verify — the ONLY path that confirms an order.
 * Mirrors the former Supabase Edge Function flow, fully server-side.
 */
function h_payments_verify(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    $reference = trim((string)($b['reference'] ?? ''));
    $orderId = trim((string)($b['orderId'] ?? ($b['paymentId'] ?? '')));

    if ($reference === '') {
        jcj_fail('Missing transaction reference.', 400, 'missing_reference');
    }
    if ($orderId === '') {
        jcj_fail('Missing order ID.', 400, 'missing_order_id');
    }

    $order = jcj_fetch_payment($orderId);
    if (!$order) {
        jcj_fail('Order not found.', 404, 'order_not_found');
    }
    if ((string)$order['employer_id'] !== (string)$u['id']) {
        jcj_fail('Order not found for this account.', 404, 'order_not_found');
    }

    // The order stores the server-generated reference. Only that exact
    // reference may confirm it, and it must exist before any Paystack call.
    $storedRef = trim((string)($order['ref'] ?? ''));
    if ($storedRef === '' || !hash_equals($storedRef, $reference)) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'reference_mismatch',
            'message' => 'This transaction does not match this order. Please reload the page and try again.',
        ], 200);
        return;
    }

    // 1) Verify with Paystack (secret stays on the server).
    try {
        $ps = jcj_paystack_verify($reference);
    } catch (Throwable $ex) {
        error_log('[jobcityjob] Paystack verification unavailable.');
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'verification_unavailable',
            'message' => 'Payment could not be verified right now. Please try again.',
        ], 503);
        return;
    }

    $psBody = is_array($ps['body'] ?? null) ? $ps['body'] : [];
    if (($ps['http'] ?? 0) < 200 || ($ps['http'] ?? 0) >= 300 || empty($psBody['status'])) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'invalid_transaction',
            'message' => 'This transaction could not be verified. Please try again.',
        ], 200);
        return;
    }

    $tx = is_array($psBody['data'] ?? null) ? $psBody['data'] : [];
    $txStatus = strtolower((string)($tx['status'] ?? ''));
    if ($txStatus !== 'success') {
        // Record the failure so it appears in the admin "failed payments" view;
        // the order can still be retried and confirmed later.
        try {
            jcj_db()->prepare(
                "UPDATE jc_payments SET status = 'failed' WHERE id = ? AND status NOT IN ('confirmed', 'refunded')"
            )->execute([$orderId]);
        } catch (Throwable $ex) {
            error_log('[jobcityjob] failed-payment status update failed.');
        }
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'payment_failed',
            'message' => 'This payment was not completed. Please try again.',
        ], 200);
        return;
    }

    // Paystack's response is authoritative for the transaction identity.
    $txReference = (string)($tx['reference'] ?? '');
    if ($txReference === '' || !hash_equals($storedRef, $txReference)) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'reference_mismatch',
            'message' => 'This transaction does not match this order. Please reload the page and try again.',
        ], 200);
        return;
    }

    $amountPaidMinor = (int)($tx['amount'] ?? 0);
    $currency = strtoupper((string)($tx['currency'] ?? ''));
    if (!in_array($currency, jcj_supported_payment_currencies(), true)) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'currency_mismatch',
            'message' => 'This currency is not supported for this order.',
        ], 200);
        return;
    }
    $orderCurrency = strtoupper((string)($order['currency'] ?? ''));
    if ($orderCurrency !== '' && !hash_equals($orderCurrency, $currency)) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'currency_mismatch',
            'message' => 'This currency does not match this order.',
        ], 200);
        return;
    }

    $paymentDate = !empty($tx['paid_at'])
        ? date('Y-m-d H:i:s', strtotime((string)$tx['paid_at']))
        : gmdate('Y-m-d H:i:s');

    // 2) Amount guard � the server snapshot is the only trusted amount.
    $expectedMinor = (int)($order['amount_kobo'] ?? 0);
    if ($expectedMinor <= 0) {
        $expectedMinor = (int)round((float)($order['amount_ngn'] ?? 0) * 100);
    }
    if ($expectedMinor <= 0 || $amountPaidMinor <= 0 || $expectedMinor !== $amountPaidMinor) {
        jcj_out([
            'ok' => false, 'verified' => false, 'code' => 'amount_mismatch',
            'message' => 'The paid amount does not match this order. Please contact support if you were charged.',
        ], 200);
        return;
    }

    // 3) Atomic idempotent claim + credential delivery in one transaction.
    $db = jcj_db();

    // A Paystack reference can pay for exactly one order, ever.
    try {
        $dupe = $db->prepare('SELECT id FROM jc_payments WHERE ref = ? AND id <> ? LIMIT 1');
        $dupe->execute([$reference, $orderId]);
        if ($dupe->fetchColumn()) {
            jcj_out([
                'ok' => false, 'verified' => false, 'code' => 'reference_used',
                'message' => 'This transaction has already been used for another order.',
            ], 200);
            return;
        }
    } catch (Throwable $ex) {
        error_log('[jobcityjob] duplicate-reference check failed.');
    }

    $db->beginTransaction();
    try {
        $stmt = $db->prepare(
            "UPDATE jc_payments
             SET status = 'confirmed', ref = ?, confirmed_at = ?, amount_kobo = ?, amount_ngn = ?, currency = ?
             WHERE id = ? AND status IN ('pending', 'pending_confirmation', 'pending_payment', 'failed')"
        );
        $amountNgn = $currency === 'NGN' ? round($amountPaidMinor / 100) : (float)($order['amount_ngn'] ?? 0);
        $stmt->execute([$reference, $paymentDate, $amountPaidMinor, $amountNgn, $currency, $orderId]);
        if ($stmt->rowCount() === 0) {
            $db->rollBack();
            jcj_out([
                'ok' => false, 'verified' => false, 'alreadyPaid' => true,
                'message' => 'This transaction has already been processed — contacts are in your Message Centre.',
            ], 200);
            return;
        }
        jcj_unlock_contacts($db, $order);
        $db->commit();
    } catch (Throwable $ex) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        error_log('[jobcityjob] payment verification database error.');
        jcj_out(['ok' => false, 'verified' => false, 'code' => 'server_error', 'message' => 'Verification failed on the server. Please try again or contact support.'], 500);
    }

    $label = ($currency === 'NGN' ? '₦' : $currency . ' ') . number_format($amountPaidMinor / 100, 2);

    // Persist notifications for all involved roles. Failures here never undo
    // a confirmed payment — the contacts are already delivered.
    try {
        $employerName = trim((string)($u['name'] ?? '')) !== '' ? $u['name'] : ($u['email'] ?? 'An employer');
        jcj_notify(
            (string)$u['id'],
            'employer',
            'Payment confirmed',
            'Your payment of ' . $label . ' was confirmed. Purchased candidate contacts are now available in your Message Centre.',
            'payment',
            null,
            '/',
            'system'
        );
        jcj_notify(
            'admin',
            'admin',
            'Payment received',
            $employerName . ' paid ' . $label . ' for candidate contact access.',
            'payment',
            null,
            '/desk',
            'system'
        );

        $candidateIds = $order['candidate_ids'] ?? [];
        if (is_array($candidateIds) && $candidateIds) {
            $empStmt = $db->prepare('SELECT user_id, full_name FROM jc_employees WHERE id = ? LIMIT 1');
            $seen = [];
            foreach ($candidateIds as $cid) {
                $empStmt->execute([(string)$cid]);
                $candidate = $empStmt->fetch();
                $candidateUser = (string)($candidate['user_id'] ?? '');
                if ($candidateUser === '' || isset($seen[$candidateUser])) {
                    continue;
                }
                $seen[$candidateUser] = true;
                jcj_notify(
                    $candidateUser,
                    'employee',
                    'An employer unlocked your profile',
                    $employerName . ' unlocked your contact details through Jobcityjob. Make sure your profile and contact information are current.',
                    'unlock',
                    null,
                    '/',
                    'system'
                );
            }
        }
    } catch (Throwable $ex) {
        error_log('[jobcityjob] payment notification delivery failed.');
    }

    jcj_out([
        'ok' => true, 'code' => 'success', 'verified' => true,
        'orderId' => $orderId,
        'reference' => (string)($tx['reference'] ?? $reference),
        'amountPaidMinor' => $amountPaidMinor,
        'amountPaid' => $amountPaidMinor / 100,
        'amountPaidLabel' => $label,
        'currency' => $currency,
        'paymentDate' => $paymentDate,
        'status' => 'confirmed',
    ]);
}

/**
 * Deliver purchased candidate credentials into the employer's
 * jc_users.messages + jc_users.pipeline and record each grant in
 * jc_unlocks. Runs only after verification has confirmed the order.
 */
function jcj_unlock_contacts(PDO $db, array $order): void
{
    $employerId = $order['employer_id'] ?? null;
    $candidateIds = $order['candidate_ids'] ?? [];
    if (!$employerId || !is_array($candidateIds) || !$candidateIds) {
        return;
    }

    $stmtE = $db->prepare('SELECT * FROM jc_users WHERE id = ? LIMIT 1');
    $stmtE->execute([$employerId]);
    $empRaw = $stmtE->fetch();
    if (!$empRaw) {
        return;
    }
    $empRow = jcj_decode_rows([$empRaw], 'jc_users')[0];
    $messages = is_array($empRow['messages'] ?? null) ? $empRow['messages'] : [];
    $pipeline = is_array($empRow['pipeline'] ?? null) ? $empRow['pipeline'] : [];

    $employees = jcj_decode_rows($db->query('SELECT * FROM jc_employees')->fetchAll(), 'jc_employees');
    $changed = false;
    $now = gmdate('Y-m-d H:i:s');
    $nowIso = gmdate('c');

    $insU = $db->prepare(
        'INSERT IGNORE INTO jc_unlocks
         (id, payment_id, employer_id, candidate_id, method, source, amount_ngn, amount_usd,
          candidate_name, phone, whatsapp, email, job_title, city, country, education,
          experience_years, skills, resume_text, unlocked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );

    foreach ($candidateIds as $cidRaw) {
        $cid = (string)$cidRaw;
        $emp = null;
        foreach ($employees as $e) {
            if ((string)$e['id'] === $cid) {
                $emp = $e;
                break;
            }
        }
        if (!$emp) {
            continue;
        }
        $changed = true;

        $wa = $emp['whatsapp'] ?: ($emp['phone'] ?: '');
        $contact = [
            'candidateId'   => $cid,
            'candidateName' => $emp['full_name'],
            'phone'         => $emp['phone'],
            'whatsapp'      => $wa,
            'email'         => $emp['email'],
            'jobTitle'      => $emp['job_title'],
            'city'          => $emp['city'],
            'country'       => $emp['country_name'] ?: $emp['country'],
            'education'     => $emp['education'],
            'experienceYears' => $emp['experience_years'],
            'skills'        => $emp['skills'],
            'industry'      => $emp['industry'] ?: ($emp['job_category'] ?: $emp['job_title']),
            'resumeText'    => $emp['resume_text'] ?: ($emp['summary'] ?: ''),
            'matchScore'    => null,
            'at'            => $nowIso,
        ];

        $hasMsg = false;
        foreach ($messages as $m) {
            if (isset($m['candidateId']) && (string)$m['candidateId'] === $cid) {
                $hasMsg = true;
                break;
            }
        }
        if (!$hasMsg) {
            array_unshift($messages, $contact);
        }

        $hasPipe = false;
        foreach ($pipeline as $p) {
            if (isset($p['candidateId']) && (string)$p['candidateId'] === $cid) {
                $hasPipe = true;
                break;
            }
        }
        if (!$hasPipe) {
            array_unshift($pipeline, array_merge($contact, [
                'stage' => 'new',
                'notes' => '',
                'history' => [['stage' => 'new', 'at' => $nowIso]],
            ]));
        }

        $unlockId = 'unl_' . ($order['id'] ?? 'pay') . '_' . $cid;
        $insU->execute([
            $unlockId,
            $order['id'] ?? null,
            (string)$employerId,
            $cid,
            $order['method'] ?? 'paystack',
            'edge',
            isset($order['amount_ngn']) ? (float)$order['amount_ngn'] : null,
            isset($order['amount_usd']) ? (float)$order['amount_usd'] : null,
            $emp['full_name'],
            $emp['phone'],
            $wa,
            $emp['email'],
            $emp['job_title'],
            $emp['city'],
            $emp['country_name'] ?: $emp['country'],
            $emp['education'],
            $emp['experience_years'] !== null ? (float)$emp['experience_years'] : null,
            is_array($emp['skills']) ? json_encode($emp['skills']) : null,
            $emp['resume_text'] ?: ($emp['summary'] ?: null),
            $now,
        ]);
    }

    if ($changed) {
        $upd = $db->prepare('UPDATE jc_users SET messages = ?, pipeline = ? WHERE id = ?');
        $upd->execute([json_encode($messages), json_encode($pipeline), $employerId]);
    }
}
