/* 선물현황 저장소 (Firestore).
   presentPublic/state : 누구나 보는 현황 (관리자만 쓰기)
   presentAdmin/state  : 전체 상태 (관리자만)
   bpAdmin/roster      : 음료 주문 관리자 화면에서 넣은 명단 (관리자만) */
import { doc, onSnapshot, runTransaction } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { explain } from './firebase.js';
import { kstText } from './bp-core.js';
import * as core from './present-core.js';

export function presentStore(fb) {
  const publicRef = doc(fb.db, 'presentPublic', 'state');
  const adminRef = doc(fb.db, 'presentAdmin', 'state');
  const rosterRef = doc(fb.db, 'bpAdmin', 'roster');
  let defaultsPromise;

  // 아직 아무것도 저장하지 않았으면 백업해 둔 선물 목록에서 시작한다
  const defaults = () => defaultsPromise ||= fetch('../backup/gifts.json')
    .then(r => { if (!r.ok) throw new Error('선물 목록(backup/gifts.json)을 읽지 못했습니다.'); return r.json(); })
    .catch(error => { defaultsPromise = null; throw error; });
  const rosterOf = snap => { const d = snap.data() || {}; return core.linkedRoster({ 1: d.t1, 2: d.t2 }); };
  const stamp = () => kstText(Date.now());

  return {
    watchPublic(onData, onError) {
      return onSnapshot(publicRef, async snap => {
        try { onData(snap.exists() ? snap.data() : core.publicView(core.initialState(await defaults()))); }
        catch (error) { onError(error.message); }
      }, error => onError(explain(error)));
    },

    watchAdmin(onData, onError) {
      let state, roster;
      const emit = () => { if (state && roster) onData(core.adminView(state, roster), core.syncMembers(structuredClone(state), roster)); };
      const fail = error => onError(explain(error));
      const stops = [
        onSnapshot(adminRef, async snap => {
          try { state = snap.exists() ? snap.data() : core.initialState(await defaults()); emit(); }
          catch (error) { onError(error.message); }
        }, fail),
        onSnapshot(rosterRef, snap => { roster = rosterOf(snap); emit(); }, fail)
      ];
      return () => stops.forEach(f => f());
    },

    /** 확인 후 저장 사이에 다른 변경이 끼어들지 않게 트랜잭션으로. 공개 현황도 함께 갱신한다 */
    async mutate(body) {
      const seed = await defaults();
      try {
        return await runTransaction(fb.db, async tx => {
          const saved = await tx.get(adminRef), roster = rosterOf(await tx.get(rosterRef));
          const next = core.applyAction(saved.exists() ? saved.data() : core.initialState(seed), body, roster, stamp());
          tx.set(adminRef, next);
          tx.set(publicRef, core.publicView(next));
          return core.adminView(next, roster);
        });
      } catch (error) { throw new Error(explain(error)); }
    }
  };
}
