# 선물현황 · 음료 주문 백업

2026-11-30 기준 사본입니다. 저장소는 **비공개(Private)** 로 두세요.

## 들어 있는 것
| 폴더 | 내용 |
|---|---|
| `ar/present*`, `ar/present-img/` | 선물현황 화면, 서버 코드, 선물 사진과 미리보기 그림 |
| `ar/blackpaper*` | 음료 주문 화면, 관리자 화면, 서버 코드, 미리보기·QR 그림 |
| `lib/` | 서버 코드가 함께 쓰는 파일 |
| `backup/gifts.json` | 선물 이름·수량·사진 경로 |
| `backup/restore_gifts.php` | 선물 목록을 데이터베이스에 다시 넣는 도구 |
| `backup/nginx-example.conf` | 웹서버 설정 예시 |

## 일부러 뺀 것
- 데이터베이스: 명단, 팀 구성, 선물 배정, 음료 주문, 마감 시각 등
- 관리자 비밀번호: `CHANGE_ME`로 바꿔 두었습니다.
- 코드 설명에 있던 교직원 이름: `홍길동`으로 바꾸었습니다.

## 복원 순서
1. PHP 8(`pdo_sqlite`, `mbstring`)과 nginx를 준비합니다.
2. `ar/`와 `lib/`를 `/var/www/html/` 아래에 같은 구조로 복사합니다.
3. `ar/present_api.php`, `ar/blackpaper_api.php`의 `CHANGE_ME`를 실제 비밀번호(숫자)로 **반드시** 바꿉니다.
4. 데이터 폴더를 만듭니다: `sudo mkdir -p /var/lib/shcom && sudo chown www-data /var/lib/shcom`
5. `backup/nginx-example.conf`를 참고해 웹서버를 설정합니다.
6. 바로가기를 다시 만듭니다(`/var/www/html/ar`에서 실행).
   `ln -s present.html gift.html` / `ln -s blackpaper.html order.html`
7. `present.html`을 한 번 연 뒤 선물을 넣습니다: `sudo -u www-data php backup/restore_gifts.php`
8. 음료 주문 관리자 화면(`blackpaperresult.html`)에서 명단과 마감 시각을 넣고, 선물현황에서 팀을 다시 만듭니다.

주소가 `ar.shcom.cloud`가 아니면 `present.html`, `blackpaper.html` 안의 미리보기 그림 주소와 "브라우저에서 열기" 주소도 바꿔야 합니다.
