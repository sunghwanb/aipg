/* 음료 주문 저장소 (Firestore).
   bpPublic/config  : 이름 자동완성·마감 (누구나 읽기, 관리자만 쓰기)
   bpAdmin/roster   : 선발대·후발대 명단 (관리자만)
   bpStock/count    : 한정 메뉴로 잡힌 잔 수 {메뉴id: n} (누구나 읽기). 주문과 같은 트랜잭션에서만 바꾼다
   bpOrders/{사람}  : 주문. 문서 이름이 "같은 사람" 대표 이름이라 1인 1잔이 보안 규칙에서도 지켜진다 */
import { collection, doc, getDocFromServer, getDocs, onSnapshot, query, where, runTransaction, serverTimestamp, Timestamp }
  from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { anonymousUser, explain } from './firebase.js';
import * as core from './bp-core.js';

const configRef = db => doc(db, 'bpPublic', 'config');
const rosterRef = db => doc(db, 'bpAdmin', 'roster');
const stockRef = db => doc(db, 'bpStock', 'count');
const orderRef = (db, id) => doc(db, 'bpOrders', id);
const withDefaults = snap => ({ ...core.emptyConfig(), ...(snap.exists() ? snap.data() : {}) });
const millis = t => (t ? t.toMillis() : Date.now());
/** 카운터 문서 → 한정 메뉴마다 숫자가 있는 객체 */
const stockOf = snap => Object.fromEntries(Object.keys(core.LIMITS).map(id => [id, Math.max(0, Number(snap.exists() ? snap.data()[id] : 0) || 0)]));

/** 주문이 메뉴 before → after로 바뀌는 만큼 한정 메뉴 카운터를 같은 트랜잭션에서 맞춘다(null = 주문 없음).
    트랜잭션 안에서 읽고 쓰므로 동시에 눌러도 한도를 넘지 않는다. 쓰기보다 먼저 불러야 한다 */
async function moveStock(db, tx, before, after) {
  if (before === after) return;
  const gain = core.LIMITS[after] != null ? after : null, lose = core.LIMITS[before] != null ? before : null;
  if (!gain && !lose) return;
  const next = stockOf(await tx.get(stockRef(db)));
  if (lose) next[lose] = Math.max(0, next[lose] - 1);
  if (gain) {
    if (next[gain] >= core.LIMITS[gain]) throw new Error(core.soldOutMessage(gain));
    next[gain] += 1;
  }
  tx.set(stockRef(db), next);
}

function checkedKey(name, names) {
  const key = core.personKey(name, names);
  if (!key) throw new Error('성함을 확인해 주세요.');
  return key;
}

// ---------- 주문자 (익명 로그인: 같은 폰·브라우저에서만 내 주문을 고칠 수 있다) ----------
export function orderStore(fb) {
  let config = core.emptyConfig(), counts = stockOf({ exists: () => false });
  const CLOSED = '주문이 마감되었습니다. 관리자에게 문의해 주세요.';
  const duplicate = name => new Error(`이미 ${name} 님 이름으로 주문이 있어요. 한 사람당 한 잔만 주문할 수 있어요.\n바꾸려면 주문했던 폰의 '내 주문'에서 수정하거나 관리자에게 말씀해 주세요.`);
  const refuse = (teams, closed = CLOSED) => new Error(core.refusal(config, teams, closed));

  async function loadConfig() {
    try {
      const [c, s] = await Promise.all([getDocFromServer(configRef(fb.db)), getDocFromServer(stockRef(fb.db))]);
      config = withDefaults(c); counts = stockOf(s);
    } catch (error) { throw new Error(explain(error)); }
    return config;
  }
  const signIn = () => anonymousUser(fb).catch(error => { throw new Error(explain(error)); });
  async function rows() {
    const user = await signIn();
    try {
      const snap = await getDocs(query(collection(fb.db, 'bpOrders'), where('uid', '==', user.uid)));
      return snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => millis(a.createdAt) - millis(b.createdAt));
    } catch (error) { throw new Error(explain(error)); }
  }
  /** 쓰기가 거절되면 마감·시작 전 때문인지, 품절인지, 같은 이름 때문인지 다시 확인해서 알려 준다 */
  async function write(name, teams, item, run) {
    try { await runTransaction(fb.db, async tx => run(tx)); }
    catch (error) {
      if (error.code !== 'permission-denied') throw new Error(explain(error));
      await loadConfig();
      if (teams.some(t => !core.canOrder(config, t))) throw refuse(teams);
      if (core.LIMITS[item] != null && !core.leftOf(item, counts)) throw new Error(core.soldOutMessage(item));
      throw duplicate(name);
    }
  }

  return {
    async menu() {
      await loadConfig();
      const windows = [1, 2].map(t => ({ on: !!config.open[t], open_at: config.openAt[t] || '', close_at: config.closeAt[t] || '' }));
      const deadline = Object.fromEntries(Object.entries(config.deadline).map(([n, t]) => [n, t - 1]));
      return { windows, deadline, roster: config.names, shot_price: core.SHOT_PRICE, cups: core.CUPS, menu: core.menuWithStock(counts) };
    },
    async myOrders() {
      return (await rows()).map(o => ({
        id: o.id, name: o.name, item: o.item, temp: o.temp, shot: !!o.shot, cup: o.cup || '', picked: !!o.picked,
        item_name: core.menuOf(o.item)?.name || o.item,
        price: (() => { try { return core.priceOf(o.item, o.temp, o.shot); } catch { return 0; } })(),
        editable: !o.picked && core.canOrder(config, o.team || core.deadlineTeam(config, o.name))
      }));
    },
    async order({ name, item, temp, shot, cup }) {
      name = core.cleanName(name);
      const price = core.priceOf(item, temp, shot);
      cup = core.cleanCup(cup, true);
      await loadConfig();
      const team = core.deadlineTeam(config, name);
      if (!core.canOrder(config, team)) throw refuse([team]);
      if (core.LIMITS[item] != null && !core.leftOf(item, counts)) throw new Error(core.soldOutMessage(item));
      const key = checkedKey(name, config.names);
      const user = await signIn();
      if ((await rows()).some(o => core.personKey(o.name, config.names) === key)) throw duplicate(name);
      await write(name, [team], item, async tx => {
        await moveStock(fb.db, tx, null, item);
        tx.set(orderRef(fb.db, key), {
          uid: user.uid, name, item, temp, shot: !!shot, cup, team: 0, picked: false, memo: '',
          createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
      });
      return { id: key, price };
    },
    async update(id, { name, item, temp, shot, cup }) {
      name = core.cleanName(name);
      core.priceOf(item, temp, shot);
      cup = core.cleanCup(cup, true);
      await loadConfig();
      const mine = await rows(), old = mine.find(o => o.id === id);
      if (!old) throw new Error('이 기기에서 한 주문만 수정할 수 있어요. 관리자에게 말씀해 주세요.');
      if (old.picked) throw new Error('이미 음료를 받아간 주문이라 수정할 수 없어요.');
      const oldTeam = old.team || core.deadlineTeam(config, old.name);
      if (!core.canOrder(config, oldTeam)) throw refuse([oldTeam], '주문이 마감되어 수정할 수 없어요. 관리자에게 말씀해 주세요.');
      const key = checkedKey(name, config.names);
      const same = key === core.personKey(old.name, config.names);
      const team = same ? oldTeam : core.deadlineTeam(config, name);
      if (!core.canOrder(config, team)) throw refuse([team], '그 이름의 주문은 마감되었어요. 관리자에게 말씀해 주세요.');
      if (!same && mine.some(o => o.id !== id && core.personKey(o.name, config.names) === key)) throw duplicate(name);
      // 이미 그 메뉴인 주문의 수정(컵·이름 변경)은 한도와 상관없이 된다
      if (item !== old.item && core.LIMITS[item] != null && !core.leftOf(item, counts)) throw new Error(core.soldOutMessage(item));
      const fields = { name, item, temp, shot: !!shot, cup, updatedAt: serverTimestamp() };
      await write(name, [oldTeam, team], item, async tx => {
        await moveStock(fb.db, tx, old.item, item);
        if (same || key === id) { tx.update(orderRef(fb.db, id), { ...fields, team: key === core.personKey(old.name, config.names) ? old.team : 0 }); return; }
        tx.delete(orderRef(fb.db, id));
        tx.set(orderRef(fb.db, key), { ...fields, uid: old.uid, team: 0, picked: false, memo: '', createdAt: serverTimestamp() });
      });
    },
    async cancel(id) {
      await loadConfig();
      const old = (await rows()).find(o => o.id === id);
      try {
        await runTransaction(fb.db, async tx => {
          const snap = await tx.get(orderRef(fb.db, id));
          if (snap.exists()) await moveStock(fb.db, tx, snap.data().item, null);
          tx.delete(orderRef(fb.db, id));
        });
      } catch (error) {
        if (error.code !== 'permission-denied') throw new Error(explain(error));
        const team = old ? old.team || core.deadlineTeam(config, old.name) : 0;
        throw new Error(core.refusal(config, [team], '마감되었거나 이미 받아간 주문은 취소할 수 없어요. 관리자에게 말씀해 주세요.'));
      }
    }
  };
}

// ---------- 관리자 ----------
export function adminStore(fb) {
  let orders = null, config = null, rosters = null, stock = null, unsubscribe = [];

  function snapshot() {
    if (!orders || !config || !rosters || !stock) return null;
    const list = [...orders].sort((a, b) => millis(a.createdAt) - millis(b.createdAt)).map((o, seq) => {
      let price = 0; try { price = core.priceOf(o.item, o.temp, o.shot); } catch { /* 없는 메뉴는 0원 */ }
      return {
        id: o.id, seq, name: String(o.name), item: String(o.item), temp: o.temp, shot: o.shot ? 1 : 0, cup: o.cup || '', price, picked: o.picked ? 1 : 0,
        memo: o.memo || '', manualTeam: o.team || 0, team: o.team || core.teamOf(o.name, rosters),
        created_at: core.kstText(millis(o.createdAt)), updated_at: core.kstText(millis(o.updatedAt))
      };
    });
    // 관리자는 주문 전체를 볼 수 있으니 남은 잔 수는 실제 주문 수로 센다. 손님 화면이 쓰는 카운터와 다르면 stock_drift에 알린다
    const actual = {};
    for (const o of list) actual[o.item] = (actual[o.item] || 0) + 1;
    const drift = Object.keys(core.LIMITS).filter(id => (actual[id] || 0) !== stock[id]).map(id => ({ id, counter: stock[id], actual: actual[id] || 0 }));
    return {
      orders: list, menu: core.menuWithStock(actual), cups: core.CUPS, teams: core.TEAMS, no_team: core.NO_TEAM, shot_price: core.SHOT_PRICE,
      open: { ...config.open }, state: { 1: core.stateOf(config, 1), 2: core.stateOf(config, 2) },
      open_at: { ...config.openAt }, close_at: { ...config.closeAt }, roster: rosters, stock_drift: drift
    };
  }

  function stop() { unsubscribe.forEach(f => f()); unsubscribe = []; orders = config = rosters = stock = null; }
  function start(onChange, onError) {
    stop();
    const fail = error => onError(explain(error));
    unsubscribe = [
      onSnapshot(collection(fb.db, 'bpOrders'), s => { orders = s.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); onChange(); }, fail),
      onSnapshot(configRef(fb.db), s => { config = withDefaults(s); onChange(); }, fail),
      onSnapshot(stockRef(fb.db), s => { stock = stockOf(s); onChange(); }, fail),
      onSnapshot(rosterRef(fb.db), s => { const d = s.data() || {}; rosters = { 1: d.t1 || [], 2: d.t2 || [] }; onChange(); }, fail)
    ];
  }

  const readRosters = async tx => { const d = (await tx.get(rosterRef(fb.db))).data() || {}; return { 1: d.t1 || [], 2: d.t2 || [] }; };
  const checkTeam = t => { if (!core.TEAMS[t]) throw new Error('잘못된 주문 구분입니다.'); return t; };

  async function apply(tx, body) {
    const { db } = fb, action = body.action;
    if (action === 'add' || action === 'update') {
      const name = core.cleanName(body.name);
      core.priceOf(body.item, body.temp, body.shot);
      const team = body.team ? checkTeam(body.team) : 0;
      const names = core.allNames(await readRosters(tx)), key = checkedKey(name, names);
      const cup = core.cleanCup(body.cup, false);   // 관리자는 '선택 안 함'도 가능
      const fields = { name, item: body.item, temp: body.temp, shot: !!body.shot, cup, team, memo: String(body.memo || '').trim().slice(0, 100), updatedAt: serverTimestamp() };
      let old = null;
      if (action === 'update') {
        old = await tx.get(orderRef(db, body.id));
        if (!old.exists()) throw new Error('주문을 찾을 수 없습니다.');
      }
      const same = !!old && core.personKey(old.data().name, names) === key;
      // 같은 사람 문서가 이미 있으면 새 번호로 저장(관리자는 여러 잔을 넣을 수 있다)
      let ref = null;
      if (!same) {
        ref = orderRef(db, key);
        if ((await tx.get(ref)).exists()) ref = doc(collection(db, 'bpOrders'));
      }
      await moveStock(db, tx, old ? old.data().item : null, body.item);   // 읽기는 여기까지, 이 아래는 쓰기만
      if (same) { tx.update(old.ref, fields); return; }
      if (old) tx.delete(old.ref);
      tx.set(ref, { uid: 'admin', picked: false, createdAt: serverTimestamp(), ...(old ? old.data() : {}), ...fields });
    } else if (action === 'delete') {
      const old = await tx.get(orderRef(db, body.id));
      if (old.exists()) await moveStock(db, tx, old.data().item, null);
      tx.delete(orderRef(db, body.id));
    } else if (action === 'fix_stock') {
      // 손님 화면이 쓰는 카운터를 실제 주문 수에 맞춘다(관리자 화면이 센 값을 보낸다)
      const counts = Object.fromEntries(Object.keys(core.LIMITS).map(id => [id, Math.min(core.LIMITS[id], Math.max(0, Math.trunc(Number(body.counts?.[id]) || 0)))]));
      tx.set(stockRef(db), counts);
    } else if (action === 'pick') {
      tx.update(orderRef(db, body.id), { picked: !!body.picked });
    } else if (action === 'set_open') {
      const team = checkTeam(body.team), next = withDefaults(await tx.get(configRef(db)));
      next.open = { ...next.open, [team]: !!body.open };
      tx.set(configRef(db), next);
    } else if (action === 'set_window') {
      // 신청 시작·마감: 보낸 칸만 바꾼다('' = 해제)
      const team = checkTeam(body.team), next = withDefaults(await tx.get(configRef(db)));
      const val = { open_at: next.openAt[team] || '', close_at: next.closeAt[team] || '' };
      for (const [k, ko] of [['open_at', '시작'], ['close_at', '마감']]) {
        if (!(k in body)) continue;
        const c = typeof body[k] === 'string' ? body[k].trim().replace('T', ' ').slice(0, 16) : '';
        if (c && (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(c) || Number.isNaN(core.kstMillis(c)))) throw new Error(`신청 ${ko} 시각 형식이 잘못됐어요.`);
        val[k] = c;
      }
      if (val.open_at && val.close_at && val.open_at >= val.close_at) throw new Error('신청 시작은 마감보다 앞선 시각이어야 해요.');
      const ts = c => (c ? Timestamp.fromMillis(core.kstMillis(c)) : null);
      next.openAt = { ...next.openAt, [team]: val.open_at };
      next.openTs = { ...next.openTs, [team]: ts(val.open_at) };
      next.closeAt = { ...next.closeAt, [team]: val.close_at };
      next.closeTs = { ...next.closeTs, [team]: ts(val.close_at) };
      tx.set(configRef(db), next);
    } else if (action === 'set_roster') {
      const team = checkTeam(body.team);
      const names = [...new Set((body.names || []).map(n => String(n).replace(/\s+/g, ' ').trim()).filter(n => n && n.length <= 20))].slice(0, 300);
      const next = { ...(await readRosters(tx)), [team]: names };
      const nextConfig = { ...withDefaults(await tx.get(configRef(db))), ...core.publicRoster(next) };
      tx.set(rosterRef(db), { t1: next[1], t2: next[2] });
      tx.set(configRef(db), nextConfig);
    } else throw new Error('알 수 없는 요청입니다.');
  }

  return {
    start, stop, snapshot,
    async run(body) {
      try { await runTransaction(fb.db, tx => apply(tx, body)); }
      catch (error) { throw new Error(explain(error)); }
    }
  };
}
