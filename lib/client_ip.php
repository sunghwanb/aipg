<?php
/**
 * 실제 방문자 IP 조회.
 * 이 서버는 Cloudflare Tunnel(cloudflared)로만 외부와 연결되어 있어 REMOTE_ADDR은
 * 항상 cloudflared의 루프백 접속지(::1)로 찍힌다. 진짜 방문자 IP는 cloudflared가
 * 그대로 전달해주는 X-Forwarded-For 헤더에 실려온다 (api/track_visit.php와 동일 방식).
 *
 * X-Forwarded-For는 클라이언트가 임의 값을 먼저 넣어 보낼 수 있어(맨 앞 값을 그대로
 * 믿으면 스푸핑 가능 — 2026-09-16 보안 점검에서 로그인 무차별 대입 잠금 우회 가능성
 * 확인됨), Cloudflare 엣지가 절대 덮어쓰는(클라이언트가 조작 불가능한) CF-Connecting-IP를
 * 있으면 최우선으로 쓴다. 이 헤더가 없는 경우(로컬/LAN 직접 접속 등)에만 X-Forwarded-For로
 * 폴백한다.
 */
function client_ip(): string {
    $cfIp = trim($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '');
    if ($cfIp !== '') return $cfIp;

    $xff = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
    if ($xff !== '') {
        // "client, proxy1, proxy2" 형태일 수 있어 맨 앞(원 클라이언트) 하나만 사용
        $first = trim(explode(',', $xff)[0]);
        if ($first !== '') return $first;
    }
    return $_SERVER['REMOTE_ADDR'] ?? '';
}
