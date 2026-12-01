<?php
/**
 * Admin management endpoints (session-gated by auth.admin_login).
 *
 * These endpoints expose read-only lists for the /desk console plus the
 * notification broadcast actions. They never expose password hashes and
 * never add registration or payment approval — accounts and Paystack
 * payments remain fully automatic.
 */

/** Admin list shape: a subset of the central public user allowlist. */
function jcj_admin_user_shape(array $u): array
{
    $safe = jcj_public_user($u);
    return [
        'id'               => $safe['id'],
        'email'            => $safe['email'],
        'type'             => $safe['type'],
        'name'             => $safe['name'],
        'country'          => $safe['country'],
        'avatar'           => $safe['avatar'],
        'profile_complete' => $safe['profile_complete'],
        'created_at'       => $safe['created_at'],
        'updated_at'       => $safe['updated_at'],
    ];
}

/* ---------- Employers ---------- */

function h_admin_employers(): void
{
    jcj_require_admin();
    $db = jcj_db();
    $rows = $db->query(
        "SELECT u.*,
                (SELECT COUNT(*) FROM jc_payments p WHERE p.employer_id = u.id) AS payment_count,
                (SELECT COUNT(*) FROM jc_payments p WHERE p.employer_id = u.id AND p.status = 'confirmed') AS successful_payments,
                (SELECT COALESCE(SUM(p.amount_ngn), 0) FROM jc_payments p WHERE p.employer_id = u.id AND p.status = 'confirmed') AS total_spent,
                (SELECT COUNT(*) FROM jc_unlocks n WHERE n.employer_id = u.id) AS unlock_count,
                (SELECT COUNT(*) FROM jc_notifications n WHERE n.recipient_id = u.id AND n.is_read = 0) AS unread_notifications
         FROM jc_users u
         WHERE u.type = 'employer'
         ORDER BY u.created_at DESC"
    )->fetchAll();

    $decoded = jcj_decode_rows($rows, 'jc_users');
    $employers = [];
    foreach ($decoded as $u) {
        $row = jcj_admin_user_shape($u);
        $row['payment_count'] = (int)($u['payment_count'] ?? 0);
        $row['successful_payments'] = (int)($u['successful_payments'] ?? 0);
        $row['total_spent'] = (float)($u['total_spent'] ?? 0);
        $row['unlock_count'] = (int)($u['unlock_count'] ?? 0);
        $row['unread_notifications'] = (int)($u['unread_notifications'] ?? 0);
        $row['pipeline_count'] = is_array($u['pipeline'] ?? null) ? count($u['pipeline']) : 0;
        $row['messages_count'] = is_array($u['messages'] ?? null) ? count($u['messages']) : 0;
        $employers[] = $row;
    }
    jcj_ok(['employers' => $employers]);
}

/* ---------- Employees / job seekers ---------- */

function h_admin_employees(): void
{
    jcj_require_admin();
    $db = jcj_db();
    $rows = $db->query(
        "SELECT u.id AS account_id,
                u.email AS account_email,
                u.name AS account_name,
                u.country AS account_country,
                u.profile_complete AS account_profile_complete,
                u.created_at AS joined_at,
                u.updated_at AS account_updated_at,
                (SELECT COUNT(*) FROM jc_notifications n WHERE n.recipient_id = u.id AND n.is_read = 0) AS unread_notifications,
                e.*
         FROM jc_users u
         LEFT JOIN jc_employees e ON e.user_id = u.id
         WHERE u.type = 'employee'
         ORDER BY u.created_at DESC"
    )->fetchAll();

    $employees = [];
    foreach ($rows as $r) {
        $employeeId = $r['id'] ?? null;

        // jc_users account data always passes through the central allowlist.
        $safeAccount = jcj_public_user([
            'id'               => $r['account_id'] ?? null,
            'email'            => $r['account_email'] ?? null,
            'type'             => 'employee',
            'name'             => $r['account_name'] ?? null,
            'country'          => $r['account_country'] ?? null,
            'profile_complete' => $r['account_profile_complete'] ?? false,
            'created_at'       => $r['joined_at'] ?? null,
            'updated_at'       => $r['account_updated_at'] ?? null,
        ]);

        $profile = null;
        if ($employeeId) {
            $profile = jcj_decode_rows([[
                'skills'  => $r['skills'] ?? null,
                'extra'   => $r['extra'] ?? null,
            ]], 'jc_employees');
            $skills = $profile[0]['skills'] ?? [];
            $extra = $profile[0]['extra'] ?? [];
        } else {
            $skills = [];
            $extra = [];
        }

        $employees[] = [
            'account_id'       => $safeAccount['id'],
            'account_email'    => $safeAccount['email'],
            'account_name'     => $safeAccount['name'],
            'account_country'  => $safeAccount['country'],
            'profile_complete' => $safeAccount['profile_complete'],
            'joined_at'        => $safeAccount['created_at'],
            'unread_notifications' => (int)($r['unread_notifications'] ?? 0),
            'employee_id'      => $employeeId,
            'has_profile'      => (bool)$employeeId,
            'full_name'        => $r['full_name'] ?? null,
            'preferred_name'   => $r['preferred_name'] ?? null,
            'email'            => $r['email'] ?? $safeAccount['email'],
            'phone'            => $r['phone'] ?? null,
            'whatsapp'         => $r['whatsapp'] ?? null,
            'phone2'           => $r['phone2'] ?? null,
            'gender'           => $r['gender'] ?? null,
            'age'              => isset($r['age']) && $r['age'] !== null ? (float)$r['age'] : null,
            'dob'              => $r['dob'] ?? null,
            'marital'          => $r['marital'] ?? null,
            'nationality'      => $r['nationality'] ?? null,
            'country'          => $r['country'] ?? $safeAccount['country'],
            'country_code'     => $r['country_code'] ?? null,
            'city'             => $r['city'] ?? null,
            'state'            => $r['state'] ?? null,
            'address'          => $r['address'] ?? null,
            'postal'           => $r['postal'] ?? null,
            'education'        => $r['education'] ?? null,
            'field_of_study'   => $r['field_of_study'] ?? null,
            'institution'      => $r['institution'] ?? null,
            'grad_year'        => $r['grad_year'] ?? null,
            'certifications'   => $r['certifications'] ?? null,
            'job_title'        => $r['job_title'] ?? null,
            'industry'         => $r['industry'] ?? null,
            'job_category'     => $r['job_category'] ?? null,
            'experience_years' => isset($r['experience_years']) && $r['experience_years'] !== null ? (float)$r['experience_years'] : 0,
            'skills'           => is_array($skills) ? $skills : [],
            'extra'            => is_array($extra) ? $extra : [],
            'availability'     => $r['availability'] ?? null,
            'work_type'        => $r['work_type'] ?? null,
            'relocate'         => $r['relocate'] ?? null,
            'preferred_locations' => $r['preferred_locations'] ?? null,
            'salary_min'       => isset($r['salary_min']) && $r['salary_min'] !== null ? (float)$r['salary_min'] : null,
            'salary_currency'  => $r['salary_currency'] ?? 'NGN',
            'salary_period'    => $r['salary_period'] ?? null,
            'summary'          => $r['summary'] ?? null,
            'resume_text'      => $r['resume_text'] ?? null,
            'id_type'          => $r['id_type'] ?? null,
            'id_number'        => $r['id_number'] ?? null,
            'id_country'       => $r['id_country'] ?? null,
            'id_verified'      => (bool)($r['id_verified'] ?? false),
            'ref_name'         => $r['ref_name'] ?? null,
            'ref_relation'     => $r['ref_relation'] ?? null,
            'ref_phone'        => $r['ref_phone'] ?? null,
            'ref_email'        => $r['ref_email'] ?? null,
            'ref_org'          => $r['ref_org'] ?? null,
            'created_at'       => $r['created_at'] ?? $r['joined_at'] ?? null,
            'updated_at'       => $r['updated_at'] ?? null,
        ];
    }
    jcj_ok(['employees' => $employees]);
}

/* ---------- Payments & transactions ---------- */

function h_admin_payments(): void
{
    jcj_require_admin();
    $db = jcj_db();
    $filter = strtolower(trim((string)($_GET['status'] ?? 'all')));
    $where = '';
    $params = [];

    if ($filter === 'confirmed' || $filter === 'successful' || $filter === 'success') {
        $where = " WHERE p.status = 'confirmed'";
    } elseif ($filter === 'failed') {
        $where = " WHERE p.status IN ('failed', 'declined', 'cancelled', 'abandoned', 'reversed')";
    } elseif ($filter === 'pending') {
        $where = " WHERE p.status IN ('pending', 'pending_confirmation', 'pending_payment')";
    } elseif ($filter === 'refunded') {
        $where = " WHERE p.status = 'refunded'";
    }

    $stmt = $db->prepare(
        "SELECT p.*, u.name AS employer_name, u.email AS employer_account_email, u.country AS employer_country
         FROM jc_payments p
         LEFT JOIN jc_users u ON u.id = p.employer_id
         {$where}
         ORDER BY p.created_at DESC
         LIMIT 2000"
    );
    $stmt->execute($params);
    $rows = jcj_decode_rows($stmt->fetchAll(), 'jc_payments');

    $payments = [];
    foreach ($rows as $p) {
        $payments[] = [
            'id'             => $p['id'],
            'employer_id'    => $p['employer_id'],
            'employer_name'  => $p['employer_name'] ?? null,
            'employer_email' => $p['employer_email'] ?: ($p['employer_account_email'] ?? null),
            'employer_country' => $p['employer_country'] ?? null,
            'candidate_ids'  => is_array($p['candidate_ids'] ?? null) ? $p['candidate_ids'] : [],
            'method'         => $p['method'] ?? null,
            'status'         => $p['status'] ?? 'pending',
            'ref'            => $p['ref'] ?? null,
            'currency'       => $p['currency'] ?? 'NGN',
            'amount_ngn'     => isset($p['amount_ngn']) ? (float)$p['amount_ngn'] : null,
            'amount_usd'     => isset($p['amount_usd']) ? (float)$p['amount_usd'] : null,
            'amount_kobo'    => isset($p['amount_kobo']) ? (int)$p['amount_kobo'] : null,
            'amount_label'   => $p['amount_label'] ?? null,
            'confirmed_at'   => $p['confirmed_at'] ?? null,
            'created_at'     => $p['created_at'] ?? null,
        ];
    }

    // Status summary across every transaction (not just the active filter).
    $summary = [
        'all' => 0, 'confirmed' => 0, 'pending' => 0, 'failed' => 0, 'refunded' => 0,
        'total_ngn' => 0.0, 'confirmed_ngn' => 0.0,
    ];
    $agg = $db->query('SELECT status, COUNT(*) AS c, COALESCE(SUM(amount_ngn), 0) AS total FROM jc_payments GROUP BY status')->fetchAll();
    foreach ($agg as $a) {
        $status = (string)($a['status'] ?? '');
        $count = (int)($a['c'] ?? 0);
        $total = (float)($a['total'] ?? 0);
        $summary['all'] += $count;
        $summary['total_ngn'] += $total;
        if ($status === 'confirmed') {
            $summary['confirmed'] += $count;
            $summary['confirmed_ngn'] += $total;
        } elseif (in_array($status, ['failed', 'declined', 'cancelled', 'abandoned', 'reversed'], true)) {
            $summary['failed'] += $count;
        } elseif (in_array($status, ['pending', 'pending_confirmation', 'pending_payment'], true)) {
            $summary['pending'] += $count;
        } elseif ($status === 'refunded') {
            $summary['refunded'] += $count;
        }
    }

    jcj_ok([
        'payments' => $payments,
        'filter'   => $filter,
        'summary'  => $summary,
        'currency' => 'NGN',
    ]);
}
