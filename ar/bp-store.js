/* 음료 주문 저장소 (Firestore).
   bpPublic/config  : 이름 자동완성·마감 (누구나 읽기, 관리자만 쓰기)
   bpAdmin/roster   : 선발대·후발대 명단 (관리자만)
   bpOrders/{사람}  : 주문. 문서 이름이 "같은 사람" 대표 이름이라 1인 1잔이 보안 규칙에서도 지켜진다 */
import { collection, doc, getDocFromServer, getDocs, onSnapshot, query, where, runTransaction, serverTimestamp, Timestamp }
  from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { anonymousUser, explain } from './firebase.js';
import * as core from './bp-core.js';

const configRef = db => doc(db, 'bpPublic', 'config');
const rosterRef = db => doc(db, 'bpAdmin', 'roster');
const orderRef = (db, id) => doc(db, 'bpOrders', id);
const withDefaults = snap => ({ ...core.emptyConfig(), ...(snap.exists() ? snap.data() : {}) });
const millis = t => (t ? t.toMillis() : Date.now());

function checkedKey(name, names) {
  const key = core.personKey(name, names);
  if (!key) throw new Error('성함을 확인해 주세요.');
  return key;
}

// ---------- 주문자 (익명 로그인: 같은 폰·브라우저에서만 내 주문을 고칠 수 있다) ----------
export function orderStore(fb) {
  let config = core.emptyConfig();
  const CLOSED = '주문이 마감되었습니다. 관리자에게 문의해 주세요.';
  const duplicate = name => new Error(`이미 ${name} 님 이름으로 주문이 있어요. 한 사람당 한 잔만 주문할 수 있어요.\n바꾸려면 주문했던 폰의 '내 주문'에서 수정하거나 관리자에게 말씀해 주세요.`);

  async function loadConfig() {
    try { config = withDefaults(await getDocFromServer(configRef(fb.db))); }
    catch (error) { throw new Error(explain(error)); }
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
  /** 쓰기가 거절되면 마감 때문인지 같은 이름 때문인지 다시 확인해서 알려 준다 */
  async function write(name, teams, run) {
    try { await runTransaction(fb.db, async tx => run(tx)); }
    catch (error) {
      if (error.code !== 'permission-denied') throw new Error(explain(error));
      await loadConfig();
      if (teams.some(t => !core.canOrder(config, t))) throw new Error(CLOSED);
      throw duplicate(name);
    }
  }

  return {
    async menu() {
      await loadConfig();
      const windows = [1, 2].map(t => ({ open: core.isOpen(config, t), close_at: config.closeAt[t] || '' }));
      const deadline = Object.fromEntries(Object.entries(config.deadline).map(([n, t]) => [n, t - 1]));
      return { open: core.canOrder(config, 0), windows, deadline, roster: config.names, shot_price: core.SHOT_PRICE, menu: core.MENU };
    },
    async myOrders() {
      return (await rows()).map(o => ({
        id: o.id, name: o.name, item: o.item, temp: o.temp, shot: !!o.shot, picked: !!o.picked,
        item_name: core.menuOf(o.item)?.name || o.item,
        price: (() => { try { return core.priceOf(o.item, o.temp, o.shot); } catch { return 0; } })(),
        editable: !o.picked && core.canOrder(config, o.team || core.deadlineTeam(config, o.name))
      }));
    },
    async order({ name, item, temp, shot }) {
      name = core.cleanName(name);
      const price = core.priceOf(item, temp, shot);
      await loadConfig();
      const team = core.deadlineTeam(config, name);
      if (!core.canOrder(config, team)) throw new Error(CLOSED);
      const key = checkedKey(name, config.names);
      const user = await signIn();
      if ((await rows()).some(o => core.personKey(o.name, config.names) === key)) throw duplicate(name);
      await write(name, [team], tx => tx.set(orderRef(fb.db, key), {
        uid: user.uid, name, item, temp, shot: !!shot, team: 0, picked: false, memo: '',
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      }));
      return { id: key, price };
    },
    async update(id, { name, item, temp, shot }) {
      name = core.cleanName(name);
      core.priceOf(item, temp, shot);
      await loadConfig();
      const mine = await rows(), old = mine.find(o => o.id === id);
      if (!old) throw new Error('이 기기에서 한 주문만 수정할 수 있어요. 관리자에게 말씀해 주세요.');
      if (old.picked) throw new Error('이미 음료를 받아간 주문이라 수정할 수 없어요.');
      const oldTeam = old.team || core.deadlineTeam(config, old.name);
      if (!core.canOrder(config, oldTeam)) throw new Error('주문이 마감되어 수정할 수 없어요. 관리자에게 말씀해 주세요.');
      const key = checkedKey(name, config.names);
      const same = key === core.personKey(old.name, config.names);
      const team = same ? oldTeam : core.deadlineTeam(config, name);
      if (!core.canOrder(config, team)) throw new Error('그 이름의 주문은 마감되었어요. 관리자에게 말씀해 주세요.');
      if (!same && mine.some(o => o.id !== id && core.personKey(o.name, config.names) === key)) throw duplicate(name);
      const fields = { name, item, temp, shot: !!shot, updatedAt: serverTimestamp() };
      await write(name, [oldTeam, team], tx => {
        if (same || key === id) { tx.update(orderRef(fb.db, id), { ...fields, team: key === core.personKey(old.name, config.names) ? old.team : 0 }); return; }
        tx.delete(orderRef(fb.db, id));
        tx.set(orderRef(fb.db, key), { ...fields, uid: old.uid, team: 0, picked: false, memo: '', createdAt: serverTimestamp() });
      });
    },
    async cancel(id) {
      await loadConfig();
      try { await runTransaction(fb.db, async tx => tx.delete(orderRef(fb.db, id))); }
      catch (error) {
        throw new Error(error.code === 'permission-denied' ? '마감되었거나 이미 받아간 주문은 취소할 수 없어요. 관리자에게 말씀해 주세요.' : explain(error));
      }
    }
  };
}

// ---------- 관리자 ----------
export function adminStore(fb) {
  let orders = null, config = null, rosters = null, unsubscribe = [];

  function snapshot() {
    if (!orders || !config || !rosters) return null;
    const list = [...orders].sort((a, b) => millis(a.createdAt) - millis(b.createdAt)).map((o, seq) => {
      let price = 0; try { price = core.priceOf(o.item, o.temp, o.shot); } catch { /* 없는 메뉴는 0원 */ }
      return {
        id: o.id, seq, name: String(o.name), item: String(o.item), temp: o.temp, shot: o.shot ? 1 : 0, price, picked: o.picked ? 1 : 0,
        memo: o.memo || '', manualTeam: o.team || 0, team: o.team || core.teamOf(o.name, rosters),
        created_at: core.kstText(millis(o.createdAt)), updated_at: core.kstText(millis(o.updatedAt))
      };
    });
    return {
      orders: list, menu: core.MENU, teams: core.TEAMS, no_team: core.NO_TEAM, shot_price: core.SHOT_PRICE,
      open: { ...config.open }, open_now: { 1: core.isOpen(config, 1), 2: core.isOpen(config, 2) },
      close_at: { ...config.closeAt }, roster: rosters
    };
  }

  function stop() { unsubscribe.forEach(f => f()); unsubscribe = []; orders = config = rosters = null; }
  function start(onChange, onError) {
    stop();
    const fail = error => onError(explain(error));
    unsubscribe = [
      onSnapshot(collection(fb.db, 'bpOrders'), s => { orders = s.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); onChange(); }, fail),
      onSnapshot(configRef(fb.db), s => { config = withDefaults(s); onChange(); }, fail),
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
      const fields = { name, item: body.item, temp: body.temp, shot: !!body.shot, team, memo: String(body.memo || '').trim().slice(0, 100), updatedAt: serverTimestamp() };
      let old = null;
      if (action === 'update') {
        old = await tx.get(orderRef(db, body.id));
        if (!old.exists()) throw new Error('주문을 찾을 수 없습니다.');
        if (core.personKey(old.data().name, names) === key) { tx.update(old.ref, fields); return; }
      }
      // 같은 사람 문서가 이미 있으면 새 번호로 저장(관리자는 여러 잔을 넣을 수 있다)
      let ref = orderRef(db, key);
      if ((await tx.get(ref)).exists()) ref = doc(collection(db, 'bpOrders'));
      if (old) tx.delete(old.ref);
      tx.set(ref, { uid: 'admin', picked: false, createdAt: serverTimestamp(), ...(old ? old.data() : {}), ...fields });
    } else if (action === 'delete') {
      tx.delete(orderRef(db, body.id));
    } else if (action === 'pick') {
      tx.update(orderRef(db, body.id), { picked: !!body.picked });
    } else if (action === 'set_open' || action === 'set_close_at') {
      const team = checkTeam(body.team), next = withDefaults(await tx.get(configRef(db)));
      if (action === 'set_open') next.open = { ...next.open, [team]: !!body.open };
      else {
        const c = String(body.close_at || '').trim().replace('T', ' ').slice(0, 16);
        if (c && (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(c) || Number.isNaN(core.kstMillis(c)))) throw new Error('마감 시각 형식이 잘못됐어요.');
        next.closeAt = { ...next.closeAt, [team]: c };
        next.closeTs = { ...next.closeTs, [team]: c ? Timestamp.fromMillis(core.kstMillis(c)) : null };
      }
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
