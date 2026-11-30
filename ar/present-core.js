/* 선물현황의 계산·검증 규칙 (present_api.php를 옮긴 것). 화면·Firebase와 무관한 계산만 둔다.
   저장 형태: { nextId, gifts:[], teams:[{id,name,sort_order,limits:{선물id:최대},members:[{member_key,member_name,source_team,member_order,gift_id}]}], swaps:[] } */
export const SOURCE_NAMES = { 1: '선발대', 2: '후발대' };

const fail = message => { throw new Error(message); };
const intIn = (v, message) => {
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 999) fail(message);
  return n;
};
function cleanName(value, label, max = 30) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name || [...name].length > max) fail(`${label}은(는) 1~${max}자로 입력해 주세요.`);
  return name;
}

/** 처음 시작할 때의 상태. defaults = backup/gifts.json */
export function initialState(defaults = []) {
  const gifts = defaults.map((g, i) => ({ id: i + 1, name: g.name, total: g.total, sort_order: g.sort_order, default_max: g.default_max ?? null, image: g.image ?? null }));
  return { nextId: gifts.length + 1, gifts, teams: [], swaps: [] };
}

/** 음료 주문 명단 → 팀원 후보 */
export function linkedRoster(rosters) {
  const out = [];
  for (const team of [1, 2]) (rosters[team] || []).forEach((raw, index) => {
    const name = String(raw).trim();
    if (name) out.push({ key: `${team}:${name}`, name, source_team: team, source_name: SOURCE_NAMES[team], source_order: index });
  });
  return out;
}

/** 명단에서 선발↔후발로 옮긴 사람은 열쇠가 바뀐다. 같은 이름이 명단에 한 명뿐이면 팀 구성·배정을 새 열쇠로 옮긴다 */
export function syncMembers(state, roster) {
  if (!roster.length) return false;
  const keys = new Set(roster.map(r => r.key));
  const members = state.teams.flatMap(t => t.members);
  const used = new Set(members.map(m => m.member_key));
  let changed = false;
  for (const m of members) {
    if (keys.has(m.member_key)) continue;
    const same = roster.filter(r => r.name === m.member_name);
    if (same.length !== 1 || used.has(same[0].key)) continue;
    const next = same[0];
    for (const s of state.swaps) for (const col of ['member_a', 'member_b']) if (s[col] === m.member_key) s[col] = next.key;
    m.member_key = next.key; m.source_team = next.source_team;
    used.add(next.key); changed = true;
  }
  return changed;
}

const allMembers = state => state.teams.flatMap(team => team.members.map(member => ({ team, member })));
const findMember = (state, key) => allMembers(state).find(x => x.member.member_key === key);
const assignedCount = (state, giftId) => allMembers(state).filter(x => x.member.gift_id === giftId).length;
const usedIn = (team, giftId, exceptKey) => team.members.filter(m => m.gift_id === giftId && m.member_key !== exceptKey).length;

/** 두 사람이 지금도 교환 직후의 선물을 갖고 있어야 되돌릴 수 있다 */
function canUndo(state, swap) {
  const a = findMember(state, swap.member_a)?.member.gift_id, b = findMember(state, swap.member_b)?.member.gift_id;
  return a === swap.gift_b && b === swap.gift_a;
}

/** 변경 하나를 적용한 새 상태를 돌려준다. 규칙에 어긋나면 오류를 던지고 원본은 그대로 둔다 */
export function applyAction(original, body, roster, now) {
  const state = structuredClone(original);
  syncMembers(state, roster);
  const gift = id => state.gifts.find(g => g.id === id);
  const team = id => state.teams.find(t => t.id === id);
  const action = body.action;

  if (action === 'sync') {
    // 명단 맞추기만
  } else if (action === 'save_gift') {
    const id = Number(body.id || 0), name = cleanName(body.name, '선물 이름', 60);
    const total = intIn(body.total, '선물 수량은 0~999개로 입력해 주세요.');
    if (state.gifts.some(g => g.id !== id && g.name === name)) fail('같은 이름이 이미 등록되어 있습니다.');
    if (id) {
      if (!gift(id)) fail('선물을 찾을 수 없습니다.');
      if (total < assignedCount(state, id)) fail('이미 배정된 수량보다 총수량을 작게 정할 수 없습니다.');
      Object.assign(gift(id), { name, total });
    } else {
      const sort = Math.max(0, ...state.gifts.map(g => g.sort_order)) + 1;
      state.gifts.push({ id: state.nextId++, name, total, sort_order: sort, default_max: null, image: null });
    }
  } else if (action === 'delete_gift') {
    const id = Number(body.id || 0);
    if (assignedCount(state, id)) fail('배정된 사람이 있는 선물은 삭제할 수 없습니다.');
    state.gifts = state.gifts.filter(g => g.id !== id);
    state.teams.forEach(t => delete t.limits[id]);
  } else if (action === 'save_team') {
    const id = Number(body.id || 0), name = cleanName(body.name, '팀 이름');
    const keys = [...new Set((body.member_keys || []).map(String))];
    if (!keys.length || keys.length > 30) fail('팀원은 1~30명으로 선택해 주세요.');
    let target = team(id);
    if (id && !target) fail('팀을 찾을 수 없습니다.');
    if (state.teams.some(t => t.id !== id && t.name === name)) fail('같은 이름이 이미 등록되어 있습니다.');
    const available = new Map(roster.map(r => [r.key, { member_name: r.name, source_team: r.source_team }]));
    // 이 팀에 이미 있는 사람은 명단에서 빠졌어도 그대로 둘 수 있다
    for (const m of target?.members || []) if (!available.has(m.member_key)) available.set(m.member_key, m);
    for (const key of keys) {
      if (!available.has(key)) fail('현재 명단에 없는 멤버가 포함되어 있습니다.');
      const other = findMember(state, key);
      if (other && other.team !== target) fail('이미 다른 팀에 포함된 멤버가 있습니다.');
    }
    if (!target) {
      target = { id: state.nextId++, name, sort_order: Math.max(0, ...state.teams.map(t => t.sort_order)) + 1, limits: {}, members: [] };
      state.teams.push(target);
    }
    const before = new Map(target.members.map(m => [m.member_key, m]));
    target.name = name;
    target.members = keys.map((key, order) => ({
      member_key: key, member_name: available.get(key).member_name, source_team: available.get(key).source_team,
      member_order: order, gift_id: before.get(key)?.gift_id ?? null
    }));
  } else if (action === 'delete_team') {
    state.teams = state.teams.filter(t => t.id !== Number(body.id || 0));
  } else if (action === 'set_defaults') {
    for (const [key, value] of Object.entries(body.defaults || {})) {
      const giftId = Number(key), target = gift(giftId);
      const next = value === '' || value === null ? null : intIn(value, '기본 제한 수량은 0~999개로 입력해 주세요.');
      if (!target) continue;
      // 기본값을 따르는 팀 가운데 이미 더 많이 받은 팀이 있으면 그보다 낮출 수 없다
      const over = state.teams.filter(t => t.limits[giftId] === undefined)
        .map(t => ({ name: t.name, used: usedIn(t, giftId) })).sort((a, b) => b.used - a.used)[0];
      if (over?.used && (next ?? 0) < over.used && (next ?? 0) < (target.default_max ?? 0))
        fail(`${over.name}에서 이미 ${over.used}명이 받은 선물이라 기본 제한을 그보다 작게 정할 수 없습니다.`);
      target.default_max = next;
    }
  } else if (action === 'set_limits') {
    const target = team(Number(body.team_id || 0));
    if (!target) fail('팀을 찾을 수 없습니다.');
    for (const [key, value] of Object.entries(body.limits || {})) {
      const giftId = Number(key), max = intIn(value, '팀별 제한 수량이 올바르지 않습니다.'), g = gift(giftId);
      if (!g) fail('선물을 찾을 수 없습니다.');
      const oldMax = target.limits[giftId] ?? g.default_max ?? 0;
      // 교환으로 이미 제한을 넘은 선물은 그대로 저장할 수 있고, 새로 낮추는 것만 막는다
      if (max < usedIn(target, giftId) && max < oldMax) fail('이미 배정된 수량보다 팀 제한을 작게 정할 수 없습니다.');
      // 기본값과 같으면 따로 저장하지 않는다(나중에 기본값을 바꾸면 함께 바뀌도록)
      if (max === (g.default_max ?? 0)) delete target.limits[giftId]; else target.limits[giftId] = max;
    }
  } else if (action === 'assign') {
    const key = String(body.member_key || ''), giftId = Number(body.gift_id || 0), found = findMember(state, key);
    if (!found) fail('팀원을 찾을 수 없습니다.');
    if (!giftId) found.member.gift_id = null;
    else {
      const g = gift(giftId);
      if (!g) fail('선물을 찾을 수 없습니다.');
      if (found.member.gift_id !== giftId && g.total - assignedCount(state, giftId) <= 0) fail('남은 선물이 없습니다.');
      const max = found.team.limits[giftId] ?? g.default_max;
      if (max === null || max === undefined) fail('이 팀의 선물 제한 수량을 먼저 설정해 주세요.');
      if (usedIn(found.team, giftId, key) >= max) fail('이 팀에서 선택할 수 있는 해당 선물 수량을 모두 사용했습니다.');
      found.member.gift_id = giftId;
    }
  } else if (action === 'swap') {
    const a = String(body.member_a || ''), b = String(body.member_b || '');
    if (!a || !b || a === b) fail('서로 다른 두 사람을 선택해 주세요.');
    const ma = findMember(state, a)?.member, mb = findMember(state, b)?.member;
    if (!ma?.gift_id || !mb?.gift_id) fail('두 사람 모두 선물이 배정되어 있어야 교환할 수 있습니다.');
    const ga = ma.gift_id, gb = mb.gift_id;
    if (ga === gb) fail('두 사람이 같은 선물이라 교환할 필요가 없습니다.');
    ma.gift_id = gb; mb.gift_id = ga;
    state.swaps.unshift({ id: state.nextId++, member_a: a, member_b: b, name_a: ma.member_name, name_b: mb.member_name,
      gift_a: ga, gift_b: gb, gift_a_name: gift(ga).name, gift_b_name: gift(gb).name, created_at: now, undone_at: null });
    state.swaps = state.swaps.slice(0, 100);
  } else if (action === 'undo_swap') {
    const swap = state.swaps.find(s => s.id === Number(body.id || 0));
    if (!swap) fail('교환 기록을 찾을 수 없습니다.');
    if (swap.undone_at !== null) fail('이미 취소한 교환입니다.');
    if (!canUndo(state, swap)) fail('교환한 뒤에 선물이 다시 바뀌어 취소할 수 없습니다. 나중에 한 교환부터 취소해 주세요.');
    findMember(state, swap.member_a).member.gift_id = swap.gift_a;
    findMember(state, swap.member_b).member.gift_id = swap.gift_b;
    swap.undone_at = now;
  } else fail('알 수 없는 요청입니다.');

  return state;
}

function views(state) {
  const gifts = [...state.gifts]
    .sort((a, b) => !a.image - !b.image || a.sort_order - b.sort_order || a.id - b.id)
    .map(g => { const assigned = assignedCount(state, g.id); return { ...g, assigned, remaining: g.total - assigned }; });
  const names = Object.fromEntries(gifts.map(g => [g.id, g.name]));
  // "1팀"~"10팀"은 만든 순서와 상관없이 번호순, 그 밖의 이름은 뒤에 만든 순서대로
  const number = t => Number(t.name.match(/^(\d+)\s*팀$/)?.[1] ?? Infinity);
  const teams = [...state.teams]
    .sort((a, b) => a.sort_order - b.sort_order)
    .sort((a, b) => (number(a) === number(b) ? 0 : number(a) < number(b) ? -1 : 1))
    .map(team => {
      const members = [...team.members]
        .sort((a, b) => a.member_order - b.member_order || a.source_team - b.source_team || a.member_name.localeCompare(b.member_name, 'ko'))
        .map(m => ({ member_key: m.member_key, member_name: m.member_name, source_team: m.source_team, gift_id: m.gift_id, gift_name: names[m.gift_id] ?? null }));
      const limits = {};
      for (const [id, max] of Object.entries(team.limits)) limits[id] = { max, used: usedIn(team, Number(id)) };
      // 팀에서 따로 정하지 않은 선물은 기본 제한을 따른다
      for (const g of gifts) if (g.default_max !== null) limits[g.id] ??= { max: g.default_max, used: usedIn(team, g.id), inherited: true };
      // 선물 교환으로 제한이 없던 선물이 팀에 들어와도 사용 수량이 보이게
      for (const m of team.members) if (m.gift_id) limits[m.gift_id] ??= { max: 0, used: usedIn(team, m.gift_id) };
      return { id: team.id, name: team.name, sort_order: team.sort_order, members, limits };
    });
  return { gifts, teams };
}

/** 누구나 보는 화면용: 선발/후발과 팀원 열쇠(앞자리에 팀 번호가 있다)는 뺀다 */
export function publicView(state) {
  const { gifts, teams } = views(state);
  return {
    gifts: gifts.map(({ id, name, total, remaining, image }) => ({ id, name, total, remaining, image })),
    teams: teams.map(t => ({ id: t.id, name: t.name, members: t.members.map(({ member_name, gift_id, gift_name }) => ({ member_name, gift_id, gift_name })) }))
  };
}

export function adminView(original, roster) {
  const state = structuredClone(original);
  syncMembers(state, roster);
  const { gifts, teams } = views(state);
  const membership = new Map(teams.flatMap(t => t.members.map(m => [m.member_key, t.id])));
  const linked = roster.map(m => ({ ...m, team_id: membership.get(m.key) ?? null }));
  const inRoster = new Set(linked.map(m => m.key));
  // 명단에서 빠진(이름을 고친) 팀원도 관리 화면에 보여준다. 조용히 사라지면 팀 저장 때 배정까지 지워진다
  for (const t of teams) for (const m of t.members) if (!inRoster.has(m.member_key)) linked.push({
    key: m.member_key, name: m.member_name, source_team: m.source_team, source_name: SOURCE_NAMES[m.source_team] || '',
    source_order: 999, team_id: t.id, missing: true
  });
  const swaps = state.swaps.slice(0, 20).map(s => ({
    id: s.id, name_a: s.name_a, name_b: s.name_b, gift_a: s.gift_a_name, gift_b: s.gift_b_name,
    created_at: s.created_at, undone_at: s.undone_at, can_undo: s.undone_at === null && canUndo(state, s)
  }));
  return { admin: true, gifts, teams, roster: linked, swaps };
}
