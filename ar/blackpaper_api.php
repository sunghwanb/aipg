<?php
/**
 * ar/blackpaper_api.php — 친목회 BLACK PAPER 음료 주문 수합 API (2026-10-28)
 *
 *  공개 (주문 페이지 blackpaper.html 하나. 옛 blackpaper1·2.html은 이리로 넘김)
 *    GET  ?action=menu                   메뉴·가격표, 명단 자동완성, 마감 시각
 *    POST {action:'order', name, item, temp, shot}         주문 1잔 접수(가격은 서버가 계산) → 수정용 token 발급
 *    POST {action:'my_orders', tokens:[{id,token}]}         이 기기에서 한 주문 조회
 *    POST {action:'my_update'|'my_cancel', id, token, ...}  마감 전·받아가기 전이면 본인이 수정/취소
 *  관리자 (blackpaperresult.html — 관리자 비밀번호 한 번 입력 → 기기에 키 저장, 이후 X-BP-Key 헤더로 확인)
 *    POST {action:'admin_login', pw}       비밀번호 확인 → 관리자 키 발급 (IP당 10분 10회 제한)
 *    GET  ?action=list                    전체 주문 + 마감 여부
 *    POST {action:'add'|'update'|'delete'|'pick'|'set_open'|'set_roster'|'set_close_at', ...}
 *  선발대/후발대(2026-11-30 요청): 주문자에게는 안 보인다. 서버가 이름을 두 명단과 대조해 팀을 정하고,
 *    못 정하면 0(미분류). 관리자 화면에서만 구분해 보여주고 바꿀 수 있다. 마감 시각은 팀별 설정이 그대로
 *    적용되며, 미분류는 한 팀이라도 열려 있으면 접수한다.
 *  1인 1잔: 주문자 페이지에서는 전체에서 같은 사람(명단 대조 규칙) 주문이 있으면 거부. 관리자 추가·수정은 제한 없음
 *  신청 시작(open_at)·마감(close_at): 팀별 "YYYY-MM-DD HH:MM". 상태는 closed(스위치 꺼짐 또는 마감 지남) /
 *    before(시작 전 — 주문 화면은 메뉴만 보여주고 주문·수정·취소 거부) / open. 2026-12-01 시작 시각 추가
 *  명단(roster): 팀별 미리 넣은 이름과 주문자 이름을 대조해 신청/미신청을 보여준다
 *
 *  한정 수량(2026-12-01 요청): BP_LIMITS의 메뉴는 팀 구분 없이 전체 합계가 그 수를 넘지 못한다(관리자 추가·수정 포함).
 *    이미 그 메뉴인 주문의 수정(컵·이름 변경)은 그대로 된다. 주문·수정은 BEGIN IMMEDIATE 안에서 세고 저장한다.
 *  이용 방식(2026-12-01 요청): paper=TAKEOUT(일회용 컵), glass=카페(유리잔). 주문자는 필수, 이전 주문과 관리자 입력은 ''(미선택) 가능
 *  저장: /var/lib/shcom/blackpaper_orders.sqlite (www-data 소유, 첫 요청 때 자동 생성)
 *  메뉴·가격은 매장 메뉴판 사진(2026-10-28) 기준. 샷 추가 +500원은 커피 메뉴만.
 */
require_once __DIR__ . '/../lib/auth_session.php';
require_once __DIR__ . '/../lib/client_ip.php';

date_default_timezone_set('Asia/Seoul');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const BP_DB = '/var/lib/shcom/blackpaper_orders.sqlite';
const BP_TEAMS = [1 => '상일여고 선발대', 2 => '상일여고 후발대'];

const BP_NO_TEAM = '미분류';   // team=0: 이름이 명단에 없거나 어느 팀인지 못 정한 주문

/** [id => [카테고리, 이름, ICE가격|null, HOT가격|null, 샷추가 가능, 설명]] */
function bp_menu(): array {
    return [
        'americano'  => ['COFFEE', '아메리카노', 4500, 4500, true, ''],
        'espresso'   => ['COFFEE', '에스프레소', null, 4000, true, ''],
        'latte'      => ['COFFEE', '카페라떼', 5500, 5500, true, ''],
        'vanilla'    => ['COFFEE', '바닐라빈 라떼', 6000, 6000, true, ''],
        'beol'       => ['SIGNATURE LATTE', '뻘 라떼', 7000, null, false, '흑미 베이스에 누가와 피넛버터의 꾸덕한 크림이 올라간 짭쪼름하고 고소한 음료'],
        'noeul'      => ['SIGNATURE ADE', '노을밤빛 (제로)', 7000, null, false, '노을에서 밤 바다로, 자몽·오렌지·홍차의 아름다운 향연'],
        'haeoreum'   => ['SIGNATURE ADE', '해오름', 7000, null, false, '아침 해를 연상하는 자몽·청귤·홍차 에이드'],
        'apple_tea'  => ['TEA', '애플석류청 티 (과일청)', 5000, 5000, false, ''],
        'doraji'     => ['TEA', '배도라지 생강청 핫티 (과일청)', null, 5000, false, ''],
        'grapefruit' => ['TEA', '자몽청 핫티 (과일청)', null, 5000, false, ''],
        'cheonggyul' => ['TEA', '청귤청 핫티 (과일청)', null, 5000, false, ''],
        'red_orange' => ['TEA', '레드 오렌지티 (티백)', 5000, 5000, false, ''],
        'hibiscus'   => ['TEA', '하와이안 히비스커스 (티백)', 5000, 5000, false, ''],
        'chamomile'  => ['TEA', '캐모마일 (티백)', 5000, 5000, false, ''],
        'strawberry' => ['LATTE', '딸기 라떼', 6500, null, false, ''],
        'choco'      => ['LATTE', '초코 라떼', 6500, null, false, ''],
        'cg_ade'     => ['ADE', '청귤청 에이드', 6000, null, false, ''],
        'apple_ade'  => ['ADE', '애플석류청 에이드', 6000, null, false, ''],
        'peach_ade'  => ['ADE', '백 복숭아 제로 에이드', 5000, null, false, ''],
    ];
}
const BP_SHOT_PRICE = 500;
/** [메뉴 id => 전체 한정 잔 수] */
const BP_LIMITS = ['beol' => 15];
const BP_CUPS = ['paper' => '일회용컵 - TAKEOUT', 'glass' => '유리(머그)잔 - 카페'];
/** 관리자 비밀번호(2026-10-28 사용자 지정). 바꾸면 기존에 저장된 관리자 키는 모두 무효 */
const BP_ADMIN_PW = 'CHANGE_ME';   // 백업 사본: 복원할 때 실제 비밀번호(숫자)로 바꾸세요

/** 관리자 키 = 서버만 아는 난수(settings.admin_salt)로 비밀번호를 서명한 값 */
function bp_admin_key(PDO $db): string {
    $s = $db->query("SELECT v FROM settings WHERE k='admin_salt'")->fetchColumn();
    if ($s === false) {
        $s = bin2hex(random_bytes(16));
        $db->prepare("INSERT OR IGNORE INTO settings(k,v) VALUES('admin_salt',?)")->execute([$s]);
        $s = $db->query("SELECT v FROM settings WHERE k='admin_salt'")->fetchColumn();
    }
    return hash_hmac('sha256', BP_ADMIN_PW, $s);
}

function bp_fail(string $msg, int $code = 400): void {
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

function bp_db(): PDO {
    $db = new PDO('sqlite:' . BP_DB);
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $db->exec('PRAGMA busy_timeout=5000');
    $db->exec('PRAGMA journal_mode=WAL');
    $db->exec("CREATE TABLE IF NOT EXISTS orders(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team INTEGER NOT NULL, name TEXT NOT NULL,
        item TEXT NOT NULL, temp TEXT NOT NULL, shot INTEGER NOT NULL DEFAULT 0,
        price INTEGER NOT NULL, picked INTEGER NOT NULL DEFAULT 0,
        memo TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
    $db->exec("CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    // 2026-10-28: 주문한 기기에서 마감 전까지 직접 수정/취소 — 주문마다 수정 열쇠(해시만 저장)
    $cols = array_column($db->query('PRAGMA table_info(orders)')->fetchAll(), 'name');
    if (!in_array('edit_hash', $cols, true)) $db->exec("ALTER TABLE orders ADD COLUMN edit_hash TEXT NOT NULL DEFAULT ''");
    // 2026-12-01: 컵 선택
    if (!in_array('cup', $cols, true)) $db->exec("ALTER TABLE orders ADD COLUMN cup TEXT NOT NULL DEFAULT ''");
    return $db;
}

/** 그 메뉴의 남은 잔 수. 한정이 아니면 null */
function bp_left(PDO $db, string $item): ?int {
    if (!isset(BP_LIMITS[$item])) return null;
    $s = $db->prepare('SELECT COUNT(*) FROM orders WHERE item=?');
    $s->execute([$item]);
    return max(0, BP_LIMITS[$item] - (int)$s->fetchColumn());
}

/** 한정 메뉴를 새로 잡을 때 자리가 있는지. 반드시 BEGIN IMMEDIATE 안에서 부른다 */
function bp_check_stock(PDO $db, string $item): void {
    if (bp_left($db, $item) === 0) {
        bp_fail(bp_menu()[$item][1] . '는 ' . BP_LIMITS[$item] . '잔 한정인데 품절됐어요. 다른 음료를 골라 주세요.', 409);
    }
}

/** 컵 값 검증. 주문자는 반드시 골라야 하고, 관리자는 '' 허용 */
function bp_cup($c, bool $required): string {
    $c = is_string($c) ? $c : '';
    if (isset(BP_CUPS[$c]) || ($c === '' && !$required)) return $c;
    bp_fail('일회용컵(TAKEOUT) / 유리(머그)잔(카페) 중에서 골라 주세요. 고르는 칸이 안 보이면 새로고침해 주세요.');
}

/** 메뉴 검증 + 가격 계산. 잘못된 조합이면 실패 응답 */
function bp_price(string $item, string $temp, bool $shot): int {
    $m = bp_menu()[$item] ?? null;
    if (!$m) bp_fail('없는 메뉴입니다.');
    $p = $temp === 'ICE' ? $m[2] : ($temp === 'HOT' ? $m[3] : null);
    if ($p === null) bp_fail($m[1] . '은(는) ' . ($temp === 'ICE' ? 'ICE' : 'HOT') . '가 없습니다.');
    if ($shot && !$m[4]) bp_fail($m[1] . '은(는) 샷 추가가 안 됩니다.');
    return $p + ($shot ? BP_SHOT_PRICE : 0);
}

function bp_setting(PDO $db, string $k): ?string {
    $s = $db->prepare('SELECT v FROM settings WHERE k=?');
    $s->execute([$k]);
    $v = $s->fetchColumn();
    return $v === false ? null : (string)$v;
}

/** 관리자의 "주문 받기" 스위치 */
function bp_open_flag(PDO $db, int $team): bool {
    $v = bp_setting($db, "open_$team");
    return $v === null || $v === '1';
}

/** 자동 마감 시각("YYYY-MM-DD HH:MM", 없으면 '') */
function bp_close_at(PDO $db, int $team): string {
    return bp_setting($db, "close_at_$team") ?? '';
}

/** 신청 시작 시각("YYYY-MM-DD HH:MM", 없으면 '' = 바로 시작) */
function bp_open_at(PDO $db, int $team): string {
    return bp_setting($db, "open_at_$team") ?? '';
}

/** 지금 상태: 'closed'(스위치 꺼짐·마감 지남) / 'before'(시작 전) / 'open' */
function bp_state(PDO $db, int $team): string {
    if (!bp_open_flag($db, $team)) return 'closed';
    $now = date('Y-m-d H:i');
    $c = bp_close_at($db, $team);
    if ($c !== '' && $now >= $c) return 'closed';
    $o = bp_open_at($db, $team);
    return $o !== '' && $now < $o ? 'before' : 'open';
}

/** 이름 비교용: 띄어쓰기·괄호·기호 제거, 소문자 (관리자 화면 명단 대조와 같은 규칙) */
function bp_clean(string $n): string {
    return mb_strtolower(preg_replace('/[\s()（）\[\]{}·.,_\-\/]+/u', '', $n));
}

/** 같은 사람 판단용 대표 이름: 명단과 맞춰지면 그 명단 이름, 아니면 정리한 이름 (관리자 화면 matchRoster와 같은 규칙) */
function bp_person(string $name, array $roster): string {
    $o = bp_clean($name);
    foreach ($roster as $r) if (bp_clean($r) === $o) return 'r:' . bp_clean($r);
    $strong = []; $weak = [];
    foreach ($roster as $r) {
        if (preg_match('/^(.*?)\s*[(（\[](.*?)[)）\]]\s*$/u', $r, $m)) { $base = bp_clean($m[1]); $tag = bp_clean($m[2]); }
        else { $base = bp_clean($r); $tag = ''; }
        if ($base === '' || !str_starts_with($o, $base)) continue;
        $rem = mb_substr($o, mb_strlen($base));
        if ($rem === '' && $tag !== '') { $weak[] = $r; continue; }
        if ($rem !== '' && $tag !== '') {   // 이름 뒤 글자가 괄호 안 글자에 순서대로 들어 있나
            $i = 0; $a = mb_str_split($rem); $n = count($a);
            foreach (mb_str_split($tag) as $ch) if ($i < $n && $ch === $a[$i]) $i++;
            if ($i === $n) $strong[] = $r;
        }
    }
    if (count($strong) === 1) return 'r:' . bp_clean($strong[0]);
    if (!$strong && count($weak) === 1) return 'r:' . bp_clean($weak[0]);
    return 'n:' . $o;   // 명단에 없거나 동명이인이라 못 정함 → 적은 이름 그대로 비교
}

/** 1인 1잔(2026-10-28 요청): 전체 주문에 같은 사람이 이미 있으면 그 주문, 없으면 null */
function bp_existing_order(PDO $db, string $name, int $exceptId = 0): ?array {
    $names = bp_all_names(bp_rosters($db));
    $me = bp_person($name, $names);
    $s = $db->prepare('SELECT id,name FROM orders WHERE id<>?');
    $s->execute([$exceptId]);
    foreach ($s->fetchAll() as $o) if (bp_person($o['name'], $names) === $me) return $o;
    return null;
}

function bp_roster(PDO $db, int $team): array {
    return json_decode((string)bp_setting($db, "roster_$team"), true) ?: [];
}

/** [팀번호 => 명단] */
function bp_rosters(PDO $db): array {
    $out = [];
    foreach (array_keys(BP_TEAMS) as $t) $out[$t] = bp_roster($db, $t);
    return $out;
}

function bp_all_names(array $rosters): array {
    return array_values(array_unique(array_merge(...array_values($rosters))));
}

/** 이름 → 팀번호. 명단에 없거나, 동명이인·양쪽 명단 중복이라 못 정하면 0(미분류) */
function bp_team_of(string $name, array $rosters): int {
    $p = bp_person($name, bp_all_names($rosters));
    $found = [];
    foreach ($rosters as $t => $list) foreach ($list as $r) if ('r:' . bp_clean($r) === $p) $found[$t] = true;
    return count($found) === 1 ? array_key_first($found) : 0;
}

/** 그 팀 주문을 지금 받는지. 미분류(0)는 한 팀이라도 열려 있으면 받는다 */
function bp_can_order(PDO $db, int $team): bool {
    if (isset(BP_TEAMS[$team])) return bp_state($db, $team) === 'open';
    foreach (array_keys(BP_TEAMS) as $t) if (bp_state($db, $t) === 'open') return true;
    return false;
}

/** 주문을 받지 않을 때의 안내. 시작 전이면 시작 시각을 알려 준다 */
function bp_refuse(PDO $db, int $team, string $closed): void {
    $starts = [];
    foreach (isset(BP_TEAMS[$team]) ? [$team] : array_keys(BP_TEAMS) as $t) {
        if (bp_state($db, $t) === 'before') $starts[] = bp_open_at($db, $t);
    }
    if (!$starts) bp_fail($closed);
    $d = new DateTime(min($starts));
    bp_fail('아직 신청 시작 전이에요. ' . $d->format('n월 j일 H:i') . '부터 신청할 수 있어요.');
}

function bp_clean_name(string $n): string {
    $n = trim(preg_replace('/\s+/u', ' ', $n));
    if ($n === '' || mb_strlen($n) > 20) bp_fail('성함을 1~20자로 입력해 주세요.');
    return $n;
}

function bp_team($t): int {
    $t = (int)$t;
    if (!isset(BP_TEAMS[$t])) bp_fail('잘못된 주문 구분입니다.');
    return $t;
}

$method = $_SERVER['REQUEST_METHOD'];
$body = [];
if ($method === 'POST') {
    // 다른 사이트에서 폼으로 몰래 보내는 요청(CSRF)을 막기 위해 JSON만 받는다
    if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) bp_fail('잘못된 요청 형식입니다.');
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) bp_fail('잘못된 요청입니다.');
}
$action = (string)($method === 'POST' ? ($body['action'] ?? '') : ($_GET['action'] ?? ''));
$now = date('Y-m-d H:i:s');

try {
    $db = bp_db();

    // ---------- 공개 ----------
    if ($action === 'menu') {
        $menu = [];
        foreach (bp_menu() as $id => [$cat, $name, $ice, $hot, $shot, $desc]) {
            $menu[] = ['id' => $id, 'cat' => $cat, 'name' => $name, 'ice' => $ice, 'hot' => $hot, 'shot' => $shot, 'desc' => $desc,
                'limit' => BP_LIMITS[$id] ?? null, 'left' => bp_left($db, $id)];
        }
        // roster: 주문 페이지 이름 자동완성용(2026-10-28 요청 — 명단 이름이 주문 페이지에 공개되는 것 감수)
        // windows/deadline: 팀 이름 없이 "마감 시각 묶음"과 "이름 → 묶음 번호"만 보낸다(선발/후발은 주문자에게 안 보임)
        $rosters = bp_rosters($db);
        $names = bp_all_names($rosters);
        $windows = []; $index = [];
        foreach (array_keys(BP_TEAMS) as $t) {
            $index[$t] = count($windows);
            $windows[] = ['on' => bp_open_flag($db, $t), 'open_at' => bp_open_at($db, $t), 'close_at' => bp_close_at($db, $t)];
        }
        $deadline = [];
        foreach ($names as $n) { $t = bp_team_of($n, $rosters); if ($t) $deadline[$n] = $index[$t]; }
        echo json_encode(['ok' => true, 'windows' => $windows, 'deadline' => (object)$deadline,
            'server_now' => date('Y-m-d H:i:s'), 'roster' => $names,
            'shot_price' => BP_SHOT_PRICE, 'cups' => BP_CUPS, 'menu' => $menu], JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($action === 'order') {
        $name = bp_clean_name((string)($body['name'] ?? ''));
        $team = bp_team_of($name, bp_rosters($db));
        if (!bp_can_order($db, $team)) bp_refuse($db, $team, '주문이 마감되었습니다. 관리자에게 문의해 주세요.');
        $item = (string)($body['item'] ?? ''); $temp = (string)($body['temp'] ?? ''); $shot = !empty($body['shot']);
        $price = bp_price($item, $temp, $shot);
        $cup = bp_cup($body['cup'] ?? '', true);
        // 동시에 여러 명이 눌러도 1인 1잔·한정 수량이 넘지 않게 쓰기 잠금을 먼저 잡는다(실패 응답으로 끝나면 자동 취소)
        $db->exec('BEGIN IMMEDIATE');
        if ($dup = bp_existing_order($db, $name)) {
            bp_fail("이미 {$dup['name']} 님 이름으로 주문이 있어요. 한 사람당 한 잔만 주문할 수 있어요.\n바꾸려면 주문했던 폰의 '내 주문'에서 수정하거나 관리자에게 말씀해 주세요.", 409);
        }
        $ip = client_ip();
        // 장난 대량 접수 방지: 같은 IP 10분에 120건까지 (학교 와이파이는 모두 같은 IP라 넉넉하게)
        $s = $db->prepare("SELECT COUNT(*) FROM orders WHERE ip=? AND created_at >= ?");
        $s->execute([$ip, date('Y-m-d H:i:s', time() - 600)]);
        if ((int)$s->fetchColumn() >= 120) bp_fail('잠시 후 다시 시도해 주세요.', 429);
        bp_check_stock($db, $item);
        $token = bin2hex(random_bytes(16));
        $s = $db->prepare('INSERT INTO orders(team,name,item,temp,shot,cup,price,ip,created_at,updated_at,edit_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
        $s->execute([$team, $name, $item, $temp, $shot ? 1 : 0, $cup, $price, $ip, $now, $now, hash('sha256', $token)]);
        $id = (int)$db->lastInsertId();
        $db->exec('COMMIT');
        $s = $db->prepare('SELECT COUNT(*) FROM orders WHERE name=?');
        $s->execute([$name]);
        echo json_encode(['ok' => true, 'id' => $id, 'token' => $token, 'price' => $price,
            'item_name' => bp_menu()[$item][1], 'same_name_count' => (int)$s->fetchColumn()], JSON_UNESCAPED_UNICODE);
        exit;
    }

    /** 본인 주문 확인: id + 수정 열쇠가 맞아야 한다 */
    $mine = function (int $id, string $token) use ($db): ?array {
        if ($id <= 0 || $token === '') return null;
        $s = $db->prepare('SELECT id,team,name,item,temp,shot,cup,price,picked,edit_hash FROM orders WHERE id=?');
        $s->execute([$id]);
        $o = $s->fetch();
        if (!$o || $o['edit_hash'] === '' || !hash_equals($o['edit_hash'], hash('sha256', $token))) return null;
        unset($o['edit_hash']);
        foreach (['id', 'team', 'shot', 'price', 'picked'] as $k) $o[$k] = (int)$o[$k];
        return $o;
    };

    if ($action === 'my_orders') {
        $out = [];
        foreach (array_slice((array)($body['tokens'] ?? []), 0, 30) as $t) {
            $o = $mine((int)($t['id'] ?? 0), (string)($t['token'] ?? ''));
            if (!$o) continue;
            $o['item_name'] = bp_menu()[$o['item']][1] ?? $o['item'];
            $o['editable'] = !$o['picked'] && bp_can_order($db, $o['team']);
            unset($o['team']);
            $out[] = $o;
        }
        echo json_encode(['ok' => true, 'orders' => $out], JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($action === 'my_update' || $action === 'my_cancel') {
        $db->exec('BEGIN IMMEDIATE');
        $o = $mine((int)($body['id'] ?? 0), (string)($body['token'] ?? ''));
        if (!$o) bp_fail('이 기기에서 한 주문만 수정할 수 있어요. 관리자에게 말씀해 주세요.', 403);
        if (!bp_can_order($db, $o['team'])) bp_refuse($db, $o['team'], '주문이 마감되어 수정할 수 없어요. 관리자에게 말씀해 주세요.');
        if ($o['picked']) bp_fail('이미 음료를 받아간 주문이라 수정할 수 없어요.');
        if ($action === 'my_cancel') {
            $db->prepare('DELETE FROM orders WHERE id=?')->execute([$o['id']]);
        } else {
            $name = bp_clean_name((string)($body['name'] ?? ''));
            $item = (string)($body['item'] ?? ''); $temp = (string)($body['temp'] ?? ''); $shot = !empty($body['shot']);
            $price = bp_price($item, $temp, $shot);
            $cup = bp_cup($body['cup'] ?? '', true);
            // 같은 사람이면 팀 유지(관리자가 지정한 팀 보존), 이름이 다른 사람으로 바뀌면 다시 분류
            $rosters = bp_rosters($db); $names = bp_all_names($rosters);
            $team = bp_person($name, $names) === bp_person($o['name'], $names) ? $o['team'] : bp_team_of($name, $rosters);
            if (!bp_can_order($db, $team)) bp_refuse($db, $team, '그 이름의 주문은 마감되었어요. 관리자에게 말씀해 주세요.');
            if ($dup = bp_existing_order($db, $name, $o['id'])) {
                bp_fail("이미 {$dup['name']} 님 이름으로 다른 주문이 있어요. 한 사람당 한 잔만 주문할 수 있어요.", 409);
            }
            if ($item !== $o['item']) bp_check_stock($db, $item);
            $db->prepare('UPDATE orders SET team=?,name=?,item=?,temp=?,shot=?,cup=?,price=?,updated_at=? WHERE id=?')
               ->execute([$team, $name, $item, $temp, $shot ? 1 : 0, $cup, $price, $now, $o['id']]);
        }
        $db->exec('COMMIT');
        echo json_encode(['ok' => true], JSON_UNESCAPED_UNICODE);
        exit;
    }

    // ---------- 관리자 ----------
    // 2026-10-28 사용자 요청: 사이트 로그인 대신 "접속할 때 비번 한 번만" — 비밀번호가 맞으면 키를 주고
    // 관리자 페이지가 그 키를 기기에 저장해 이후 요청마다 보낸다. 숫자 4자리라 시도 횟수를 제한한다.
    if ($action === 'admin_login') {
        $ip = client_ip();
        $db->exec("CREATE TABLE IF NOT EXISTS login_fail(ip TEXT NOT NULL, at TEXT NOT NULL)");
        $s = $db->prepare('SELECT COUNT(*) FROM login_fail WHERE ip=? AND at>=?');
        $s->execute([$ip, date('Y-m-d H:i:s', time() - 600)]);
        if ((int)$s->fetchColumn() >= 10) bp_fail('비밀번호를 너무 많이 틀렸어요. 10분 뒤에 다시 시도해 주세요.', 429);
        if (!hash_equals(BP_ADMIN_PW, (string)($body['pw'] ?? ''))) {
            $db->prepare('INSERT INTO login_fail(ip,at) VALUES(?,?)')->execute([$ip, $now]);
            bp_fail('비밀번호가 틀렸어요.', 403);
        }
        echo json_encode(['ok' => true, 'key' => bp_admin_key($db)]);
        exit;
    }
    if (!hash_equals(bp_admin_key($db), (string)($_SERVER['HTTP_X_BP_KEY'] ?? ''))) bp_fail('관리자 비밀번호가 필요합니다.', 401);

    if ($action === 'list') {
        $orders = $db->query('SELECT id,team,name,item,temp,shot,cup,price,picked,memo,created_at,updated_at FROM orders ORDER BY id')->fetchAll();
        foreach ($orders as &$o) foreach (['id', 'team', 'shot', 'price', 'picked'] as $k) $o[$k] = (int)$o[$k];
        $menu = [];
        foreach (bp_menu() as $id => [$cat, $name, $ice, $hot, $shot, $desc]) $menu[] = ['id' => $id, 'cat' => $cat, 'name' => $name, 'ice' => $ice, 'hot' => $hot, 'shot' => $shot, 'limit' => BP_LIMITS[$id] ?? null, 'left' => bp_left($db, $id)];
        $roster = []; $flag = []; $state = []; $start = []; $close = [];
        foreach (array_keys(BP_TEAMS) as $t) {
            $roster[$t] = bp_roster($db, $t);
            $flag[$t] = bp_open_flag($db, $t); $state[$t] = bp_state($db, $t); $start[$t] = bp_open_at($db, $t); $close[$t] = bp_close_at($db, $t);
        }
        echo json_encode(['ok' => true, 'orders' => $orders, 'menu' => $menu, 'teams' => BP_TEAMS, 'no_team' => BP_NO_TEAM, 'shot_price' => BP_SHOT_PRICE, 'cups' => BP_CUPS,
            'open' => $flag, 'state' => $state, 'open_at' => $start, 'close_at' => $close, 'server_now' => date('Y-m-d H:i:s'), 'roster' => $roster], JSON_UNESCAPED_UNICODE);
        exit;
    }
    if ($method !== 'POST') bp_fail('잘못된 요청입니다.', 405);

    if ($action === 'add' || $action === 'update') {
        $name = bp_clean_name((string)($body['name'] ?? ''));
        // team 0 = 자동(명단에서 찾기, 못 찾으면 미분류)
        $team = (int)($body['team'] ?? 0) === 0 ? bp_team_of($name, bp_rosters($db)) : bp_team($body['team']);
        $item = (string)($body['item'] ?? ''); $temp = (string)($body['temp'] ?? ''); $shot = !empty($body['shot']);
        $price = bp_price($item, $temp, $shot);
        $memo = mb_substr(trim((string)($body['memo'] ?? '')), 0, 100);
        $cup = bp_cup($body['cup'] ?? '', false);
        $db->exec('BEGIN IMMEDIATE');
        if ($action === 'add') {
            bp_check_stock($db, $item);
            $s = $db->prepare("INSERT INTO orders(team,name,item,temp,shot,cup,price,memo,ip,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'admin',?,?)");
            $s->execute([$team, $name, $item, $temp, $shot ? 1 : 0, $cup, $price, $memo, $now, $now]);
        } else {
            $id = (int)($body['id'] ?? 0);
            $s = $db->prepare('SELECT item FROM orders WHERE id=?');
            $s->execute([$id]);
            $old = $s->fetchColumn();
            if ($old === false) bp_fail('주문을 찾을 수 없습니다.', 404);
            if ($old !== $item) bp_check_stock($db, $item);
            $s = $db->prepare('UPDATE orders SET team=?,name=?,item=?,temp=?,shot=?,cup=?,price=?,memo=?,updated_at=? WHERE id=?');
            $s->execute([$team, $name, $item, $temp, $shot ? 1 : 0, $cup, $price, $memo, $now, $id]);
        }
        $db->exec('COMMIT');
    } elseif ($action === 'delete') {
        $s = $db->prepare('DELETE FROM orders WHERE id=?');
        $s->execute([(int)($body['id'] ?? 0)]);
    } elseif ($action === 'pick') {
        $s = $db->prepare('UPDATE orders SET picked=? WHERE id=?');
        $s->execute([!empty($body['picked']) ? 1 : 0, (int)($body['id'] ?? 0)]);
    } elseif ($action === 'set_open') {
        $team = bp_team($body['team'] ?? 0);
        $s = $db->prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
        $s->execute(["open_$team", !empty($body['open']) ? '1' : '0']);
    } elseif ($action === 'set_window') {
        // 신청 시작·마감: 보낸 칸만 바꾼다('' = 해제)
        $team = bp_team($body['team'] ?? 0);
        $val = ['open_at' => bp_open_at($db, $team), 'close_at' => bp_close_at($db, $team)];
        $set = [];
        foreach (['open_at' => '시작', 'close_at' => '마감'] as $k => $ko) {
            if (!array_key_exists($k, $body)) continue;
            $c = is_string($body[$k]) ? trim(str_replace('T', ' ', $body[$k])) : '';
            if ($c !== '') {
                $dt = DateTime::createFromFormat('Y-m-d H:i', substr($c, 0, 16));
                if (!$dt) bp_fail("신청 $ko 시각 형식이 잘못됐어요.");
                $c = $dt->format('Y-m-d H:i');
            }
            $val[$k] = $set[$k] = $c;
        }
        if ($val['open_at'] !== '' && $val['close_at'] !== '' && $val['open_at'] >= $val['close_at']) {
            bp_fail('신청 시작은 마감보다 앞선 시각이어야 해요.');
        }
        $s = $db->prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
        foreach ($set as $k => $v) $s->execute(["{$k}_$team", $v]);
    } elseif ($action === 'set_roster') {
        $team = bp_team($body['team'] ?? 0);
        $names = [];
        foreach ((array)($body['names'] ?? []) as $n) {
            $n = trim(preg_replace('/\s+/u', ' ', (string)$n));
            if ($n !== '' && mb_strlen($n) <= 20 && !in_array($n, $names, true)) $names[] = $n;
        }
        $names = array_slice($names, 0, 300);
        $before = bp_rosters($db);
        $db->beginTransaction();
        $s = $db->prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
        $s->execute(["roster_$team", json_encode($names, JSON_UNESCAPED_UNICODE)]);
        // 명단이 바뀌면 자동 분류된 주문과 미분류 주문을 다시 분류(관리자가 손으로 바꾼 팀은 유지)
        $after = bp_rosters($db);
        $up = $db->prepare('UPDATE orders SET team=? WHERE id=?');
        foreach ($db->query('SELECT id,team,name FROM orders')->fetchAll() as $o) {
            $cur = (int)$o['team'];
            if ($cur !== 0 && $cur !== bp_team_of($o['name'], $before)) continue;
            $new = bp_team_of($o['name'], $after);
            if ($new !== $cur) $up->execute([$new, $o['id']]);
        }
        $db->commit();
    } else {
        bp_fail('알 수 없는 요청입니다.');
    }
    echo json_encode(['ok' => true], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    error_log('blackpaper_api: ' . $e->getMessage());
    bp_fail('서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 500);
}
