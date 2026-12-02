/* 음료 주문의 메뉴·이름 대조·마감 규칙 (blackpaper_api.php를 옮긴 것). 화면·Firebase와 무관한 계산만 둔다. */
export const TEAMS = { 1: '상일여고 선발대', 2: '상일여고 후발대' };
export const NO_TEAM = '미분류';
export const SHOT_PRICE = 500;
/** 이용 방식. 주문자는 반드시 고르고, 이전 주문과 관리자 입력은 ''(미선택)도 된다 */
export const CUPS = { paper: '일회용컵 - TAKEOUT', glass: '유리(머그)잔 - 카페' };
/** 한정 메뉴: 메뉴 id → 선발·후발 합쳐 받을 수 있는 잔 수. firestore.rules의 bpLimit과 같게 맞출 것 */
export const LIMITS = { beol: 15 };

// [id, 카테고리, 이름, ICE가격|null, HOT가격|null, 샷추가 가능, 설명]
export const MENU = [
  ['americano', 'COFFEE', '아메리카노', 4500, 4500, true],
  ['espresso', 'COFFEE', '에스프레소', null, 4000, true],
  ['latte', 'COFFEE', '카페라떼', 5500, 5500, true],
  ['vanilla', 'COFFEE', '바닐라빈 라떼', 6000, 6000, true],
  ['beol', 'SIGNATURE LATTE', '뻘 라떼', 7000, null, false, '흑미 베이스에 누가와 피넛버터의 꾸덕한 크림이 올라간 짭쪼름하고 고소한 음료'],
  ['noeul', 'SIGNATURE ADE', '노을밤빛 (제로)', 7000, null, false, '노을에서 밤 바다로, 자몽·오렌지·홍차의 아름다운 향연'],
  ['haeoreum', 'SIGNATURE ADE', '해오름', 7000, null, false, '아침 해를 연상하는 자몽·청귤·홍차 에이드'],
  ['apple_tea', 'TEA', '애플석류청 티 (과일청)', 5000, 5000, false],
  ['doraji', 'TEA', '배도라지 생강청 핫티 (과일청)', null, 5000, false],
  ['grapefruit', 'TEA', '자몽청 핫티 (과일청)', null, 5000, false],
  ['cheonggyul', 'TEA', '청귤청 핫티 (과일청)', null, 5000, false],
  ['red_orange', 'TEA', '레드 오렌지티 (티백)', 5000, 5000, false],
  ['hibiscus', 'TEA', '하와이안 히비스커스 (티백)', 5000, 5000, false],
  ['chamomile', 'TEA', '캐모마일 (티백)', 5000, 5000, false],
  ['strawberry', 'LATTE', '딸기 라떼', 6500, null, false],
  ['choco', 'LATTE', '초코 라떼', 6500, null, false],
  ['cg_ade', 'ADE', '청귤청 에이드', 6000, null, false],
  ['apple_ade', 'ADE', '애플석류청 에이드', 6000, null, false],
  ['peach_ade', 'ADE', '백 복숭아 제로 에이드', 5000, null, false]
].map(([id, cat, name, ice, hot, shot, desc = '']) => ({ id, cat, name, ice, hot, shot, desc }));

export const menuOf = id => MENU.find(m => m.id === id);

/** 메뉴 검증 + 가격 계산. 잘못된 조합이면 오류 */
export function priceOf(item, temp, shot) {
  const m = menuOf(item);
  if (!m) throw new Error('없는 메뉴입니다.');
  const p = temp === 'ICE' ? m.ice : temp === 'HOT' ? m.hot : null;
  if (p === null) throw new Error(`${m.name}은(는) ${temp === 'ICE' ? 'ICE' : 'HOT'}가 없습니다.`);
  if (shot && !m.shot) throw new Error(`${m.name}은(는) 샷 추가가 안 됩니다.`);
  return p + (shot ? SHOT_PRICE : 0);
}

export function cleanName(value) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 20) throw new Error('성함을 1~20자로 입력해 주세요.');
  return name;
}

/** 이름 비교용: 띄어쓰기·괄호·기호 제거, 소문자 */
export const clean = v => String(v).replace(/[\s()（）\[\]{}·.,_\-\/]+/g, '').toLowerCase();

/** 같은 사람 판단용 대표 이름: 명단과 맞춰지면 그 명단 이름, 아니면 적은 이름 */
export function personKey(name, names) {
  const o = clean(name);
  if (names.some(r => clean(r) === o)) return o;
  const strong = [], weak = [];
  for (const r of names) {
    const m = String(r).match(/^(.*?)\s*[(（\[](.*?)[)）\]]\s*$/);
    const base = clean(m ? m[1] : r), tag = m ? clean(m[2]) : '';
    if (!base || !o.startsWith(base)) continue;
    const rem = [...o.slice(base.length)];
    if (!rem.length && tag) { weak.push(r); continue; }
    if (rem.length && tag) {   // 이름 뒤 글자가 괄호 안 글자에 순서대로 들어 있나
      let i = 0;
      for (const ch of tag) if (i < rem.length && ch === rem[i]) i++;
      if (i === rem.length) strong.push(r);
    }
  }
  if (strong.length === 1) return clean(strong[0]);
  if (!strong.length && weak.length === 1) return clean(weak[0]);
  return o;
}

export const allNames = rosters => [...new Set([...(rosters[1] || []), ...(rosters[2] || [])])];

/** 이름 → 팀번호. 명단에 없거나, 동명이인·양쪽 명단 중복이라 못 정하면 0(미분류) */
export function teamOf(name, rosters) {
  const p = personKey(name, allNames(rosters));
  const found = [1, 2].filter(t => (rosters[t] || []).some(r => clean(r) === p));
  return found.length === 1 ? found[0] : 0;
}

/** "YYYY-MM-DD HH:MM[:SS]"(한국 시각) → ms */
export const kstMillis = v => new Date(v.replace(' ', 'T') + (v.length <= 16 ? ':00' : '') + '+09:00').getTime();
export const kstText = ms => new Date(ms + 9 * 36e5).toISOString().replace('T', ' ').slice(0, 19);

export const emptyConfig = () => ({
  names: [], deadline: {}, open: { 1: true, 2: true },
  openAt: { 1: '', 2: '' }, openTs: { 1: null, 2: null },
  closeAt: { 1: '', 2: '' }, closeTs: { 1: null, 2: null }
});

/** 이용 방식 값 검증. 주문자는 required */
export function cleanCup(value, required) {
  const c = typeof value === 'string' ? value : '';
  if (CUPS[c] || (!c && !required)) return c;
  throw new Error('일회용컵(TAKEOUT) / 유리(머그)잔(카페) 중에서 골라 주세요. 고르는 칸이 안 보이면 새로고침해 주세요.');
}

/** 지금 상태: 'closed'(스위치 꺼짐·마감 지남) / 'before'(신청 시작 전 — 메뉴만 보임) / 'open' */
export function stateOf(config, team, now = Date.now()) {
  if (!config.open[team]) return 'closed';
  const c = config.closeAt[team];
  if (c && now >= kstMillis(c)) return 'closed';
  const o = config.openAt[team];
  return o && now < kstMillis(o) ? 'before' : 'open';
}

/** 실제로 지금 주문/수정을 받는지: 스위치가 켜져 있고 시작 시각 후, 마감 시각 전 */
export const isOpen = (config, team, now = Date.now()) => stateOf(config, team, now) === 'open';

/** 주문을 받지 않을 때 보여줄 안내. 시작 전이면 시작 시각을 알려 준다 */
export function refusal(config, teams, closed) {
  const list = [...new Set(teams.flatMap(t => (TEAMS[t] ? [t] : [1, 2])))];
  const starts = list.filter(t => stateOf(config, t) === 'before').map(t => config.openAt[t]).sort();
  if (!starts.length) return closed;
  const d = new Date(kstMillis(starts[0]) + 9 * 36e5), p = n => String(n).padStart(2, '0');
  return `아직 신청 시작 전이에요. ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}부터 신청할 수 있어요.`;
}

/** 한정 메뉴의 남은 잔 수(한정이 아니면 null). counts = 지금까지 잡힌 잔 수 {메뉴id: n} */
export const leftOf = (id, counts) => (LIMITS[id] == null ? null : Math.max(0, LIMITS[id] - (counts[id] || 0)));

/** 화면에 내려줄 메뉴: limit/left를 붙인다 */
export const menuWithStock = counts => MENU.map(m => ({ ...m, limit: LIMITS[m.id] ?? null, left: leftOf(m.id, counts) }));

export const soldOutMessage = id => `${menuOf(id).name}는 ${LIMITS[id]}잔 한정인데 품절됐어요. 다른 음료를 골라 주세요.`;

/** 미분류(0)는 한 팀이라도 열려 있으면 받는다 */
export const canOrder = (config, team, now = Date.now()) =>
  TEAMS[team] ? isOpen(config, team, now) : isOpen(config, 1, now) || isOpen(config, 2, now);

/** 이름만으로 정해지는 마감 팀. 보안 규칙(firestore.rules)과 같은 순서로 판단한다 */
export const deadlineTeam = (config, name) =>
  Object.hasOwn(config.deadline, name) ? config.deadline[name] : teamOf(name, rostersFromConfig(config));

function rostersFromConfig(config) {
  const out = { 1: [], 2: [] };
  for (const n of config.names) if (config.deadline[n]) out[config.deadline[n]].push(n);
  // 팀을 못 정하는 이름(동명이인·중복)도 이름 대조에는 필요하다 → 양쪽에 넣으면 미분류가 된다
  for (const n of config.names) if (!config.deadline[n]) { out[1].push(n); out[2].push(n); }
  return out;
}

/** 두 명단 → 주문 페이지에 공개할 이름 목록과 "이름 → 팀번호" */
export function publicRoster(rosters) {
  const names = allNames(rosters), deadline = {};
  for (const n of names) { const t = teamOf(n, rosters); if (t) deadline[n] = t; }
  return { names, deadline };
}
