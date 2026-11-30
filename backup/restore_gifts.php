<?php
// 선물 목록 복원. present.html을 한 번 열어 데이터베이스가 만들어진 뒤 실행한다.
// 사용법: sudo -u www-data php backup/restore_gifts.php [데이터베이스 경로]
$file = $argv[1] ?? '/var/lib/shcom/present.sqlite';
if (!is_file($file)) exit("데이터베이스가 없습니다: $file\n");
$gifts = json_decode(file_get_contents(__DIR__ . '/gifts.json'), true) ?: exit("gifts.json을 읽지 못했습니다.\n");
$db = new PDO("sqlite:$file", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec('PRAGMA busy_timeout=5000');
$db->exec('BEGIN IMMEDIATE');
$has = $db->prepare('SELECT COUNT(*) FROM gifts WHERE name=?');
$add = $db->prepare('INSERT INTO gifts(sort_order,name,total,default_max,image) VALUES(?,?,?,?,?)');
$n = 0;
foreach ($gifts as $g) {
    $has->execute([$g['name']]);
    if ($has->fetchColumn()) { echo "이미 있음: {$g['name']}\n"; continue; }
    $add->execute([$g['sort_order'], $g['name'], $g['total'], $g['default_max'], $g['image']]); $n++;
}
$db->exec('COMMIT');
echo "선물 {$n}종을 넣었습니다.\n";
