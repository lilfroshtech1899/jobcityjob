<?php
/**
 * User (jc_users) endpoints: profile row create/update, lookups.
 * Every action is scoped to the authenticated session user.
 */

function h_users_ensure(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    // FIX 5: account role is identity, not a browser preference. The session
    // row is the only source of truth so a job seeker cannot become an employer
    // (or admin) by editing the request body.
    $type = (string)($u['type'] ?? '') === 'employer' ? 'employer' : 'employee';
    $name = jcj_clean_text($b['name'] ?? '', 80);
    $country = jcj_clean_text($b['country'] ?? '', 80);
    $db = jcj_db();
    $stmt = $db->prepare(
        'INSERT INTO jc_users (id, email, password_hash, type, name, country, profile_complete, messages, pipeline)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON DUPLICATE KEY UPDATE type = VALUES(type), name = VALUES(name), country = VALUES(country)'
    );
    $stmt->execute([$u['id'], $u['email'], '!', $type, $name !== '' ? $name : null, $country !== '' ? $country : null, '[]', '[]']);

    $sel = $db->prepare('SELECT * FROM jc_users WHERE id = ? LIMIT 1');
    $sel->execute([$u['id']]);
    $row = $sel->fetch();
    $shape = jcj_user_shape(jcj_decode_rows([$row], 'jc_users')[0]);
    $shape['user_metadata'] = ['type' => $type, 'name' => $name, 'country' => $country];
    jcj_ok(['user' => $shape]);
}

function h_profile_update(): void
{
    $u = jcj_require_user();
    $b = jcj_json_input();
    $userId = (string)($b['id'] ?? '');
    $patch = $b['patch'] ?? null;
    if (!is_array($patch)) {
        jcj_fail('Missing update patch.', 422, 'bad_patch');
    }
    if ($userId === '' || $userId !== (string)$u['id']) {
        jcj_fail('You can only update your own profile.', 403, 'forbidden');
    }

    $allowed = ['profile_complete' => 'bool', 'name' => 'string', 'messages' => 'json', 'pipeline' => 'json'];
    $fields = [];
    $params = [];
    foreach ($patch as $k => $v) {
        if (!array_key_exists($k, $allowed)) {
            continue;
        }
        $type = $allowed[$k];
        if ($type === 'bool') {
            $v = $v ? 1 : 0;
        } elseif ($type === 'string') {
            $v = jcj_clean_text($v, 80);
        } elseif ($type === 'json') {
            $v = json_encode(jcj_clean_structured(is_array($v) ? $v : []), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if (is_string($v) && strlen($v) > 50000) {
                jcj_fail('That profile section is too large.', 422, 'patch_too_large');
            }
        }
        $fields[] = "`$k` = ?";
        $params[] = $v;
    }
    if (!$fields) {
        jcj_ok(['row' => jcj_public_user($u)]);
        return;
    }
    $params[] = $userId;
    $db = jcj_db();
    $db->prepare('UPDATE jc_users SET ' . implode(', ', $fields) . ', updated_at = CURRENT_TIMESTAMP WHERE id = ?')->execute($params);

    $sel = $db->prepare('SELECT * FROM jc_users WHERE id = ? LIMIT 1');
    $sel->execute([$userId]);
    $row = jcj_decode_rows($sel->fetchAll(), 'jc_users')[0];
    jcj_ok(['row' => jcj_public_user($row)]);
}

function h_users_get(): void
{
    $u = jcj_require_user();
    $id = (string)($_GET['id'] ?? '');
    if ($id === '' || $id !== (string)$u['id']) {
        jcj_ok(['user' => null]);
        return;
    }
    jcj_ok(['user' => jcj_public_user($u)]);
}

function h_users_by_email(): void
{
    $u = jcj_require_user();
    $email = strtolower(trim((string)($_GET['email'] ?? '')));
    if ($email === '' || $email !== (string)$u['email']) {
        jcj_ok(['user' => null]);
        return;
    }
    jcj_ok(['user' => jcj_public_user($u)]);
}