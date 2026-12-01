<?php
/**
 * Auth endpoints: signup, signin, signout, session, profile, admin login.
 */

function h_auth_signup(): void
{
    jcj_rate_limit('auth.signup', 5, 300);
    $b = jcj_json_input();
    $email = strtolower(trim((string)($b['email'] ?? '')));
    $password = (string)($b['password'] ?? '');
    $type = trim((string)($b['type'] ?? 'employee'));
    $name = trim((string)($b['name'] ?? ''));
    $country = trim((string)($b['country'] ?? ''));

    if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jcj_fail('Please enter a valid email address.', 422, 'invalid_email');
    }
    // Existing accounts are never forced to change their password; this policy
    // applies only to new registrations. Character count (not just bytes) is
    // used so non-ASCII passwords are measured fairly.
    $passwordLength = function_exists('mb_strlen') ? mb_strlen($password, 'UTF-8') : strlen($password);
    if ($passwordLength < 12) {
        jcj_fail('Password must be at least 12 characters.', 422, 'weak_password');
    }
    if (strlen($password) > 4096) {
        jcj_fail('Password is too long.', 422, 'weak_password');
    }
    if (!in_array($type, ['employee', 'employer'], true)) {
        $type = 'employee';
    }

    $db = jcj_db();
    $stmt = $db->prepare('SELECT id FROM jc_users WHERE email = ? LIMIT 1');
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jcj_fail('User already registered', 409, 'email_taken');
    }

    $id = jcj_random_id(16);
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $stmt = $db->prepare(
        'INSERT INTO jc_users (id, email, password_hash, type, name, country, profile_complete, messages, pipeline)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
    );
    $stmt->execute([$id, $email, $hash, $type, $name !== '' ? $name : null, $country !== '' ? $country : null, '[]', '[]']);

    jcj_start_session();
    session_regenerate_id(true);
    $_SESSION['jcj_user_id'] = $id;
    jcj_session_mark_authenticated();
    // FIX 6: the pre-login token is retired at the privilege boundary.
    $csrf = jcj_rotate_csrf_token();

    $user = jcj_user_shape(['id' => $id, 'email' => $email, 'type' => $type, 'name' => $name, 'country' => $country]);

    // Welcome the new member and let the admin know about the registration.
    $roleLabel = $type === 'employer' ? 'employer' : 'job seeker';
    jcj_notify(
        $id,
        $type,
        'Welcome to Jobcityjob',
        $type === 'employer'
            ? 'Your employer account is ready. Search verified talent and unlock contacts securely.'
            : 'Your account is ready. Complete your profile so employers can find you.',
        'account',
        null,
        '/',
        'system'
    );
    jcj_notify(
        'admin',
        'admin',
        'New ' . $roleLabel . ' registered',
        ($name !== '' ? $name : $email) . ' (' . $email . ') just joined as an ' . $roleLabel . '.',
        'account',
        null,
        '/desk',
        'system'
    );

    jcj_ok(['user' => $user, 'session' => ['user' => $user], 'csrf_token' => $csrf]);
}

function h_auth_signin(): void
{
    jcj_rate_limit('auth.signin', 10, 300);
    $b = jcj_json_input();
    $email = strtolower(trim((string)($b['email'] ?? '')));
    $password = (string)($b['password'] ?? '');

    $stmt = jcj_db()->prepare('SELECT * FROM jc_users WHERE email = ? LIMIT 1');
    $stmt->execute([$email]);
    $row = $stmt->fetch();
    if (!$row) {
        jcj_fail('Invalid email or password', 401, 'bad_credentials');
    }
    $storedHash = is_string($row['password_hash'] ?? null) ? (string)$row['password_hash'] : '';
    if ($storedHash === '' || !password_verify($password, $storedHash)) {
        jcj_fail('Invalid email or password', 401, 'bad_credentials');
    }

    // Upgrade only the row that just authenticated, only when PHP's default
    // hashing parameters have changed. Existing users are not asked to reset
    // their passwords, and a failed upgrade never blocks sign-in.
    if ($storedHash !== '' && password_needs_rehash($storedHash, PASSWORD_DEFAULT)) {
        try {
            $newHash = password_hash($password, PASSWORD_DEFAULT);
            $stmt = jcj_db()->prepare(
                'UPDATE jc_users SET password_hash = ? WHERE id = ? AND password_hash = ?'
            );
            $stmt->execute([$newHash, $row['id'], $storedHash]);
        } catch (Throwable $ex) {
            error_log('[jobcityjob] password rehash could not be saved.');
        }
    }

    jcj_start_session();
    session_regenerate_id(true);
    $_SESSION['jcj_user_id'] = $row['id'];
    jcj_session_mark_authenticated();
    $csrf = jcj_rotate_csrf_token();

    $user = jcj_user_shape(jcj_decode_rows([$row], 'jc_users')[0]);
    jcj_ok(['user' => $user, 'session' => ['user' => $user], 'csrf_token' => $csrf]);
}

function h_auth_signout(): void
{
    jcj_start_session();
    jcj_destroy_session();
    jcj_ok();
}

function h_auth_session(): void
{
    jcj_ok([
        'session'    => jcj_session_shape(jcj_session_user()),
        'admin'      => jcj_is_admin(),
        'csrf_token' => jcj_csrf_token(),
    ]);
}

function h_auth_profile(): void
{
    $u = jcj_session_user();
    jcj_ok([
        'profile'    => $u ? jcj_public_user($u) : null,
        'admin'      => jcj_is_admin(),
        'csrf_token' => jcj_csrf_token(),
    ]);
}

function h_auth_admin_login(): void
{
    // Tight bucket so the single admin password cannot be brute-forced.
    jcj_rate_limit('auth.admin_login', 5, 300);
    $b = jcj_json_input();
    $pass = (string)($b['password'] ?? '');
    $admin = jcj_config()['admin'] ?? [];
    $hash = (string)($admin['password_hash'] ?? '');

    // Hash-only authentication: a missing hash can never authenticate.
    if ($hash === '' || !password_verify($pass, $hash)) {
        jcj_fail('Wrong password.', 401, 'bad_admin_password');
    }

    jcj_start_session();
    session_regenerate_id(true);
    $_SESSION['jcj_admin'] = true;
    jcj_session_mark_authenticated();
    $csrf = jcj_rotate_csrf_token();
    jcj_ok(['admin' => true, 'csrf_token' => $csrf]);
}

function h_auth_admin_logout(): void
{
    jcj_start_session();
    unset($_SESSION['jcj_admin']);
    // An admin-only session has nothing left to preserve: destroy it fully.
    if (empty($_SESSION['jcj_user_id'])) {
        jcj_destroy_session();
        jcj_ok();
        return;
    }
    // A signed-in user session survives admin logout; retire the old token so
    // anything captured during the admin session cannot be replayed.
    jcj_ok(['csrf_token' => jcj_rotate_csrf_token()]);
}