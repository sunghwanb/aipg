/* 친목회 BLACK PAPER 음료 주문 폼 — blackpaper.html 하나(2026-11-30: 선발대/후발대는 서버가 이름으로 나누고 주문자에겐 안 보인다).
   GitHub Pages용: 메뉴·가격은 bp-core.js, 저장은 Firestore(bp-store.js).
   주문하면 이 브라우저의 익명 계정 앞으로 저장 → 마감 전까지 "내 주문"에서 직접 수정/취소.
   2026-10-28: 이름 칸에 명단 자동완성, 자동 마감 시각 안내(남은 시간)·시각 지나면 화면에서도 마감.
   2026-12-01: 이용 방식(TAKEOUT/카페) 선택 필수, 한정 메뉴는 남은 잔 수 표시·품절이면 버튼 비활성(15초마다 확인).
   2026-12-01: 신청 시작 전에는 메뉴만 보이고, 시작 시각이 되면 새로고침 없이 주문이 열린다. */
import { connect } from './firebase.js';
import { orderStore } from './bp-store.js';

  const store = orderStore(connect('ar-order'));
  const STORE = 'bp_my';
  const $ = id => document.getElementById(id);
  const won = n => n.toLocaleString('ko-KR') + '원';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let MENU = [], SHOT = 500, OPEN = true, sel = null; // sel = {id, temp}
  let CUPS = {}, cup = '';  // cup: 'paper'(TAKEOUT) | 'glass'(카페)
  let phase = '';           // 전체 상태 'before' | 'open' | 'closed'
  let editing = null;   // 수정 중인 내 주문 {id, token, ...}
  let mine = [];        // 서버에서 확인된 내 주문들
  let ROSTER = [], WINDOWS = [], DEADLINE = {};

  const tempLabel = t => (t === 'ICE' ? '아이스' : '따뜻한');
  const item = () => sel && MENU.find(m => m.id === sel.id);
  const shotOn = () => $('shot') && $('shot').checked;
  function price() {
    const m = item(); if (!m) return 0;
    return (sel.temp === 'ICE' ? m.ice : m.hot) + (shotOn() && m.shot ? SHOT : 0);
  }
  function selText() {
    const m = item(); if (!m) return '';
    return `${tempLabel(sel.temp)} ${m.name}${shotOn() && m.shot ? ' + 샷 추가' : ''}`;
  }
  const orderText = o => `${tempLabel(o.temp)} ${o.item_name}${o.shot ? ' + 샷 추가' : ''}`;
  const cupText = c => CUPS[c] || '이용 방식 미선택';
  // 품절: 한정 메뉴가 다 찼을 때. 이미 그 음료인 내 주문을 수정하는 중이면 계속 고를 수 있다
  const soldOut = m => m.limit != null && m.left <= 0 && !(editing && editing.item === m.id);
  function setCup(c) {
    cup = c;
    document.querySelectorAll('[data-cup]').forEach(b => { const on = b.dataset.cup === c; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  }

  // ---------- 내 주문 ----------
  async function loadMine() {
    try {
      mine = await store.myOrders();
      // 카카오톡 안에서 열렸을 때 "주문한 적 있음"을 알 수 있게 표시해 둔다
      try { localStorage.setItem(STORE, JSON.stringify(mine.map(o => o.id))); } catch { /* 저장 못 해도 괜찮다 */ }
    } catch (e) { console.error(e); mine = []; }
    drawMine();
  }
  function drawMine() {
    if (!mine.length) { $('mine').innerHTML = ''; return; }
    const total = mine.reduce((a, o) => a + o.price, 0);
    $('mine').innerHTML = `<div class="mine"><div class="mh"><b>내 주문</b><span>이 폰에서 주문한 것 · ${mine.length}잔 ${won(total)}</span></div>
      ${mine.map(o => `<div class="mo${editing && editing.id === o.id ? ' on' : ''}"><div class="mt"><b>${esc(o.name)}</b><span>${esc(orderText(o))}${o.cup ? ' · ' + esc(cupText(o.cup)) : ''}</span>${o.cup ? '' : `<span class="nocup">이용 방식 미선택${o.editable ? ' — [수정]에서 골라 주세요' : ''}</span>`}</div>
        <span class="mp">${won(o.price)}</span>
        ${o.picked ? '<span class="tag">받아감</span>' : o.editable ? `<span class="ma"><button class="mini2" data-ed="${esc(o.id)}">수정</button><button class="mini2 del" data-cx="${esc(o.id)}">취소</button></span>` : ''}</div>`).join('')}
      <p class="note" style="margin:8px 0 0">${mine.some(o => o.editable) ? '마감 전까지 여기서 직접 수정·취소할 수 있어요.' : phase === 'before' ? '신청 시작 시각부터 수정·취소할 수 있어요.' : '주문이 마감되어 수정은 관리자에게 말씀해 주세요.'}</p></div>`;
    document.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => startEdit(mine.find(o => o.id === b.dataset.ed)));
    document.querySelectorAll('[data-cx]').forEach(b => b.onclick = () => {
      const o = mine.find(x => x.id === b.dataset.cx);
      modal(`<h3>주문을 취소할까요?</h3><p>${esc(o.name)} 님</p><p class="big">${esc(orderText(o))}</p>`,
        [{ label: '아니요', ghost: true }, { label: '주문 취소', fn: async () => {
          try { await store.cancel(o.id); if (editing && editing.id === o.id) stopEdit(); await loadMine(); await refreshStock(); }
          catch (e) { modal(`<h3>취소하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인' }]); }
        } }]);
    });
  }
  function startEdit(o) {
    editing = o;
    $('name').value = o.name;
    sel = { id: o.item, temp: o.temp };
    if ($('shot')) $('shot').checked = !!o.shot;
    setCup(o.cup || '');
    suggest(); tick();
    $('editBanner').innerHTML = `<div class="editing">✏️ <b>${esc(o.name)}</b> 님 주문 수정 중 — 음료를 다시 고르고 아래 [수정 저장]을 눌러 주세요</div>`;
    update(); drawMine();
    document.querySelector('.pc.on')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function stopEdit() {
    editing = null; sel = null; $('name').value = ''; $('editBanner').innerHTML = ''; suggest(); tick();
    if ($('shot')) $('shot').checked = false;
    setCup('');
    update(); drawMine();
  }

  // ---------- 이름 자동완성 (명단) ----------
  const clean = v => String(v).replace(/[\s()（）\[\]{}·.,_\-\/]+/g, '').toLowerCase();
  function suggest() {
    const box = $('nameSug'); if (!box) return;
    const q = clean($('name').value);
    if (!ROSTER.length) { box.innerHTML = ''; return; }
    const exact = ROSTER.some(n => clean(n) === q);
    // "홍길" → 홍길동(생명과학)·홍길동(영어), "홍길동영어" → 홍길동(영어)도 같이 뜨게: 이름 부분으로 시작하는 것도 후보
    const base = n => clean(String(n).replace(/\s*[(（\[].*$/, ''));
    const list = q ? ROSTER.filter(n => clean(n).includes(q) || q.startsWith(base(n))) : [];
    let html = '';
    if (q && !exact && list.length) html = `<p class="sh">명단에서 골라 주세요</p><div class="sl">${list.slice(0, 8).map(n => `<button type="button" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
    else if (q && !exact) html = '<p class="sh warn">명단에 없는 이름이에요. 오타가 없는지 확인해 주세요.</p>';
    else if (q && exact) html = '<p class="sh ok">✓ 명단에 있는 이름이에요</p>';
    box.innerHTML = html;
    box.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { $('name').value = b.dataset.n; suggest(); tick(); });
  }

  // ---------- 자동 마감 ----------
  const kst = v => new Date(v.replace(' ', 'T') + (v.length <= 16 ? ':00' : '') + '+09:00').getTime();
  function fmtClose(v) {
    const d = new Date(kst(v) + 9 * 36e5), w = '일월화수목금토'[d.getUTCDay()];
    return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${w}) ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
  // 시작·마감 시각은 사람마다 다를 수 있다(명단의 이름으로 정해짐). 팀 이름은 화면에 쓰지 않는다.
  const now = () => Date.now();
  const stateOf = w => !w.on || (w.close_at && now() >= kst(w.close_at)) ? 'closed' : w.open_at && now() < kst(w.open_at) ? 'before' : 'open';
  const overall = () => ['open', 'before'].find(s => WINDOWS.some(w => stateOf(w) === s)) || 'closed';
  function myWindow() {
    const q = clean($('name')?.value || '');
    const n = q && Object.keys(DEADLINE).find(x => clean(x) === q);
    return n ? { name: n, w: WINDOWS[DEADLINE[n]] } : null;
  }
  /** 지금 이 화면에서 주문할 수 없는 이유: '' | 'before' | 'closed' */
  function blocked() {
    if (phase === 'before') return 'before';
    const me = myWindow(), s = me ? stateOf(me.w) : 'open';
    return s === 'open' ? '' : s;
  }
  function left(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(sec / 86400), h = Math.floor(sec / 3600) % 24, m = Math.floor(sec / 60) % 60;
    if (d) return `${d}일 ${h}시간`;
    if (h) return `${h}시간 ${m}분`;
    return m ? `${m}분 ${sec % 60}초` : `${sec}초`;
  }
  const first = (state, key) => WINDOWS.filter(w => stateOf(w) === state).map(w => w[key]).filter(Boolean).sort()[0];
  function banner() {
    const me = myWindow(), who = me ? `<b>${esc(me.name)}</b> 님 ` : '';
    const s = me ? stateOf(me.w) : phase;
    if (s === 'closed') return `<div class="dl soon">${who}주문은 마감되었어요 · 관리자에게 말씀해 주세요</div>`;
    if (s === 'before') {
      const o = me ? me.w.open_at : first('before', 'open_at');
      return `<div class="dl wait">⏳ ${who}신청은 <b>${fmtClose(o)}</b>부터예요<br><b>${left(kst(o) - now())}</b> 뒤 시작 · 지금은 메뉴만 볼 수 있어요</div>`;
    }
    // 이름을 아직 모르면 가장 이른 마감 시각을 안내
    const c = me ? me.w.close_at : first('open', 'close_at');
    if (!c) return '';
    const ms = kst(c) - now(), soon = ms <= 30 * 60000;
    return `<div class="dl${soon ? ' soon' : ''}">⏰ <b>${fmtClose(c)}</b> 마감 · <b>${left(ms)}</b> 남음</div>`;
  }
  function tick() {
    if (!OPEN) return;
    const p = overall();
    if (p === 'closed') { closeForm(); return; }
    const changed = phase && phase !== p;
    phase = p;
    const html = banner();
    if ($('deadline').dataset.html !== html) { $('deadline').innerHTML = html; $('deadline').dataset.html = html; update(); }
    else if (changed) update();
    if (changed) loadMine();
  }
  function closeForm() {
    OPEN = false; phase = 'closed';
    if (editing) editing = null;
    $('deadline').innerHTML = '';
    const last = WINDOWS.map(w => w.close_at).filter(c => c && now() >= kst(c)).sort().pop();
    $('form').innerHTML = `<div class="closed">음료 주문이 마감되었어요</div><p class="note" style="text-align:center">${last ? fmtClose(last) + ' 마감 · ' : ''}주문 변경은 관리자에게 말씀해 주세요.</p>`;
    $('bar')?.remove();
    drawMine();
  }

  const fetchMenu = async () => {
    const d = await store.menu();
    WINDOWS = d.windows; DEADLINE = d.deadline; ROSTER = d.roster;
    MENU = d.menu; SHOT = d.shot_price; CUPS = d.cups;
    return d;
  };
  /** 마감 때문에 거절됐을 때: 마감 정보와 내 주문을 다시 받아 화면 갱신 */
  async function refresh() {
    try { await fetchMenu(); tick(); update(); await loadMine(); } catch { /* 다음 시도에 */ }
  }
  /** 남은 잔 수만 다시 확인. 고른 음료가 그 사이 품절되면 선택을 풀고 알려 준다 */
  async function refreshStock() {
    if (!OPEN) return;
    try { await fetchMenu(); } catch { return; }
    const m = item(), lost = m && soldOut(m);
    if (lost) sel = null;
    tick(); update();
    if (lost && !$('modal').classList.contains('show')) modal(`<h3>${esc(m.name)} 품절</h3><p>방금 ${m.limit}잔이 모두 찼어요.<br>다른 음료를 골라 주세요.</p>`, [{ label: '확인' }]);
  }

  // ---------- 메뉴 ----------
  function render() {
    const cats = [...new Set(MENU.map(m => m.cat))];
    $('menu').innerHTML = cats.map(cat => {
      const rows = MENU.filter(m => m.cat === cat).map(m => `
        <div class="row">
          <div class="nm"><b>${esc(m.name)}</b>${m.desc ? `<small>${esc(m.desc)}</small>` : ''}${m.limit != null ? `<span class="stock" data-stock="${m.id}"></span>` : ''}</div>
          <button type="button" class="pc ${m.ice == null ? 'none' : ''}" data-id="${m.id}" data-t="ICE">${m.ice ?? ''}</button>
          <button type="button" class="pc ${m.hot == null ? 'none' : ''}" data-id="${m.id}" data-t="HOT">${m.hot ?? ''}</button>
        </div>`).join('');
      const shot = cat === 'COFFEE' ? `<div class="shotrow" id="shotrow"><label><input type="checkbox" id="shot"> 샷 추가</label><b>+${SHOT}원</b></div>` : '';
      return `<div class="sec" id="cat-${cats.indexOf(cat)}"><h2>${esc(cat)}</h2><span class="col">COLD</span><span class="col">HOT</span></div>${rows}${shot}`;
    }).join('');
    // 모바일: 상단 카테고리 바로가기
    $('cats').innerHTML = cats.map((c, i) => `<a href="#cat-${i}">${esc(c)}</a>`).join('');
    document.querySelectorAll('.pc').forEach(b => b.onclick = () => {
      sel = (sel && sel.id === b.dataset.id && sel.temp === b.dataset.t) ? null : { id: b.dataset.id, temp: b.dataset.t };
      update();
    });
    $('shot').onchange = update;
  }

  function update() {
    if (!OPEN || !$('shotrow')) return;
    const view = phase === 'before';   // 시작 전: 메뉴만 보기
    if (view) { sel = null; setCup(''); }
    else if (item() && soldOut(item())) sel = null;
    document.body.classList.toggle('viewonly', view);
    document.querySelectorAll('.pc').forEach(b => {
      const out = soldOut(MENU.find(x => x.id === b.dataset.id));
      b.disabled = view || out;
      b.classList.toggle('soldout', out);
      b.classList.toggle('on', !!sel && b.dataset.id === sel.id && b.dataset.t === sel.temp);
    });
    document.querySelectorAll('[data-stock]').forEach(s => {
      const x = MENU.find(v => v.id === s.dataset.stock);
      s.textContent = x.left > 0 ? `${x.limit}잔 한정 · ${x.left}잔 남음` : `품절 · ${x.limit}잔 모두 주문됨`;
      s.classList.toggle('out', x.left <= 0);
    });
    const m = item();
    $('shotrow').classList.toggle('show', !!m && m.shot);
    if (!m || !m.shot) $('shot').checked = false;
    const why = blocked();
    $('selName').textContent = view ? '신청 시작 전이에요' : m ? selText() : '음료를 골라 주세요';
    $('selPrice').textContent = m ? won(price()) : '';
    $('submit').disabled = !m || !!why;
    $('submit').textContent = why === 'before' ? '시작 전' : why === 'closed' ? '마감' : editing ? '수정 저장' : '주문 제출';
    $('editCancel').style.display = editing ? '' : 'none';
  }

  function modal(html, acts) {
    $('mbox').innerHTML = html + `<div class="acts">${acts.map((a, i) => `<button class="btn ${a.ghost ? 'ghost' : ''}" data-i="${i}">${a.label}</button>`).join('')}</div>`;
    $('modal').classList.add('show');
    $('mbox').querySelectorAll('[data-i]').forEach(b => b.onclick = () => { $('modal').classList.remove('show'); acts[b.dataset.i].fn && acts[b.dataset.i].fn(); });
  }

  async function submit() {
    const name = $('name').value.trim();
    if (!name) { $('name').focus(); modal('<h3>성함을 입력해 주세요</h3>', [{ label: '확인' }]); return; }
    if (!item() || blocked()) return;
    if (!cup) { modal('<h3>이용 방식을 골라 주세요</h3><p>아래의 [일회용컵 - TAKEOUT] 또는 [유리(머그)잔 - 카페] 중 하나를 눌러 주세요.</p>', [{ label: '확인' }]); return; }
    if (editing) {
      modal(`<h3>이렇게 수정할까요?</h3><p class="note">${esc(orderText(editing))} · ${esc(cupText(editing.cup))} ${won(editing.price)}</p><p>↓</p><p>${esc(name)} 님</p><p class="big">${esc(selText())}</p><p><b>${esc(cupText(cup))}</b></p><p class="big">${won(price())}</p>`,
        [{ label: '취소', ghost: true }, { label: '수정 저장', fn: sendEdit }]);
      return;
    }
    modal(`<h3>이대로 주문할까요?</h3><p>${esc(name)} 님</p><p class="big">${esc(selText())}</p><p><b>${esc(cupText(cup))}</b></p><p class="big">${won(price())}</p>`,
      [{ label: '취소', ghost: true }, { label: '주문하기', fn: send }]);
  }

  async function sendEdit() {
    $('submit').disabled = true;
    try {
      await store.update(editing.id, { name: $('name').value.trim(), item: sel.id, temp: sel.temp, shot: shotOn(), cup });
      const txt = `${selText()} · ${cupText(cup)}`, p = price();
      stopEdit(); await loadMine(); await refreshStock();
      modal(`<h3>수정했어요 ✅</h3><p class="big">${esc(txt)}</p><p class="big">${won(p)}</p>`, [{ label: '확인' }]);
      window.scrollTo(0, 0);
    } catch (e) {
      modal(`<h3>수정하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인', fn: () => { if (/마감|품절|시작/.test(e.message)) refresh(); } }]);
    } finally { update(); }
  }

  async function send() {
    $('submit').disabled = true;
    const name = $('name').value.trim();
    try {
      const d = await store.order({ name, item: sel.id, temp: sel.temp, shot: shotOn(), cup });
      const txt = `${selText()} · ${cupText(cup)}`;
      sel = null; $('name').value = ''; setCup(''); suggest(); tick(); update(); await loadMine(); await refreshStock();
      modal(`<h3>주문 완료 ☕</h3><p>${esc(name)} 님</p><p class="big">${esc(txt)}</p><p class="big">${won(d.price)}</p><p class="note">마감 전까지 이 폰에서 페이지 맨 위 "내 주문"으로 수정·취소할 수 있어요.</p>`,
        [{ label: '확인', fn: () => window.scrollTo(0, 0) }]);
    } catch (e) {
      modal(`<h3>주문하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인', fn: () => { if (/마감|품절|시작/.test(e.message)) refresh(); } }]);
    } finally { update(); }
  }

  async function init() {
    try {
      const d = await fetchMenu();
      phase = overall();
      loadMine();
      if (phase === 'closed') { closeForm(); return; }
      render(); update(); tick();
      setInterval(tick, 1000);
      setInterval(() => { if (!document.hidden) refreshStock(); }, 15000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStock(); });
      document.querySelectorAll('[data-cup]').forEach(b => b.onclick = () => setCup(b.dataset.cup));
      $('submit').onclick = submit;
      $('editCancel').onclick = stopEdit;
      $('name').addEventListener('input', () => { suggest(); tick(); });
      $('name').addEventListener('focus', suggest);
    } catch (e) {
      console.error(e);
      $('form').innerHTML = `<div class="closed err">메뉴를 불러오지 못했어요</div><p class="note" style="text-align:center">잠시 후 새로고침해 주세요.</p>`;
    }
  }
  init();
