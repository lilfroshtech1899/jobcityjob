<?php
/**
 * Notification endpoints.
 *
 * Every notification is a database row in jc_notifications, one per
 * recipient, so unread counts and read receipts are per user. Administrators
 * have their own inbox (recipient_id = "admin") for system events such as new
 * registrations and confirmed payments.
 */

const JCJ_NOTIFICATION_TYPES = ['system', 'announcement', 'account', 'payment', 'unlock', 'alert'];

function jcj_notification_shape(array $row): array
{
    return [
        'id'             => $row['id'],
        'batch_id'       => $row['batch_id'] ?? null,
        'title'          => $row['title'],
        'body'           => $row['body'] ?? '',
        'type'           => $row['type'] ?? 'system',
        'link'           => $row['link'] ?? null,
        'audience'       => $row['audience'] ?? 'user',
        'recipient_type' => $row['recipient_type'] ?? 'employee',
        'is_read'        => (bool)($row['is_read'] ?? false),
        'read_at'        => $row['read_at'] ?? null,
        'created_at'     => $row['created_at'] ?? null,
    ];
}

function jcj_notifications_for(string $recipientId, int $limit = 100): array
{
    $stmt = jcj_db()->prepare(
        'SELECT * FROM jc_notifications WHERE recipient_id = ? ORDER BY created_at DESC LIMIT ' . max(1, min(500, $limit))
    );
    $stmt->execute([$recipientId]);
    $rows = $stmt->fetchAll();
    return array_map('jcj_notification_shape', $rows);
}

function jcj_notifications_unread_count(string $recipientId): int
{
    $stmt = jcj_db()->prepare('SELECT COUNT(*) FROM jc_notifications WHERE recipient_id = ? AND is_read = 0');
    $stmt->execute([$recipientId]);
    return (int)$stmt->fetchColumn();
}

function jcj_notifications_mark_read(string $recipientId, string $id = ''): int
{
    if ($id !== '') {
        $stmt = jcj_db()->prepare(
            'UPDATE jc_notifications SET is_read = 1, read_at = NOW()
             WHERE id = ? AND recipient_id = ? AND is_read = 0'
        );
        $stmt->execute([$id, $recipientId]);
        return $stmt->rowCount();
    }
    $stmt = jcj_db()->prepare(
        'UPDATE jc_notifications SET is_read = 1, read_at = NOW()
         WHERE recipient_id = ? AND is_read = 0'
    );
    $stmt->execute([$recipientId]);
    return $stmt->rowCount();
}

/* ---------- Signed-in employer / employee inbox ---------- */

function h_notifications_list(): void
{
    $u = jcj_require_user();
    $id = (string)$u['id'];
    jcj_ok([
        'notifications' => jcj_notifications_for($id),
        'unread'        => jcj_notifications_unread_count($id),
    ]);
}

function h_notifications_unread(): void
{
    $u = jcj_require_user();
    jcj_ok(['unread' => jcj_notifications_unread_count((string)$u['id'])]);
}

function h_notifications_read(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    $id = substr(trim((string)($b['id'] ?? '')), 0, 64);
    $all = !empty($b['all']);
    $changed = jcj_notifications_mark_read((string)$u['id'], $all ? '' : $id);
    jcj_ok([
        'changed' => $changed,
        'unread'  => jcj_notifications_unread_count((string)$u['id']),
    ]);
}

/* ---------- Admin inbox ---------- */

function h_admin_notifications_list(): void
{
    jcj_require_admin();
    jcj_ok([
        'notifications' => jcj_notifications_for('admin'),
        'unread'        => jcj_notifications_unread_count('admin'),
    ]);
}

function h_admin_notifications_read(): void
{
    jcj_require_admin();
    $b = jcj_json_input();
    $id = substr(trim((string)($b['id'] ?? '')), 0, 64);
    $all = !empty($b['all']);
    $changed = jcj_notifications_mark_read('admin', $all ? '' : $id);
    jcj_ok([
        'changed' => $changed,
        'unread'  => jcj_notifications_unread_count('admin'),
    ]);
}

/* ---------- Admin: send & history ---------- */

function h_admin_notifications_send(): void
{
    jcj_require_admin();
    $b = jcj_json_input();
    $title = jcj_clean_text($b['title'] ?? '', 255);
    $body = jcj_clean_text($b['body'] ?? '', 2000, true);
    $audience = (string)($b['audience'] ?? 'all');
    $type = (string)($b['type'] ?? 'announcement');
    $userId = substr(trim((string)($b['userId'] ?? '')), 0, 36);

    if ($title === '') {
        jcj_fail('Please enter a notification title.', 422, 'missing_title');
    }
    if ($body === '') {
        jcj_fail('Please enter the notification message.', 422, 'missing_body');
    }
    if (!in_array($audience, ['all', 'employer', 'employee', 'user'], true)) {
        $audience = 'all';
    }
    if (!in_array($type, JCJ_NOTIFICATION_TYPES, true)) {
        $type = 'announcement';
    }

    $db = jcj_db();
    $recipients = [];
    if ($audience === 'user') {
        if ($userId === '') {
            jcj_fail('Choose a specific recipient.', 422, 'missing_recipient');
        }
        $stmt = $db->prepare('SELECT id, type FROM jc_users WHERE id = ? LIMIT 1');
        $stmt->execute([$userId]);
        $row = $stmt->fetch();
        if (!$row) {
            jcj_fail('Recipient not found.', 404, 'recipient_not_found');
        }
        $recipients[] = $row;
    } else {
        $sql = 'SELECT id, type FROM jc_users';
        $params = [];
        if ($audience === 'employer' || $audience === 'employee') {
            $sql .= ' WHERE type = ?';
            $params[] = $audience;
        }
        $sql .= ' ORDER BY created_at DESC';
        $stmt = $db->prepare($sql);
        $stmt->execute($params);
        $recipients = $stmt->fetchAll();
    }

    if (!$recipients) {
        jcj_ok(['batchId' => null, 'sent' => 0, 'audience' => $audience, 'message' => 'No recipients matched this audience.']);
        return;
    }

    $batchId = 'batch_' . jcj_random_id(8);
    $ins = $db->prepare(
        'INSERT INTO jc_notifications
           (id, batch_id, recipient_id, recipient_type, audience, title, body, type, link, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );

    $db->beginTransaction();
    try {
        foreach ($recipients as $recipient) {
            $ins->execute([
                'ntf_' . jcj_random_id(8),
                $batchId,
                (string)$recipient['id'],
                ($recipient['type'] === 'employer') ? 'employer' : 'employee',
                $audience,
                substr($title, 0, 255),
                $body,
                $type,
                null,
                'admin',
            ]);
        }
        $db->commit();
    } catch (Throwable $ex) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        jcj_log_exception('notification broadcast failed', $ex);
        jcj_fail('Could not send the notification. Please try again.', 500, 'send_failed');
    }

    jcj_ok([
        'batchId' => $batchId,
        'sent'    => count($recipients),
        'audience' => $audience,
        'title'   => $title,
    ]);
}

function h_admin_notifications_sent(): void
{
    jcj_require_admin();
    try {
        $rows = jcj_db()->query(
            "SELECT batch_id,
                    MAX(title) AS title,
                    MAX(body) AS body,
                    MAX(type) AS type,
                    MAX(audience) AS audience,
                    COUNT(*) AS recipients,
                    COALESCE(SUM(is_read), 0) AS read_count,
                    MIN(created_at) AS created_at
             FROM jc_notifications
             WHERE batch_id IS NOT NULL AND batch_id <> ''
             GROUP BY batch_id
             ORDER BY MIN(created_at) DESC
             LIMIT 60"
        )->fetchAll();
    } catch (Throwable $ex) {
        $rows = [];
    }

    $sent = [];
    foreach ($rows as $r) {
        $recipients = (int)$r['recipients'];
        $sent[] = [
            'batch_id'   => $r['batch_id'],
            'title'      => $r['title'],
            'body'       => $r['body'],
            'type'       => $r['type'],
            'audience'   => $r['audience'],
            'recipients' => $recipients,
            'read_count' => (int)$r['read_count'],
            'created_at' => $r['created_at'],
        ];
    }
    jcj_ok(['sent' => $sent]);
}
