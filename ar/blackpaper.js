/* 친목회 BLACK PAPER 음료 주문 폼 — blackpaper.html 하나(2026-11-30: 선발대/후발대는 서버가 이름으로 나누고 주문자에겐 안 보인다).
   메뉴·가격은 서버(blackpaper_api.php)에서 받아오고, 실제 금액도 서버가 다시 계산한다.
   2026-10-28: 주문하면 받은 수정 열쇠를 이 기기(localStorage)에 저장 → 마감 전까지 "내 주문"에서 직접 수정/취소.
   2026-10-28: 이름 칸에 명단 자동완성, 자동 마감 시각 안내(남은 시간)·시각 지나면 화면에서도 마감. */
(() => {
  const API = 'blackpaper_api.php';
  const STORE = 'bp_my';
  const $ = id => document.getElementById(id);
  const won = n => n.toLocaleString('ko-KR') + '원';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let MENU = [], SHOT = 500, OPEN = true, sel = null; // sel = {id, temp}
  let editing = null;   // 수정 중인 내 주문 {id, token, ...}
  let mine = [];        // 서버에서 확인된 내 주문들
  let ROSTER = [], WINDOWS = [], DEADLINE = {}, skew = 0;   // skew: 서버 시각 - 폰 시각(ms)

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

  async function post(body) {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!d.ok) throw new Error(d.error || '실패');
    return d;
  }
  const keys = () => { try { return JSON.parse(localStorage.getItem(STORE) || '[]'); } catch { return []; } };
  const saveKeys = k => localStorage.setItem(STORE, JSON.stringify(k));

  // ---------- 내 주문 ----------
  async function loadMine() {
    const k = keys();
    if (!k.length) { mine = []; drawMine(); return; }
    try {
      mine = (await post({ action: 'my_orders', tokens: k })).orders;
      const alive = new Set(mine.map(o => o.id));
      saveKeys(k.filter(x => alive.has(x.id)));   // 관리자가 지운 주문은 목록에서도 정리
      mine.forEach(o => o.token = k.find(x => x.id === o.id).token);
    } catch { mine = []; }
    drawMine();
  }
  function drawMine() {
    if (!mine.length) { $('mine').innerHTML = ''; return; }
    const total = mine.reduce((a, o) => a + o.price, 0);
    $('mine').innerHTML = `<div class="mine"><div class="mh"><b>내 주문</b><span>이 폰에서 주문한 것 · ${mine.length}잔 ${won(total)}</span></div>
      ${mine.map(o => `<div class="mo${editing && editing.id === o.id ? ' on' : ''}"><div class="mt"><b>${esc(o.name)}</b><span>${esc(orderText(o))}</span></div>
        <span class="mp">${won(o.price)}</span>
        ${o.picked ? '<span class="tag">받아감</span>' : o.editable ? `<span class="ma"><button class="mini2" data-ed="${o.id}">수정</button><button class="mini2 del" data-cx="${o.id}">취소</button></span>` : ''}</div>`).join('')}
      <p class="note" style="margin:8px 0 0">${mine.some(o => o.editable) ? '마감 전까지 여기서 직접 수정·취소할 수 있어요.' : '주문이 마감되어 수정은 관리자에게 말씀해 주세요.'}</p></div>`;
    document.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => startEdit(mine.find(o => o.id === +b.dataset.ed)));
    document.querySelectorAll('[data-cx]').forEach(b => b.onclick = () => {
      const o = mine.find(x => x.id === +b.dataset.cx);
      modal(`<h3>주문을 취소할까요?</h3><p>${esc(o.name)} 님</p><p class="big">${esc(orderText(o))}</p>`,
        [{ label: '아니요', ghost: true }, { label: '주문 취소', fn: async () => {
          try { await post({ action: 'my_cancel', id: o.id, token: o.token }); if (editing && editing.id === o.id) stopEdit(); await loadMine(); }
          catch (e) { modal(`<h3>취소하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인' }]); }
        } }]);
    });
  }
  function startEdit(o) {
    editing = o;
    $('name').value = o.name;
    sel = { id: o.item, temp: o.temp };
    if ($('shot')) $('shot').checked = !!o.shot;
    suggest(); tick();
    $('editBanner').innerHTML = `<div class="editing">✏️ <b>${esc(o.name)}</b> 님 주문 수정 중 — 음료를 다시 고르고 아래 [수정 저장]을 눌러 주세요</div>`;
    update(); drawMine();
    document.querySelector('.pc.on')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function stopEdit() {
    editing = null; sel = null; $('name').value = ''; $('editBanner').innerHTML = ''; suggest(); tick();
    if ($('shot')) $('shot').checked = false;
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
  // 마감 시각은 사람마다 다를 수 있다(명단의 이름으로 정해짐). 팀 이름은 화면에 쓰지 않는다.
  const now = () => Date.now() + skew;
  const alive = w => w.open && (!w.close_at || now() < kst(w.close_at));
  function myWindow() {
    const q = clean($('name')?.value || '');
    const n = q && Object.keys(DEADLINE).find(x => clean(x) === q);
    return n ? { name: n, w: WINDOWS[DEADLINE[n]] } : null;
  }
  function tick() {
    if (!OPEN) return;
    if (!WINDOWS.some(alive)) { closeForm(); return; }
    const me = myWindow();
    if (me && !alive(me.w)) {
      $('deadline').innerHTML = `<div class="dl soon"><b>${esc(me.name)}</b> 님 주문은 마감되었어요 · 관리자에게 말씀해 주세요</div>`;
      return;
    }
    // 이름을 아직 모르면 가장 이른 마감 시각을 안내
    const c = me ? me.w.close_at : WINDOWS.filter(alive).map(w => w.close_at).filter(Boolean).sort()[0];
    if (!c) { $('deadline').innerHTML = ''; return; }
    const m = Math.ceil((kst(c) - now()) / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
    const txt = d >= 1 ? `${d}일 ${h % 24}시간` : h >= 1 ? `${h}시간 ${m % 60}분` : `${m}분`;
    $('deadline').innerHTML = `<div class="dl${m <= 30 ? ' soon' : ''}">⏰ <b>${fmtClose(c)}</b> 마감 · <b>${txt}</b> 남음</div>`;
  }
  function closeForm() {
    OPEN = false;
    if (editing) editing = null;
    $('deadline').innerHTML = '';
    const last = WINDOWS.map(w => w.close_at).filter(c => c && now() >= kst(c)).sort().pop();
    $('form').innerHTML = `<div class="closed">음료 주문이 마감되었어요</div><p class="note" style="text-align:center">${last ? fmtClose(last) + ' 마감 · ' : ''}주문 변경은 관리자에게 말씀해 주세요.</p>`;
    $('bar')?.remove();
    drawMine();
  }

  const fetchMenu = async () => {
    const d = await (await fetch(`${API}?action=menu`, { cache: 'no-store' })).json();
    if (!d.ok) throw new Error(d.error);
    WINDOWS = d.windows; DEADLINE = d.deadline || {}; ROSTER = d.roster || [];
    if (d.server_now) skew = kst(d.server_now) - Date.now();
    return d;
  };
  /** 마감 때문에 거절됐을 때: 마감 정보와 내 주문을 다시 받아 화면 갱신 */
  async function refresh() {
    try { const d = await fetchMenu(); await loadMine(); if (!d.open) closeForm(); else tick(); } catch { /* 다음 시도에 */ }
  }

  // ---------- 메뉴 ----------
  function render() {
    const cats = [...new Set(MENU.map(m => m.cat))];
    $('menu').innerHTML = cats.map(cat => {
      const rows = MENU.filter(m => m.cat === cat).map(m => `
        <div class="row">
          <div class="nm"><b>${esc(m.name)}</b>${m.desc ? `<small>${esc(m.desc)}</small>` : ''}</div>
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
    document.querySelectorAll('.pc').forEach(b => b.classList.toggle('on', !!sel && b.dataset.id === sel.id && b.dataset.t === sel.temp));
    const m = item();
    $('shotrow').classList.toggle('show', !!m && m.shot);
    if (!m || !m.shot) $('shot').checked = false;
    $('selName').textContent = m ? selText() : '음료를 골라 주세요';
    $('selPrice').textContent = m ? won(price()) : '';
    $('submit').disabled = !m;
    $('submit').textContent = editing ? '수정 저장' : '주문 제출';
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
    if (!item()) return;
    if (editing) {
      modal(`<h3>이렇게 수정할까요?</h3><p class="note">${esc(orderText(editing))} ${won(editing.price)}</p><p>↓</p><p>${esc(name)} 님</p><p class="big">${esc(selText())}</p><p class="big">${won(price())}</p>`,
        [{ label: '취소', ghost: true }, { label: '수정 저장', fn: sendEdit }]);
      return;
    }
    modal(`<h3>이대로 주문할까요?</h3><p>${esc(name)} 님</p><p class="big">${esc(selText())}</p><p class="big">${won(price())}</p>`,
      [{ label: '취소', ghost: true }, { label: '주문하기', fn: send }]);
  }

  async function sendEdit() {
    $('submit').disabled = true;
    try {
      await post({ action: 'my_update', id: editing.id, token: editing.token, name: $('name').value.trim(), item: sel.id, temp: sel.temp, shot: shotOn() });
      const txt = selText(), p = price();
      stopEdit(); await loadMine();
      modal(`<h3>수정했어요 ✅</h3><p class="big">${esc(txt)}</p><p class="big">${won(p)}</p>`, [{ label: '확인' }]);
      window.scrollTo(0, 0);
    } catch (e) {
      modal(`<h3>수정하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인', fn: () => { if (/마감/.test(e.message)) refresh(); } }]);
    } finally { $('submit').disabled = !item(); }
  }

  async function send() {
    $('submit').disabled = true;
    const name = $('name').value.trim();
    try {
      const d = await post({ action: 'order', name, item: sel.id, temp: sel.temp, shot: shotOn() });
      saveKeys([...keys(), { id: d.id, token: d.token }]);
      const dup = d.same_name_count > 1 ? `<p class="note">※ ${esc(name)} 님 이름으로 지금까지 ${d.same_name_count}잔 주문됐어요.</p>` : '';
      const txt = selText();
      sel = null; $('name').value = ''; suggest(); tick(); update(); await loadMine();
      modal(`<h3>주문 완료 ☕</h3><p>${esc(name)} 님</p><p class="big">${esc(txt)}</p><p class="big">${won(d.price)}</p>${dup}<p class="note">마감 전까지 이 폰에서 페이지 맨 위 "내 주문"으로 수정·취소할 수 있어요.</p>`,
        [{ label: '확인', fn: () => window.scrollTo(0, 0) }]);
    } catch (e) {
      modal(`<h3>주문하지 못했어요</h3><p class="err">${esc(e.message).replace(/\n/g, '<br>')}</p>`, [{ label: '확인', fn: () => { if (/마감/.test(e.message)) refresh(); } }]);
    } finally { $('submit').disabled = !item(); }
  }

  async function init() {
    try {
      const d = await fetchMenu();
      MENU = d.menu; SHOT = d.shot_price; OPEN = d.open;
      loadMine();
      if (!d.open) { closeForm(); return; }
      render(); update(); tick();
      setInterval(tick, 20000);
      $('submit').onclick = submit;
      $('editCancel').onclick = stopEdit;
      $('name').addEventListener('input', () => { suggest(); tick(); });
      $('name').addEventListener('focus', suggest);
    } catch (e) {
      $('form').innerHTML = `<div class="closed err">메뉴를 불러오지 못했어요</div><p class="note" style="text-align:center">잠시 후 새로고침해 주세요.</p>`;
    }
  }
  init();
})();
