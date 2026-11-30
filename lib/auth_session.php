<?php
/**
 * ============================================================
 *  lib/auth_session.php — 사이트 로그인 세션 공통 설정
 * ============================================================
 */

function auth_session_start(): void {
    if (session_status() === PHP_SESSION_ACTIVE) return;

    $lifetime = 60 * 60 * 24 * 30; // 30일
    ini_set('session.gc_maxlifetime', (string)$lifetime);
    session_set_cookie_params([
        'lifetime' => $lifetime,
        'path' => '/',
        'domain' => '',
        'secure' => true,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_name('sh_auth_sess');
    session_start();
}

function auth_is_logged_in(): bool {
    auth_session_start();
    return !empty($_SESSION['sh_authenticated']);
}
