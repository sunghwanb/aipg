<?php
declare(strict_types=1);

require_once __DIR__ . '/../lib/client_ip.php';

date_default_timezone_set('Asia/Seoul');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const PRESENT_DB = '/var/lib/shcom/present.sqlite';
const BLACKPAPER_DB = '/var/lib/shcom/blackpaper_orders.sqlite';
const PRESENT_ADMIN_PW = 'CHANGE_ME';   // 백업 사본: 복원할 때 실제 비밀번호(숫자)로 바꾸세요
const SOURCE_NAMES = [1 => '선발대', 2 => '후발대'];

function fail(string $message, int $status = 400): never {
    http_response_code($status);
    echo json_encode(['ok' => false, 'error' => $message], JSON_UNESCAPED_UNICODE);
    exit;
}

function db(): PDO {
    $db = new PDO('sqlite:' . PRESENT_DB);
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $db->exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
    $db->exec("CREATE TABLE IF NOT EXISTS gifts(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
        total INTEGER NOT NULL CHECK(total >= 0), sort_order INTEGER NOT NULL DEFAULT 0)");
    $db->exec("CREATE TABLE IF NOT EXISTS teams(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
        sort_order INTEGER NOT NULL DEFAULT 0)");
    $db->exec("CREATE TABLE IF NOT EXISTS team_members(
        member_key TEXT PRIMARY KEY, team_id INTEGER NOT NULL, member_name TEXT NOT NULL,
        source_team INTEGER NOT NULL, member_order INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY(team_id) REFERENCES teams(id) ON DELETE CASCADE)");
    $db->exec("CREATE TABLE IF NOT EXISTS team_limits(
        team_id INTEGER NOT NULL, gift_id INTEGER NOT NULL, max_qty INTEGER NOT NULL CHECK(max_qty >= 0),
        PRIMARY KEY(team_id,gift_id), FOREIGN KEY(team_id) REFERENCES teams(id) ON DELETE CASCADE,
        FOREIGN KEY(gift_id) REFERENCES gifts(id) ON DELETE CASCADE)");
    $db->exec("CREATE TABLE IF NOT EXISTS assignments(
        member_key TEXT PRIMARY KEY, team_id INTEGER NOT NULL, gift_id INTEGER NOT NULL,
        updated_at TEXT NOT NULL, FOREIGN KEY(member_key) REFERENCES team_members(member_key) ON DELETE CASCADE,
        FOREIGN KEY(team_id) REFERENCES teams(id) ON DELETE CASCADE,
        FOREIGN KEY(gift_id) REFERENCES gifts(id) ON DELETE RESTRICT)");
    $db->exec("CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    // 교환 기록(취소용). gift_a/gift_b = 교환하기 전에 각자 갖고 있던 선물
    $db->exec("CREATE TABLE IF NOT EXISTS swaps(
        id INTEGER PRIMARY KEY AUTOINCREMENT, member_a TEXT NOT NULL, member_b TEXT NOT NULL,
        name_a TEXT NOT NULL, name_b TEXT NOT NULL, gift_a INTEGER NOT NULL, gift_b INTEGER NOT NULL,
        gift_a_name TEXT NOT NULL, gift_b_name TEXT NOT NULL, created_at TEXT NOT NULL, undone_at TEXT)");
    $memberColumns = array_column($db->query('PRAGMA table_info(team_members)')->fetchAll(), 'name');
    if (!in_array('member_order', $memberColumns, true)) $db->exec('ALTER TABLE team_members ADD COLUMN member_order INTEGER NOT NULL DEFAULT 0');
    // 2026-11-30: 팀별 기본 제한. NULL=기본값 없음. team_limits에는 기본값과 다르게 정한 팀만 남는다
    if (!in_array('default_max', array_column($db->query('PRAGMA table_info(gifts)')->fetchAll(), 'name'), true))
        $db->exec('ALTER TABLE gifts ADD COLUMN default_max INTEGER');
    // 선물 사진(present-img/ 아래 파일 경로). 사진이 있는 선물이 sort_order 순으로 먼저 나온다
    if (!in_array('image', array_column($db->query('PRAGMA table_info(gifts)')->fetchAll(), 'name'), true))
        $db->exec('ALTER TABLE gifts ADD COLUMN image TEXT');
    return $db;
}

function clean_name(string $name, string $label = '이름', int $max = 30): string {
    $name = trim(preg_replace('/\s+/u', ' ', $name));
    if ($name === '' || mb_strlen($name) > $max) fail($label . "은(는) 1~{$max}자로 입력해 주세요.");
    return $name;
}

function roster(): array {
    $out = [];
    try {
        $source = new PDO('sqlite:' . BLACKPAPER_DB);
        $source->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
        $stmt = $source->prepare("SELECT v FROM settings WHERE k=?");
        foreach (SOURCE_NAMES as $team => $label) {
            $stmt->execute(["roster_$team"]);
            $names = json_decode((string)$stmt->fetchColumn(), true) ?: [];
            foreach ($names as $index => $name) {
                $name = trim((string)$name);
                if ($name !== '') $out[] = [
                    'key' => $team . ':' . hash('sha256', $name), 'name' => $name,
                    'source_team' => $team, 'source_name' => $label, 'source_order' => $index
                ];
            }
        }
    } catch (Throwable $e) {
        error_log('present roster: ' . $e->getMessage());
    }
    return $out;
}

/**
 * 음료 주문 명단과 팀원 맞추기. 팀원 열쇠가 "명단 번호:이름"이라, 명단에서 선발↔후발로 옮기면
 * 열쇠가 바뀐다. 같은 이름이 명단에 한 명뿐이면 팀 구성·선물 배정을 새 열쇠로 옮긴다.
 */
function sync_members(PDO $db, array $roster): void {
    if (!$roster) return;   // 명단을 못 읽었으면 아무것도 바꾸지 않는다
    $keys = array_column($roster, null, 'key');
    $stale = fn() => array_filter($db->query('SELECT member_key,member_name FROM team_members')->fetchAll(),
        fn($m) => !isset($keys[$m['member_key']]));
    if (!$stale()) return;
    $db->exec('BEGIN IMMEDIATE');
    $db->exec('PRAGMA defer_foreign_keys=ON');
    $used = array_flip($db->query('SELECT member_key FROM team_members')->fetchAll(PDO::FETCH_COLUMN));
    foreach ($stale() as $old) {
        $same = array_values(array_filter($roster, fn($r) => $r['name'] === $old['member_name']));
        if (count($same) !== 1 || isset($used[$same[0]['key']])) continue;
        $new = $same[0];
        $db->prepare('UPDATE team_members SET member_key=?,source_team=? WHERE member_key=?')->execute([$new['key'], $new['source_team'], $old['member_key']]);
        $db->prepare('UPDATE assignments SET member_key=? WHERE member_key=?')->execute([$new['key'], $old['member_key']]);
        foreach (['member_a','member_b'] as $col) $db->prepare("UPDATE swaps SET $col=? WHERE $col=?")->execute([$new['key'], $old['member_key']]);
        $used[$new['key']] = true;
    }
    $db->exec('COMMIT');
}

function setting(PDO $db, string $key): ?string {
    $stmt = $db->prepare('SELECT v FROM settings WHERE k=?');
    $stmt->execute([$key]);
    $value = $stmt->fetchColumn();
    return $value === false ? null : (string)$value;
}

function admin_key(PDO $db): string {
    $salt = setting($db, 'admin_salt');
    if ($salt === null) {
        $salt = bin2hex(random_bytes(24));
        $db->prepare('INSERT INTO settings(k,v) VALUES(?,?)')->execute(['admin_salt', $salt]);
    }
    return hash_hmac('sha256', PRESENT_ADMIN_PW, $salt);
}

function is_admin(PDO $db): bool {
    $given = (string)($_SERVER['HTTP_X_PRESENT_KEY'] ?? '');
    return $given !== '' && hash_equals(admin_key($db), $given);
}

function require_admin(PDO $db): void {
    if (!is_admin($db)) fail('관리자 비밀번호가 필요합니다.', 401);
}

/** 두 사람이 지금도 교환 직후의 선물을 갖고 있어야 되돌릴 수 있다 */
function can_undo(PDO $db, array $swap): bool {
    $get = $db->prepare('SELECT gift_id FROM assignments WHERE member_key=?');
    $get->execute([$swap['member_a']]); $a = $get->fetchColumn();
    $get->execute([$swap['member_b']]); $b = $get->fetchColumn();
    return $a !== false && $b !== false && (int)$a === (int)$swap['gift_b'] && (int)$b === (int)$swap['gift_a'];
}

function state(PDO $db, bool $admin): array {
    $linked = roster();
    sync_members($db, $linked);
    $gifts = $db->query("SELECT g.id,g.name,g.total,g.sort_order,g.default_max,g.image,COUNT(a.member_key) assigned,
        g.total-COUNT(a.member_key) remaining FROM gifts g LEFT JOIN assignments a ON a.gift_id=g.id
        GROUP BY g.id ORDER BY g.image IS NULL,g.sort_order,g.id")->fetchAll();
    foreach ($gifts as &$gift) foreach (['id','total','sort_order','assigned','remaining'] as $key) $gift[$key] = (int)$gift[$key];
    unset($gift);
    foreach ($gifts as &$gift) $gift['default_max'] = $gift['default_max'] === null ? null : (int)$gift['default_max'];
    unset($gift);

    $teams = $db->query('SELECT id,name,sort_order FROM teams ORDER BY sort_order,id')->fetchAll();
    // "1팀"~"10팀"은 만든 순서와 상관없이 번호순, 그 밖의 이름은 뒤에 만든 순서대로
    $number = fn(array $t): int => preg_match('/^(\d+)\s*팀$/u', $t['name'], $m) ? (int)$m[1] : PHP_INT_MAX;
    usort($teams, fn($a, $b) => $number($a) <=> $number($b));
    $memberStmt = $db->prepare("SELECT m.member_key,m.member_name,m.source_team,a.gift_id,g.name gift_name
        FROM team_members m LEFT JOIN assignments a ON a.member_key=m.member_key
        LEFT JOIN gifts g ON g.id=a.gift_id WHERE m.team_id=? ORDER BY m.member_order,m.source_team,m.member_name");
    $limitStmt = $db->prepare("SELECT l.gift_id,l.max_qty,COUNT(a.member_key) used
        FROM team_limits l LEFT JOIN assignments a ON a.team_id=l.team_id AND a.gift_id=l.gift_id
        WHERE l.team_id=? GROUP BY l.gift_id,l.max_qty");
    $usedStmt = $db->prepare('SELECT gift_id,COUNT(*) used FROM assignments WHERE team_id=? GROUP BY gift_id');
    foreach ($teams as &$team) {
        $team['id'] = (int)$team['id']; $team['sort_order'] = (int)$team['sort_order'];
        $memberStmt->execute([$team['id']]); $team['members'] = $memberStmt->fetchAll();
        foreach ($team['members'] as &$member) {
            $member['source_team'] = (int)$member['source_team'];
            $member['gift_id'] = $member['gift_id'] === null ? null : (int)$member['gift_id'];
        }
        unset($member);
        $limitStmt->execute([$team['id']]); $team['limits'] = [];
        foreach ($limitStmt->fetchAll() as $limit) $team['limits'][(string)$limit['gift_id']] = ['max' => (int)$limit['max_qty'], 'used' => (int)$limit['used']];
        $usedStmt->execute([$team['id']]);
        $used = array_column($usedStmt->fetchAll(), 'used', 'gift_id');
        // 팀에서 따로 정하지 않은 선물은 기본 제한을 따른다
        foreach ($gifts as $g) if ($g['default_max'] !== null) $team['limits'][(string)$g['id']] ??= ['max' => $g['default_max'], 'used' => (int)($used[$g['id']] ?? 0), 'inherited' => true];
        // 선물 교환으로 제한이 없던 선물이 팀에 들어와도 사용 수량이 보이게
        foreach ($used as $giftId => $n) $team['limits'][(string)$giftId] ??= ['max' => 0, 'used' => (int)$n];
    }
    unset($team);

    $result = ['ok' => true, 'server_now' => date('Y-m-d H:i:s'), 'gifts' => $gifts, 'teams' => $teams];
    if ($admin) {
        $memberships = [];
        foreach ($teams as $team) foreach ($team['members'] as $member) $memberships[$member['member_key']] = $team['id'];
        foreach ($linked as &$member) $member['team_id'] = $memberships[$member['key']] ?? null;
        unset($member);
        // 명단에서 빠진(이름을 고친) 팀원도 관리 화면에 보여준다. 조용히 사라지면 팀 저장 때 배정까지 지워진다.
        $inRoster = array_column($linked, null, 'key');
        foreach ($teams as $team) foreach ($team['members'] as $m) if (!isset($inRoster[$m['member_key']])) $linked[] = [
            'key' => $m['member_key'], 'name' => $m['member_name'], 'source_team' => $m['source_team'],
            'source_name' => SOURCE_NAMES[$m['source_team']] ?? '', 'source_order' => 999, 'team_id' => $team['id'], 'missing' => true
        ];
        $result['roster'] = $linked;
        $result['admin'] = true;
        $result['swaps'] = [];
        foreach ($db->query('SELECT * FROM swaps ORDER BY id DESC LIMIT 20')->fetchAll() as $s) $result['swaps'][] = [
            'id' => (int)$s['id'], 'name_a' => $s['name_a'], 'name_b' => $s['name_b'], 'gift_a' => $s['gift_a_name'], 'gift_b' => $s['gift_b_name'],
            'created_at' => $s['created_at'], 'undone_at' => $s['undone_at'], 'can_undo' => $s['undone_at'] === null && can_undo($db, $s)
        ];
    } else {
        // 선발/후발은 관리자에게만(2026-11-30 요청). 팀원 열쇠도 앞자리에 팀 번호가 있어 함께 뺀다.
        foreach ($result['teams'] as &$team) foreach ($team['members'] as &$member) unset($member['source_team'], $member['member_key']);
        unset($team, $member);
    }
    return $result;
}

$method = $_SERVER['REQUEST_METHOD'];
$body = [];
if ($method === 'POST') {
    if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) fail('잘못된 요청 형식입니다.');
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) fail('잘못된 요청입니다.');
}
$action = (string)($method === 'POST' ? ($body['action'] ?? '') : ($_GET['action'] ?? 'state'));

try {
    $db = db();
    if ($action === 'state') {
        echo json_encode(state($db, is_admin($db)), JSON_UNESCAPED_UNICODE); exit;
    }
    if ($action === 'login') {
        // 숫자 4자리라 시도 횟수를 제한한다 (음료 주문 관리자와 같은 규칙: IP당 10분 10회)
        $db->exec('CREATE TABLE IF NOT EXISTS login_fail(ip TEXT NOT NULL, at TEXT NOT NULL)');
        $ip = client_ip();
        $s = $db->prepare('SELECT COUNT(*) FROM login_fail WHERE ip=? AND at>=?');
        $s->execute([$ip, date('Y-m-d H:i:s', time() - 600)]);
        if ((int)$s->fetchColumn() >= 10) fail('비밀번호를 너무 많이 틀렸습니다. 10분 뒤에 다시 시도해 주세요.', 429);
        if (!hash_equals(PRESENT_ADMIN_PW, (string)($body['password'] ?? ''))) {
            $db->prepare('INSERT INTO login_fail(ip,at) VALUES(?,?)')->execute([$ip, date('Y-m-d H:i:s')]);
            fail('비밀번호가 틀렸습니다.', 403);
        }
        echo json_encode(['ok' => true, 'key' => admin_key($db)]); exit;
    }
    require_admin($db);
    // 확인 후 저장 사이에 다른 요청이 끼어들지 않게 변경 작업은 한 번에 하나씩. 중간에 fail()로 끝나면 자동 취소된다.
    $db->exec('BEGIN IMMEDIATE');

    if ($action === 'save_gift') {
        $id = (int)($body['id'] ?? 0); $name = clean_name((string)($body['name'] ?? ''), '선물 이름', 60);
        $total = filter_var($body['total'] ?? null, FILTER_VALIDATE_INT);
        if ($total === false || $total < 0 || $total > 999) fail('선물 수량은 0~999개로 입력해 주세요.');
        if ($id) {
            $stmt = $db->prepare('SELECT COUNT(*) FROM assignments WHERE gift_id=?'); $stmt->execute([$id]);
            if ($total < (int)$stmt->fetchColumn()) fail('이미 배정된 수량보다 총수량을 작게 정할 수 없습니다.');
            $db->prepare('UPDATE gifts SET name=?,total=? WHERE id=?')->execute([$name,$total,$id]);
        } else {
            $sort = (int)$db->query('SELECT COALESCE(MAX(sort_order),0)+1 FROM gifts')->fetchColumn();
            $db->prepare('INSERT INTO gifts(name,total,sort_order) VALUES(?,?,?)')->execute([$name,$total,$sort]);
        }
    } elseif ($action === 'delete_gift') {
        $id = (int)($body['id'] ?? 0);
        $stmt = $db->prepare('SELECT COUNT(*) FROM assignments WHERE gift_id=?'); $stmt->execute([$id]);
        if ((int)$stmt->fetchColumn()) fail('배정된 사람이 있는 선물은 삭제할 수 없습니다.');
        $db->prepare('DELETE FROM gifts WHERE id=?')->execute([$id]);
    } elseif ($action === 'save_team') {
        $id = (int)($body['id'] ?? 0); $name = clean_name((string)($body['name'] ?? ''), '팀 이름');
        $keys = array_values(array_unique(array_map('strval', (array)($body['member_keys'] ?? []))));
        if (!$keys || count($keys) > 30) fail('팀원은 1~30명으로 선택해 주세요.');
        $available = []; foreach (roster() as $member) $available[$member['key']] = $member;
        // 이 팀에 이미 있는 사람은 명단에서 빠졌어도 그대로 둘 수 있다
        $own = $db->prepare('SELECT member_key,member_name name,source_team FROM team_members WHERE team_id=?'); $own->execute([$id]);
        foreach ($own->fetchAll() as $m) $available[$m['member_key']] ??= $m;
        foreach ($keys as $key) if (!isset($available[$key])) fail('현재 명단에 없는 멤버가 포함되어 있습니다.');
        if (!$id) {
            $sort = (int)$db->query('SELECT COALESCE(MAX(sort_order),0)+1 FROM teams')->fetchColumn();
            $db->prepare('INSERT INTO teams(name,sort_order) VALUES(?,?)')->execute([$name,$sort]); $id = (int)$db->lastInsertId();
        } else {
            $db->prepare('UPDATE teams SET name=? WHERE id=?')->execute([$name,$id]);
            $marks = implode(',', array_fill(0, count($keys), '?'));
            $db->prepare("DELETE FROM team_members WHERE team_id=? AND member_key NOT IN ($marks)")->execute(array_merge([$id],$keys));
        }
        $check = $db->prepare('SELECT team_id FROM team_members WHERE member_key=?');
        $upsert = $db->prepare('INSERT INTO team_members(member_key,team_id,member_name,source_team,member_order) VALUES(?,?,?,?,?) ON CONFLICT(member_key) DO UPDATE SET member_name=excluded.member_name,source_team=excluded.source_team,member_order=excluded.member_order');
        foreach ($keys as $memberOrder => $key) {
            $check->execute([$key]); $other = $check->fetchColumn();
            if ($other !== false && (int)$other !== $id) fail('이미 다른 팀에 포함된 멤버가 있습니다.');
            $member = $available[$key]; $upsert->execute([$key,$id,$member['name'],$member['source_team'],$memberOrder]);
        }
    } elseif ($action === 'delete_team') {
        $db->prepare('DELETE FROM teams WHERE id=?')->execute([(int)($body['id'] ?? 0)]);
    } elseif ($action === 'set_defaults') {
        foreach ((array)($body['defaults'] ?? []) as $giftId => $value) {
            $giftId = (int)$giftId;
            $new = ($value === '' || $value === null) ? null : filter_var($value, FILTER_VALIDATE_INT);
            if ($new === false || ($new !== null && ($new < 0 || $new > 999))) fail('기본 제한 수량은 0~999개로 입력해 주세요.');
            $old = $db->prepare('SELECT default_max FROM gifts WHERE id=?'); $old->execute([$giftId]); $old = $old->fetchColumn();
            if ($old === false) continue;
            // 기본값을 따르는 팀 가운데 이미 더 많이 받은 팀이 있으면 그보다 낮출 수 없다
            $over = $db->prepare('SELECT t.name,COUNT(*) used FROM assignments a JOIN teams t ON t.id=a.team_id
                WHERE a.gift_id=? AND NOT EXISTS(SELECT 1 FROM team_limits l WHERE l.team_id=a.team_id AND l.gift_id=a.gift_id)
                GROUP BY a.team_id ORDER BY used DESC LIMIT 1');
            $over->execute([$giftId]); $top = $over->fetch();
            if ($top && (int)$new < (int)$top['used'] && (int)$new < (int)$old) fail("{$top['name']}에서 이미 {$top['used']}명이 받은 선물이라 기본 제한을 그보다 작게 정할 수 없습니다.");
            $db->prepare('UPDATE gifts SET default_max=? WHERE id=?')->execute([$new, $giftId]);
        }
    } elseif ($action === 'set_limits') {
        $teamId = (int)($body['team_id'] ?? 0); $limits = (array)($body['limits'] ?? []);
        $stmt = $db->prepare('INSERT INTO team_limits(team_id,gift_id,max_qty) VALUES(?,?,?) ON CONFLICT(team_id,gift_id) DO UPDATE SET max_qty=excluded.max_qty');
        foreach ($limits as $giftId => $max) {
            $giftId = (int)$giftId; $max = filter_var($max, FILTER_VALIDATE_INT);
            if ($max === false || $max < 0 || $max > 999) fail('팀별 제한 수량이 올바르지 않습니다.');
            $used = $db->prepare('SELECT COUNT(*) FROM assignments WHERE team_id=? AND gift_id=?'); $used->execute([$teamId,$giftId]);
            // 교환으로 이미 제한을 넘은 선물은 그대로 저장할 수 있고, 새로 낮추는 것만 막는다
            $old = $db->prepare('SELECT COALESCE((SELECT max_qty FROM team_limits WHERE team_id=? AND gift_id=g.id),g.default_max,0) old_max,COALESCE(g.default_max,0) base FROM gifts g WHERE g.id=?');
            $old->execute([$teamId,$giftId]); $cur = $old->fetch();
            if (!$cur) fail('선물을 찾을 수 없습니다.');
            if ($max < (int)$used->fetchColumn() && $max < (int)$cur['old_max']) fail('이미 배정된 수량보다 팀 제한을 작게 정할 수 없습니다.');
            // 기본값과 같으면 따로 저장하지 않는다(나중에 기본값을 바꾸면 함께 바뀌도록)
            if ($max === (int)$cur['base']) $db->prepare('DELETE FROM team_limits WHERE team_id=? AND gift_id=?')->execute([$teamId,$giftId]);
            else $stmt->execute([$teamId,$giftId,$max]);
        }
    } elseif ($action === 'assign') {
        $key = (string)($body['member_key'] ?? ''); $giftId = (int)($body['gift_id'] ?? 0);
        $member = $db->prepare('SELECT team_id FROM team_members WHERE member_key=?'); $member->execute([$key]); $teamId = $member->fetchColumn();
        if ($teamId === false) fail('팀원을 찾을 수 없습니다.'); $teamId = (int)$teamId;
        if (!$giftId) {
            $db->prepare('DELETE FROM assignments WHERE member_key=?')->execute([$key]);
        } else {
            $current = $db->prepare('SELECT gift_id FROM assignments WHERE member_key=?'); $current->execute([$key]); $oldGift = $current->fetchColumn();
            $stock = $db->prepare('SELECT g.total-COUNT(a.member_key) FROM gifts g LEFT JOIN assignments a ON a.gift_id=g.id WHERE g.id=? GROUP BY g.id'); $stock->execute([$giftId]); $remaining = $stock->fetchColumn();
            if ($remaining === false) fail('선물을 찾을 수 없습니다.');
            if ((int)$oldGift !== $giftId && (int)$remaining <= 0) fail('남은 선물이 없습니다.');
            $limit = $db->prepare('SELECT COALESCE((SELECT max_qty FROM team_limits WHERE team_id=? AND gift_id=g.id),g.default_max) FROM gifts g WHERE g.id=?'); $limit->execute([$teamId,$giftId]); $max = $limit->fetchColumn();
            if ($max === false || $max === null) fail('이 팀의 선물 제한 수량을 먼저 설정해 주세요.');
            $used = $db->prepare('SELECT COUNT(*) FROM assignments WHERE team_id=? AND gift_id=? AND member_key<>?'); $used->execute([$teamId,$giftId,$key]);
            if ((int)$used->fetchColumn() >= (int)$max) fail('이 팀에서 선택할 수 있는 해당 선물 수량을 모두 사용했습니다.');
            $db->prepare('INSERT INTO assignments(member_key,team_id,gift_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(member_key) DO UPDATE SET team_id=excluded.team_id,gift_id=excluded.gift_id,updated_at=excluded.updated_at')
               ->execute([$key,$teamId,$giftId,date('Y-m-d H:i:s')]);
        }
    } elseif ($action === 'swap') {
        $a = (string)($body['member_a'] ?? ''); $b = (string)($body['member_b'] ?? '');
        if ($a === '' || $b === '' || $a === $b) fail('서로 다른 두 사람을 선택해 주세요.');
        $get = $db->prepare('SELECT gift_id FROM assignments WHERE member_key=?');
        $get->execute([$a]); $ga = $get->fetchColumn(); $get->execute([$b]); $gb = $get->fetchColumn();
        if ($ga === false || $gb === false) fail('두 사람 모두 선물이 배정되어 있어야 교환할 수 있습니다.');
        if ((int)$ga === (int)$gb) fail('두 사람이 같은 선물이라 교환할 필요가 없습니다.');
        $upd = $db->prepare('UPDATE assignments SET gift_id=?,updated_at=? WHERE member_key=?'); $now = date('Y-m-d H:i:s');
        $upd->execute([(int)$gb,$now,$a]); $upd->execute([(int)$ga,$now,$b]);
        $info = $db->prepare('SELECT m.member_name,g.name FROM team_members m JOIN assignments x ON x.member_key=m.member_key JOIN gifts g ON g.id=? WHERE m.member_key=?');
        $info->execute([(int)$ga,$a]); $ia = $info->fetch(); $info->execute([(int)$gb,$b]); $ib = $info->fetch();
        $db->prepare('INSERT INTO swaps(member_a,member_b,name_a,name_b,gift_a,gift_b,gift_a_name,gift_b_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
           ->execute([$a,$b,$ia['member_name'],$ib['member_name'],(int)$ga,(int)$gb,$ia['name'],$ib['name'],$now]);
    } elseif ($action === 'undo_swap') {
        $get = $db->prepare('SELECT * FROM swaps WHERE id=?'); $get->execute([(int)($body['id'] ?? 0)]); $swap = $get->fetch();
        if (!$swap) fail('교환 기록을 찾을 수 없습니다.');
        if ($swap['undone_at'] !== null) fail('이미 취소한 교환입니다.');
        if (!can_undo($db, $swap)) fail('교환한 뒤에 선물이 다시 바뀌어 취소할 수 없습니다. 나중에 한 교환부터 취소해 주세요.');
        $upd = $db->prepare('UPDATE assignments SET gift_id=?,updated_at=? WHERE member_key=?'); $now = date('Y-m-d H:i:s');
        $upd->execute([(int)$swap['gift_a'],$now,$swap['member_a']]); $upd->execute([(int)$swap['gift_b'],$now,$swap['member_b']]);
        $db->prepare('UPDATE swaps SET undone_at=? WHERE id=?')->execute([$now,$swap['id']]);
    } else fail('알 수 없는 요청입니다.');

    $db->exec('COMMIT');
    echo json_encode(state($db, true), JSON_UNESCAPED_UNICODE);
} catch (PDOException $e) {
    error_log('present_api PDO: ' . $e->getMessage());
    if ($e->getCode() === '23000' || str_contains($e->getMessage(), 'UNIQUE')) fail('같은 이름이 이미 등록되어 있습니다.');
    fail('데이터를 저장하지 못했습니다.', 500);
} catch (Throwable $e) {
    error_log('present_api: ' . $e->getMessage());
    fail('서버 오류가 발생했습니다.', 500);
}
