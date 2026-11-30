(() => {
  'use strict';
  const API = 'present_api.php';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  let data = null;
  let key = localStorage.getItem('present_admin_key') || '';
  let toastTimer;

  function toast(message) {
    $('toast').textContent = message; $('toast').classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2200);
  }

  async function api(body = null) {
    const headers = key ? {'X-Present-Key': key} : {};
    const options = {cache: 'no-store', headers};
    if (body) { options.method = 'POST'; headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
    const response = await fetch(body ? API : `${API}?action=state`, options);
    let result;
    try { result = await response.json(); } catch { throw new Error('서버 응답을 읽지 못했습니다.'); }
    if (response.status === 401) { logout(false); throw new Error('관리자 로그인이 만료되었습니다.'); }
    if (!response.ok || !result.ok) throw new Error(result.error || '요청을 처리하지 못했습니다.');
    return result;
  }

  const openGifts = new Set();
  let giftHtml = '';   // 내용이 같으면 다시 그리지 않는다(5초 갱신 때 사진이 깜빡이지 않게)
  function renderPublic() {
    const total = data.gifts.reduce((sum, gift) => sum + gift.total, 0);
    const remaining = data.gifts.reduce((sum, gift) => sum + gift.remaining, 0);
    $('totalStock').textContent = `총 ${remaining} / ${total}개 남음`;
    $('updated').textContent = `${data.server_now.slice(11,16)} 기준 · 5초마다 자동 갱신`;
    const recipients = {};
    data.teams.forEach(team => team.members.forEach(m => { if (m.gift_id) (recipients[m.gift_id] ||= []).push(`${esc(m.member_name)}<small>${esc(team.name)}</small>`); }));
    const photos = data.gifts.some(gift => gift.image);
    const photo = gift => !photos ? '' : gift.image ? `<img class="photo" src="${esc(gift.image)}" alt="${esc(gift.name)}" width="480" height="480" decoding="async">` : '<div class="photo blank">사진 준비 중</div>';
    const html = data.gifts.length ? data.gifts.map(gift => {
      const percent = gift.total ? Math.max(0, gift.remaining / gift.total * 100) : 0;
      const pending = gift.total === 0;   // 총수량 0 = 아직 수량을 정하지 않은 선물
      return `<article class="gift ${!pending && gift.remaining === 0 ? 'soldout' : ''}">${photo(gift)}<h3>${esc(gift.name)}</h3><div class="gift-body">
        ${pending ? '<div class="count pending">수량 등록 전</div>' : `<div class="count"><b>${gift.remaining}</b><span>/ ${gift.total}개</span></div>`}
        ${(recipients[gift.id] || []).length ? `<button type="button" class="who-toggle" data-who="${gift.id}" aria-expanded="${openGifts.has(gift.id)}">받은 사람 ${recipients[gift.id].length}명 ${openGifts.has(gift.id) ? '접기 ▲' : '펼치기 ▼'}</button><div class="who" ${openGifts.has(gift.id) ? '' : 'hidden'}>${recipients[gift.id].map(n => `<span>${n}</span>`).join('')}</div>` : '<div class="who"><em>아직 받은 사람이 없습니다</em></div>'}
        </div><div class="meter"><i style="width:${percent}%"></i></div></article>`;
    }).join('') : '<div class="empty">등록된 선물이 없습니다.</div>';
    if (html !== giftHtml) { $('giftGrid').innerHTML = html; giftHtml = html; }
    document.querySelectorAll('[data-who]').forEach(b => b.onclick = () => { const id = Number(b.dataset.who); openGifts.has(id) ? openGifts.delete(id) : openGifts.add(id); renderPublic(); });
    $('teamList').innerHTML = data.teams.length ? data.teams.map(team => {
      const assigned = team.members.filter(member => member.gift_id).length;
      return `<article class="team-card"><div class="team-title"><h3>${esc(team.name)}</h3><span>${assigned} / ${team.members.length}명 확정</span></div>
        <div class="members">${team.members.map(member => `<div class="member"><b>${esc(member.member_name)}${data.admin ? ` <small>${member.source_team === 1 ? '선발' : '후발'}</small>` : ''}</b>
          <span class="${member.gift_name ? '' : 'none'}">${esc(member.gift_name || '선택 전')}</span></div>`).join('')}</div></article>`;
    }).join('') : '<div class="empty">등록된 팀이 없습니다.</div>';
  }

  const limitDraft = {};   // 저장 전의 제한 입력값 — 5초 자동 갱신이 덮어쓰지 않게 보관
  function renderAdmin() {
    const isAdmin = !!data.admin;
    $('admin').hidden = !isAdmin;
    $('adminLink').textContent = isAdmin ? '관리자 화면으로 이동' : '관리자 모드';
    if (!isAdmin) return;

    $('giftAdminList').innerHTML = data.gifts.length ? data.gifts.map(gift => `<div class="admin-row">${gift.image ? `<img class="thumb" src="${esc(gift.image)}" alt="">` : ''}<div><b>${esc(gift.name)}</b><small>총 ${gift.total}개 · 배정 ${gift.assigned}개 · 남음 ${gift.remaining}개</small></div>
      <button class="mini" data-gift-edit="${gift.id}">수정</button><button class="mini danger" data-gift-delete="${gift.id}">삭제</button></div>`).join('') : '<div class="empty">선물을 등록해 주세요.</div>';

    renderTeamNames(); renderPicker(); renderSwap();

    $('teamAdminList').innerHTML = data.teams.length ? data.teams.map(team => `<div class="admin-row"><div><b>${esc(team.name)}</b><small>${team.members.length}명 · ${team.members.map(m => esc(m.member_name) + (data.roster?.some(r => r.missing && r.key === m.member_key) ? ' <em class="danger">(명단에 없음)</em>' : '')).join(', ')}</small></div>
      <button class="mini" data-team-edit="${team.id}">편집</button><button class="mini danger" data-team-delete="${team.id}">삭제</button></div>`).join('') : '<div class="empty">명단에서 멤버를 선택해 팀을 만들어 주세요.</div>';

    const defaultCard = data.gifts.length ? `<div class="limit-card default-card"><h4>기본 제한 <small>· 모든 팀에 자동 적용</small></h4>
      <div class="limit-grid">${data.gifts.map(gift => `<label><span>${esc(gift.name)} <small>팀당</small></span><input type="number" min="0" max="999" placeholder="없음" data-default-gift="${gift.id}" value="${esc(limitDraft[`default:${gift.id}`] ?? gift.default_max ?? '')}"></label>`).join('')}</div>
      <button class="primary" type="button" id="defaultSave">기본 제한 저장</button></div>` : '';
    $('limitAdmin').innerHTML = defaultCard + (data.teams.length ? data.teams.map(team => `<div class="limit-card" data-limit-team="${team.id}"><h4>${esc(team.name)} <small>· ${team.members.length}명</small></h4>
      <div class="limit-grid">${data.gifts.map(gift => { const limit = team.limits[String(gift.id)]; return `<label><span>${esc(gift.name)} <small>${limit?.used || 0}명 사용${gift.default_max === null ? '' : limit?.inherited ? ' · 기본값' : ' · 따로 설정'}</small></span><input type="number" min="0" max="999" data-limit-gift="${gift.id}" value="${esc(limitDraft[`${team.id}:${gift.id}`] ?? limit?.max ?? 0)}"></label>`; }).join('') || '<span class="hint">선물을 먼저 등록해 주세요.</span>'}</div>
      ${data.gifts.length ? '<button class="primary" type="button" data-limit-save>이 팀 제한 저장</button>' : ''}</div>`).join('') : '<div class="empty">팀을 먼저 등록해 주세요.</div>');

    $('assignmentAdmin').innerHTML = data.teams.length ? data.teams.map(team => `<div class="assign-card"><h4>${esc(team.name)}</h4>${team.members.map(member => {
      const options = data.gifts.map(gift => {
        const limit = team.limits[String(gift.id)]; const current = member.gift_id === gift.id;
        const unavailable = !current && (gift.remaining <= 0 || !limit || limit.used >= limit.max);
        const suffix = !limit ? ' · 제한 미설정' : ` · 팀 ${limit.used}/${limit.max}, 남음 ${gift.remaining}`;
        return `<option value="${gift.id}" ${current ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${esc(gift.name + suffix)}</option>`;
      }).join('');
      return `<div class="assign-row"><b>${esc(member.member_name)}<small>${member.source_team === 1 ? '선발대' : '후발대'}</small></b><select data-assign="${esc(member.member_key)}"><option value="">선택 전</option>${options}</select></div>`;
    }).join('')}</div>`).join('') : '<div class="empty">팀을 먼저 등록해 주세요.</div>';

    bindAdminEvents();
  }

  function bindAdminEvents() {
    document.querySelectorAll('[data-gift-edit]').forEach(button => button.onclick = () => {
      const gift = data.gifts.find(item => item.id === Number(button.dataset.giftEdit));
      $('giftId').value = gift.id; $('giftName').value = gift.name; $('giftTotal').value = gift.total; $('giftCancel').hidden = false; $('giftName').focus();
    });
    document.querySelectorAll('[data-gift-delete]').forEach(button => button.onclick = async () => {
      const gift = data.gifts.find(item => item.id === Number(button.dataset.giftDelete));
      if (confirm(`“${gift.name}” 선물을 삭제할까요?`)) await mutate({action:'delete_gift', id:gift.id}, '선물을 삭제했습니다.');
    });
    document.querySelectorAll('[data-team-edit]').forEach(button => button.onclick = () => {
      const team = data.teams.find(item => item.id === Number(button.dataset.teamEdit));
      $('teamId').value = team.id; $('teamName').value = team.name; $('teamCancel').hidden = false; selected = team.members.map(m => m.member_key); $('memberSearch').value = ''; renderAdmin(); $('teamName').focus();
    });
    document.querySelectorAll('[data-team-delete]').forEach(button => button.onclick = async () => {
      const team = data.teams.find(item => item.id === Number(button.dataset.teamDelete));
      if (confirm(`“${team.name}”과 이 팀의 선물 배정을 모두 삭제할까요?`)) await mutate({action:'delete_team', id:team.id}, '팀을 삭제했습니다.');
    });
    document.querySelectorAll('[data-limit-save]').forEach(button => button.onclick = async () => {
      const card = button.closest('[data-limit-team]'); const limits = {};
      card.querySelectorAll('[data-limit-gift]').forEach(input => limits[input.dataset.limitGift] = Number(input.value));
      await mutate({action:'set_limits', team_id:Number(card.dataset.limitTeam), limits}, '팀별 제한을 저장했습니다.');
      Object.keys(limits).forEach(gift => delete limitDraft[`${card.dataset.limitTeam}:${gift}`]); renderAdmin();
    });
    document.querySelectorAll('[data-default-gift]').forEach(input => input.oninput = () => { limitDraft[`default:${input.dataset.defaultGift}`] = input.value; });
    if ($('defaultSave')) $('defaultSave').onclick = async () => {
      const defaults = {};
      document.querySelectorAll('[data-default-gift]').forEach(input => defaults[input.dataset.defaultGift] = input.value);
      await mutate({action:'set_defaults', defaults}, '기본 제한을 저장했습니다.');
      Object.keys(defaults).forEach(gift => delete limitDraft[`default:${gift}`]); renderAdmin();
    };
    document.querySelectorAll('[data-limit-gift]').forEach(input => input.oninput = () => {
      limitDraft[`${input.closest('[data-limit-team]').dataset.limitTeam}:${input.dataset.limitGift}`] = input.value;
    });
    document.querySelectorAll('[data-assign]').forEach(select => select.onchange = async () => {
      try { await mutate({action:'assign', member_key:select.dataset.assign, gift_id:Number(select.value || 0)}, '선물 배정을 저장했습니다.'); }
      catch { renderAdmin(); }
    });
  }

  function renderSwap() {
    const people = data.teams.flatMap(t => t.members.filter(m => m.gift_id).map(m => ({key:m.member_key, label:`${m.member_name} (${t.name}) · ${m.gift_name}`})));
    const opts = '<option value="">사람 선택</option>' + people.map(p => `<option value="${esc(p.key)}">${esc(p.label)}</option>`).join('');
    ['swapA','swapB'].forEach(id => { const el = $(id), v = el.value; el.innerHTML = opts; if (people.some(p => p.key === v)) el.value = v; });
    renderSwapLog();
  }
  function renderSwapLog() {
    const log = data.swaps || [], time = v => v.slice(5, 16).replace('-', '/');
    $('swapLog').innerHTML = log.length ? `<h4>교환 기록</h4>` + log.map(s => `<div class="swap-item${s.undone_at ? ' undone' : ''}">
      <div><b>${esc(s.name_a)} ⇄ ${esc(s.name_b)}</b><span>${esc(s.name_a)}: ${esc(s.gift_a)} → ${esc(s.gift_b)}</span><span>${esc(s.name_b)}: ${esc(s.gift_b)} → ${esc(s.gift_a)}</span>
      <small>${time(s.created_at)} 교환${s.undone_at ? ` · ${time(s.undone_at)} 취소함` : s.can_undo ? '' : ' · 이후 선물이 바뀌어 취소할 수 없음'}</small></div>
      ${s.can_undo ? `<button type="button" class="mini danger" data-undo="${s.id}">교환 취소</button>` : ''}</div>`).join('') : '';
    $('swapLog').querySelectorAll('[data-undo]').forEach(button => button.onclick = async () => {
      const s = data.swaps.find(item => item.id === Number(button.dataset.undo));
      if (!confirm(`이 교환을 취소하고 원래대로 돌릴까요?\n\n${s.name_a}: ${s.gift_b} → ${s.gift_a}\n${s.name_b}: ${s.gift_a} → ${s.gift_b}`)) return;
      button.disabled = true;
      try { await mutate({action:'undo_swap', id:s.id}, '교환을 취소했습니다.'); } catch { await load(false); renderAdmin(); }
    });
  }
  $('swapBtn').onclick = async () => {
    const a = $('swapA').value, b = $('swapB').value;
    if (!a || !b) return alert('교환할 두 사람을 선택해 주세요.');
    if (!confirm('두 사람의 선물을 서로 교환할까요?')) return;
    try { await mutate({action:'swap', member_a:a, member_b:b}, '선물을 교환했습니다.'); $('swapA').value = ''; $('swapB').value = ''; } catch {}
  };
  let selected = [];
  // 팀 이름 버튼 1팀~10팀. 새 팀은 아직 안 쓴 다음 번호가 미리 선택된다
  const TEAM_NAMES = Array.from({length: 10}, (_, i) => `${i + 1}팀`);
  let autoName = true;   // 사용자가 이름을 직접 고르거나 입력하면 false
  function renderTeamNames() {
    const editing = Number($('teamId').value || 0), input = $('teamName');
    const used = new Set((data?.teams || []).filter(t => t.id !== editing).map(t => t.name));
    if (!editing && autoName && (!input.value || used.has(input.value))) input.value = TEAM_NAMES.find(n => !used.has(n)) || '';
    $('teamNames').innerHTML = TEAM_NAMES.map(n => `<button type="button" data-team-name="${n}" aria-pressed="${input.value.trim() === n}" ${used.has(n) ? 'disabled' : ''}>${n}${used.has(n) ? '<small>만듦</small>' : ''}</button>`).join('');
    $('teamNames').querySelectorAll('[data-team-name]').forEach(b => b.onclick = () => { input.value = b.dataset.teamName; autoName = false; renderTeamNames(); });
  }
  $('teamName').oninput = () => { autoName = false; renderTeamNames(); };
  function updateSelectedCount() { $('selectedCount').textContent = `${selected.length}명 선택`; }
  // 이름 검색 결과 정렬 — 고른 방식은 이 기기에 기억
  const byName = (a, b) => a.name.localeCompare(b.name, 'ko');
  const SORTS = {
    roster: ['등록순', null],
    name: ['가나다순', byName],
    group: ['선발·후발별', (a, b) => a.source_team - b.source_team || byName(a, b)]
  };
  let sortMode = 'roster';
  try { const saved = localStorage.getItem('present_sort'); if (SORTS[saved]) sortMode = saved; } catch {}
  function renderPicker() {
    const editingTeam = Number($('teamId').value || 0);
    const roster = data?.roster || [];
    const byKey = Object.fromEntries(roster.map(m => [m.key, m]));
    selected = selected.filter(k => byKey[k]);
    const q = $('memberSearch').value.trim().toLowerCase();
    const cand = roster.filter(m => !selected.includes(m.key) && (!m.team_id || m.team_id === editingTeam) && (!q || m.name.toLowerCase().includes(q)));
    if (SORTS[sortMode][1]) cand.sort(SORTS[sortMode][1]);
    const tag = m => m.missing ? '<small class="src danger">명단에 없음</small>' : `<small class="src s${m.source_team}">${m.source_team === 1 ? '선발' : '후발'}</small>`;
    const prev = [...$('rosterPicker').querySelectorAll('.check-grid')].map(g => g.scrollTop); const px = window.scrollX, py = window.scrollY;
    $('rosterPicker').innerHTML = `<div class="roster-group"><h4>이름 검색 결과 · ${cand.length}명</h4><div class="sort-bar" role="group" aria-label="정렬 방식">${Object.entries(SORTS).map(([k, [label]]) => `<button type="button" data-sort="${k}" aria-pressed="${k === sortMode}">${label}</button>`).join('')}</div><div class="check-grid">${cand.map(m => `<button type="button" class="pick" data-add="${esc(m.key)}">${tag(m)}<span>${esc(m.name)}</span><i>+</i></button>`).join('') || '<span class="hint">검색 결과가 없습니다.</span>'}</div></div>
      <div class="roster-group"><h4>팀 순서 · ${selected.length}명</h4><div class="check-grid">${selected.map((k,i) => { const m = byKey[k]; return `<div class="pick sel"><b>${i+1}</b>${tag(m)}<span>${esc(m.name)}</span><button type="button" data-up="${i}" ${i===0?'disabled':''}>↑</button><button type="button" data-down="${i}" ${i===selected.length-1?'disabled':''}>↓</button><button type="button" data-del="${i}">✕</button></div>`; }).join('') || '<span class="hint">왼쪽에서 이름을 눌러 추가하세요. 추가한 순서대로 팀이 구성됩니다.</span>'}</div></div>`;
    const box = $('rosterPicker');
    box.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => {
      sortMode = b.dataset.sort; try { localStorage.setItem('present_sort', sortMode); } catch {}
      renderPicker(); box.querySelector('.check-grid').scrollTop = 0;
    });
    box.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { selected.push(b.dataset.add); renderPicker(); });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { selected.splice(+b.dataset.del, 1); renderPicker(); });
    box.querySelectorAll('[data-up]').forEach(b => b.onclick = () => { const i = +b.dataset.up; [selected[i-1], selected[i]] = [selected[i], selected[i-1]]; renderPicker(); });
    box.querySelectorAll('[data-down]').forEach(b => b.onclick = () => { const i = +b.dataset.down; [selected[i+1], selected[i]] = [selected[i], selected[i+1]]; renderPicker(); });
    box.querySelectorAll('.check-grid').forEach((g,i) => g.scrollTop = prev[i] || 0); window.scrollTo(px, py);
    updateSelectedCount();
  }
  $('memberSearch').oninput = renderPicker;
  $('memberSearch').onkeydown = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault(); const first = $('rosterPicker').querySelector('[data-add]');
    if (first) { selected.push(first.dataset.add); $('memberSearch').value = ''; renderPicker(); }
  };

  // 관리자 항목 접기·펼치기 — 접어 둔 항목은 이 기기에 기억
  const toggles = [...document.querySelectorAll('.panel-toggle')];
  let closedPanels = new Set();
  try { closedPanels = new Set(JSON.parse(localStorage.getItem('present_closed_panels') || '[]')); } catch {}
  function applyPanels() {
    toggles.forEach(t => { const closed = closedPanels.has(t.dataset.panel); t.closest('.admin-panel').classList.toggle('closed', closed); t.setAttribute('aria-expanded', !closed); });
  }
  function savePanels() {
    try { localStorage.setItem('present_closed_panels', JSON.stringify([...closedPanels])); } catch {}
    applyPanels(); if (data?.admin) renderAdmin();   // 펼칠 때 최신 내용으로
  }
  toggles.forEach(t => t.onclick = () => { closedPanels.has(t.dataset.panel) ? closedPanels.delete(t.dataset.panel) : closedPanels.add(t.dataset.panel); savePanels(); });
  $('openAll').onclick = () => { closedPanels.clear(); savePanels(); };
  $('closeAll').onclick = () => { closedPanels = new Set(toggles.map(t => t.dataset.panel)); savePanels(); };
  applyPanels();

  async function mutate(body, message) {
    try { data = await api(body); renderPublic(); renderAdmin(); toast(message); return true; }
    catch (error) { alert(error.message); throw error; }
  }

  async function load(initial = false) {
    try {
      const fresh = await api(); data = fresh; renderPublic();
      if (initial || !document.activeElement?.closest('#admin')) renderAdmin();
    } catch (error) {
      if (initial) { $('giftGrid').innerHTML = `<div class="empty">${esc(error.message)}</div>`; $('teamList').innerHTML = ''; }
    }
  }

  function resetGiftForm() { $('giftForm').reset(); $('giftId').value = ''; $('giftTotal').value = 1; $('giftCancel').hidden = true; }
  function resetTeamForm() { $('teamForm').reset(); selected = []; autoName = true; $('teamId').value = ''; $('teamCancel').hidden = true; if (data?.admin) renderAdmin(); }
  function logout(notify = true) { key = ''; localStorage.removeItem('present_admin_key'); $('admin').hidden = true; if (data) { delete data.admin; renderPublic(); } if (notify) toast('관리자 모드를 종료했습니다.'); }

  $('adminLink').onclick = () => {
    if (data?.admin) { $('admin').scrollIntoView({behavior:'smooth'}); return; }
    $('loginModal').classList.add('show'); $('password').focus();
  };
  $('loginClose').onclick = () => $('loginModal').classList.remove('show');
  $('loginModal').onclick = event => { if (event.target === $('loginModal')) $('loginModal').classList.remove('show'); };
  $('loginForm').onsubmit = async event => {
    event.preventDefault(); $('loginError').textContent = '';
    try {
      const response = await fetch(API, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'login',password:$('password').value})});
      const result = await response.json(); if (!response.ok || !result.ok) throw new Error(result.error || '로그인하지 못했습니다.');
      key = result.key; localStorage.setItem('present_admin_key', key); $('password').value = ''; $('loginModal').classList.remove('show'); await load(true); $('admin').scrollIntoView({behavior:'smooth'});
    } catch (error) { $('loginError').textContent = error.message; }
  };
  $('logout').onclick = () => { logout(); renderAdmin(); load(false); };
  $('giftCancel').onclick = resetGiftForm;
  $('teamCancel').onclick = resetTeamForm;
  $('giftForm').onsubmit = async event => {
    event.preventDefault();
    await mutate({action:'save_gift',id:Number($('giftId').value || 0),name:$('giftName').value,total:Number($('giftTotal').value)}, '선물을 저장했습니다.'); resetGiftForm();
  };
  $('teamForm').onsubmit = async event => {
    event.preventDefault(); const keys = [...selected];
    await mutate({action:'save_team',id:Number($('teamId').value || 0),name:$('teamName').value,member_keys:keys}, '팀 구성을 저장했습니다.'); resetTeamForm();
  };

  load(true); setInterval(() => load(false), 5000);
})();
