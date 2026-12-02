# 선물현황 · 음료 주문

## GitHub Pages에서 쓰기
GitHub Pages는 PHP를 실행하지 못하므로, 서버 역할은 Firebase(`index.html`과 같은 `worksheet-f7a63` 프로젝트)가 합니다.

| 화면 | 주소 |
|---|---|
| 선물현황 | https://sunghwanb.github.io/aipg/ar/present.html |
| 음료 주문 | https://sunghwanb.github.io/aipg/ar/blackpaper.html |
| 음료 주문 관리자 | https://sunghwanb.github.io/aipg/ar/blackpaperresult.html |

### 처음 한 번만 하는 설정 (https://console.firebase.google.com)
1. **Authentication → 로그인 방법**: `익명`과 `이메일/비밀번호`를 켭니다.
2. **Authentication → 사용자 → 사용자 추가**: 관리자 계정을 만들고 **사용자 UID**를 복사합니다.
3. **Firestore Database → 데이터 → 컬렉션 시작**: 컬렉션 ID `admins`, 문서 ID는 복사한 UID. 필드는 아무거나 하나(예: `name`)를 넣습니다.
4. **Firestore Database → 규칙**: 지금 있는 규칙은 지우지 말고, `firestore.rules`에서 `===== 상일여고 친목회 =====` 아래의 내용을 `match /databases/{database}/documents {` 안에 붙여 넣고 **게시**합니다.
5. 음료 주문 관리자 화면에 로그인해 명단과 신청 시작·마감 시각을 넣습니다.
   - 한정 메뉴(지금은 뻘 라떼 15잔)는 `bpStock/count` 문서의 숫자로 남은 잔 수를 셉니다. 관리자 화면에 "손님 화면의 남은 잔 수가 실제 주문과 달라요"가 보이면 **[실제 주문 수에 맞추기]**를 한 번 눌러 주세요(규칙을 새로 올린 직후, 또는 이미 주문이 있을 때 필요합니다).
   - 한정 수량을 바꾸려면 `ar/bp-core.js`의 `LIMITS`와 `firestore.rules`의 `bpLimit`(그리고 `bpStepOk`의 키)을 함께 고칩니다.
6. 선물현황 아래 **관리자 모드**에 로그인해 팀을 만듭니다. 선물 목록은 `backup/gifts.json`에서 자동으로 시작합니다.

### 서버판(PHP)과 달라진 점
- 관리자는 숫자 비밀번호 대신 **이메일/비밀번호**로 로그인합니다.
- 주문 수정·취소는 주문한 **같은 폰의 같은 브라우저**에서만 됩니다.
- 마감·신청 시작 전·1인 1잔은 보안 규칙이 지킵니다. 다만 명단과 다르게 적은 이름(띄어쓰기 등)의 팀별 마감과 동일인 판단은 화면에서만 확인합니다.
- 한정 메뉴 수량은 주문과 카운터를 한 트랜잭션에서 바꾸므로 동시에 눌러도 넘지 않고, 규칙은 카운터가 한도를 넘거나 한 번에 2 이상 바뀌는 것을 막습니다. 다만 규칙만으로는 "주문 1건당 카운터 +1"을 강제하지 못해서, 일부러 개발자 도구로 조작하는 사람까지는 막지 못합니다(어긋나면 관리자 화면의 [맞추기]).
- 음료 주문은 이용 방식(일회용컵 - TAKEOUT / 유리(머그)잔 - 카페)을 반드시 골라야 하고, 신청 시작 전에는 메뉴만 보입니다.
- 서버에 있던 명단·주문·팀 구성은 옮겨지지 않습니다. 새로 입력해야 합니다.

---

# PHP 서버판 백업

2026-11-30 기준 사본입니다. 아래 내용은 직접 운영하는 PHP 서버로 복원할 때만 필요합니다. 지금의 `ar/` 화면은 Firebase용으로 바뀌었으므로, 서버판 화면은 커밋 `4bd81d4`의 파일을 쓰세요.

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
