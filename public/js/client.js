/* global io */
const socket = io();

// ---------- идентичность / маршрут ----------
function getClientId() {
  let id = localStorage.getItem('nechto_cid');
  if (!id) {
    id = 'p_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('nechto_cid', id);
  }
  return id;
}
const CLIENT_ID = getClientId();

function getName() {
  return (document.getElementById('name-input').value || localStorage.getItem('nechto_name') || 'Полярник').trim();
}
function roomFromUrl() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  return m ? m[1].toUpperCase() : null;
}

// ---------- состояние ----------
let STATE = null;
let JOINED_ROOM = null;
const ui = {
  selectedCard: null, // uid выбранной карты
  mode: null,         // 'play-target' | 'exchange-target' | 'seduction-pick' | 'seduction-target' | 'resolve'
  playCard: null,     // карта, которую разыгрываем
  seductionGive: null,
  resolveSel: new Set(),
  knownThing: null,
};

// ---------- утилиты DOM ----------
const $ = (id) => document.getElementById(id);
function show(screen) {
  ['screen-landing', 'screen-lobby', 'screen-game'].forEach((s) => $(s).classList.toggle('hidden', s !== screen));
}
function toast(text, cls = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + cls;
  t.textContent = text;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 5200);
}

// ---------- вход ----------
function join(roomId) {
  const name = getName();
  localStorage.setItem('nechto_name', name);
  socket.emit('join', { roomId, clientId: CLIENT_ID, name }, (res) => {
    if (res && res.ok) {
      JOINED_ROOM = roomId;
      history.replaceState({}, '', '/r/' + roomId);
    } else if (res) {
      toast(res.error || 'Не удалось войти', 'danger');
    }
  });
}

$('btn-create').onclick = async () => {
  try {
    const r = await fetch('/api/new-room').then((x) => x.json());
    join(r.roomId);
  } catch {
    toast('Сервер недоступен', 'danger');
  }
};
$('btn-join').onclick = () => {
  const code = ($('code-input').value || '').toUpperCase().trim();
  if (!code) return toast('Введите код комнаты', 'danger');
  join(code);
};
$('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });

// предзаполнение из ссылки
(function initRoute() {
  const r = roomFromUrl();
  const savedName = localStorage.getItem('nechto_name');
  if (savedName) $('name-input').value = savedName;
  if (r) {
    $('code-input').value = r;
    if (savedName) join(r); // автозаход, если имя уже известно
  }
})();

// ---------- сокет-события ----------
socket.on('state', (s) => {
  STATE = s;
  render();
});
socket.on('reveal', (data) => showReveal(data));
socket.on('flash', (data) => toast(data.text, 'good'));
socket.on('error_msg', (data) => toast(data.text, 'danger'));
socket.on('knowThing', (data) => {
  ui.knownThing = data;
  toast(`Нечто — это ${data.name}!`, 'danger');
});
socket.on('connect', () => {
  if (JOINED_ROOM) join(JOINED_ROOM); // переподключение
});

// ---------- РЕНДЕР ----------
function render() {
  if (!STATE) return;
  if (STATE.phase === 'lobby') {
    show('screen-lobby');
    renderLobby();
  } else {
    show('screen-game');
    renderGame();
  }
  renderLog();
}

function renderLobby() {
  $('lobby-code').textContent = STATE.roomId;
  $('lobby-link').value = location.origin + '/r/' + STATE.roomId;
  const list = $('lobby-players');
  list.innerHTML = '';
  STATE.players.forEach((p) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="dot ${p.connected ? '' : 'off'}"></span>
      <span>${esc(p.name)}${p.id === STATE.you?.id ? ' <span class="you-tag">(вы)</span>' : ''}</span>
      ${p.isHost ? '<span class="host-badge">★ хост</span>' : ''}`;
    list.appendChild(li);
  });
  const iAmHost = STATE.you?.isHost;
  const enough = STATE.players.length >= STATE.config.min;
  const startBtn = $('btn-start');
  startBtn.classList.toggle('hidden', !iAmHost);
  startBtn.disabled = !enough;
  $('lobby-hint').textContent = iAmHost
    ? enough
      ? `Игроков: ${STATE.players.length}. Можно начинать!`
      : `Нужно ещё минимум ${STATE.config.min - STATE.players.length} игрок(а).`
    : `Ждём, пока хост начнёт игру. Игроков: ${STATE.players.length}.`;
}

$('btn-start').onclick = () => socket.emit('start', {}, ackErr);
$('btn-copy').onclick = () => {
  navigator.clipboard?.writeText($('lobby-link').value).then(
    () => toast('Ссылка скопирована', 'good'),
    () => toast('Не удалось скопировать')
  );
};

function renderGame() {
  $('log-box').classList.remove('hidden');
  $('game-code').textContent = '❄ ' + STATE.roomId;
  $('game-deck').textContent = `Колода: ${STATE.deckCount} · Сброс: ${STATE.discardCount}`;
  $('game-dir').textContent = STATE.direction === 1 ? '↻ по часовой' : '↺ против часовой';

  const you = STATE.you;
  const roleEl = $('game-role');
  if (you?.role === 'thing') { roleEl.textContent = '👁 Вы — НЕЧТО'; roleEl.className = 'role-badge role-thing'; }
  else if (you?.role === 'infected') { roleEl.textContent = '🦠 Вы заражены'; roleEl.className = 'role-badge role-infected'; }
  else { roleEl.textContent = '🧑 Вы — человек'; roleEl.className = 'role-badge role-human'; }

  renderSeats();
  renderCenter();
  renderHand();
  renderControls();
}

function renderCenter() {
  const c = $('table-center');
  if (STATE.phase === 'gameover') {
    const humans = STATE.winner === 'humans';
    c.innerHTML = `<div class="gameover-banner">
      <h2 class="${humans ? 'win-humans' : 'win-thing'}">${humans ? '🧊 Люди победили' : '🩸 Нечто победило'}</h2>
      <div class="turn-sub">${humans ? 'Заражение остановлено.' : 'Станция потеряна.'}</div>
      ${STATE.you?.isHost ? '<div style="margin-top:14px"><button class="btn-primary" id="btn-restart">В лобби / новая партия</button></div>' : '<div class="turn-sub" style="margin-top:10px">Ждём хоста…</div>'}
    </div>`;
    const rb = $('btn-restart');
    if (rb) rb.onclick = () => socket.emit('restart', {}, ackErr);
    return;
  }
  const cur = STATE.players.find((p) => p.isCurrent);
  c.innerHTML = `<div class="turn-name">${cur ? esc(cur.name) : ''}</div>
    <div class="turn-sub">${cur && cur.id === STATE.you?.id ? 'ваш ход' : 'ходит'}</div>
    <div class="deck-info">🂠 ${STATE.deckCount}</div>`;
}

function renderSeats() {
  const wrap = $('seats');
  wrap.innerHTML = '';
  const players = STATE.players;
  const n = players.length;
  const myIndex = players.findIndex((p) => p.id === STATE.you?.id);
  const targets = validTargets();

  players.forEach((p, i) => {
    const rel = i - (myIndex < 0 ? 0 : myIndex);
    const theta = Math.PI / 2 + (rel * 2 * Math.PI) / n;
    const x = 50 + 44 * Math.cos(theta);
    const y = 50 + 42 * Math.sin(theta);
    const seat = document.createElement('div');
    const isTarget = targets.has(p.seat);
    seat.className = 'seat' + (p.isCurrent ? ' current' : '') + (!p.alive ? ' dead' : '') + (isTarget ? ' targetable' : '');
    seat.style.left = x + '%';
    seat.style.top = y + '%';

    const isYou = p.id === STATE.you?.id;
    let roleTag = '';
    if (!p.alive || STATE.phase === 'gameover') {
      const rn = p.role === 'thing' ? '👁 Нечто' : p.role === 'infected' ? '🦠 Заражён' : '🧑 Человек';
      roleTag = `<div class="roletag">${rn}</div>`;
    }
    const avatar = !p.alive ? '☠' : isYou ? '🙂' : '🧑‍🔬';
    seat.innerHTML = `
      <div class="avatar">${avatar}</div>
      <div class="nm">${esc(p.name)}${isYou ? ' <span class="you-tag">(вы)</span>' : ''}</div>
      <div class="meta">
        <span class="cards-count">🂠 ${p.handCount}</span>
        ${p.quarantine > 0 ? ` · <span class="qmark">☣️${p.quarantine}</span>` : ''}
        ${p.connected ? '' : ' · <span style="color:#777">офлайн</span>'}
      </div>
      ${roleTag}`;
    if (isTarget) seat.onclick = () => onSeatClick(p);
    wrap.appendChild(seat);

    // двери между соседями (визуальная подсказка)
  });
}

function renderHand() {
  const hand = $('hand');
  hand.innerHTML = '';
  const you = STATE.you;
  if (!you) return;
  you.hand.forEach((card) => {
    const el = document.createElement('div');
    const locked = card.key === 'thing';
    const selected = ui.selectedCard === card.uid || ui.resolveSel.has(card.uid);
    el.className = `game-card kind-${card.kind}` + (selected ? ' selected' : '') + (locked ? ' locked' : '');
    el.innerHTML = `<div class="ci">${card.icon}</div>
      <div class="cn">${esc(card.name)}</div>
      <div class="ck">${locked ? '🔒 личность' : kindLabel(card.kind)}</div>`;
    el.title = locked ? 'Ваша личность. Её нельзя сыграть, отдать или сбросить — но её можно увидеть Анализом/Подозрением/Виски.' : card.desc;
    el.onclick = locked
      ? () => toast('Карта «Нечто» — это ваша личность: её нельзя разыграть или отдать.', 'danger')
      : () => clickHandCard(card);
    hand.appendChild(el);
  });
}

// ---------- управление ходом ----------
function isMyTurn() {
  return STATE.you?.isCurrent && STATE.phase === 'act' && STATE.you?.alive;
}
function myPending() {
  return STATE.pending && STATE.pending.forYou ? STATE.pending : null;
}

function renderControls() {
  const tray = $('action-tray');
  const instr = $('instruction');
  tray.innerHTML = '';
  instr.textContent = '';

  const pend = STATE.pending;
  // --- ответы на ожидания ---
  if (pend && pend.forYou) {
    if (pend.type === 'exchange') return renderExchangeResponse(pend);
    if (pend.type === 'defense') return renderDefenseResponse(pend);
    if (pend.type === 'resolve') return renderResolveResponse();
  }
  if (pend && !pend.forYou) {
    instr.textContent = pendingWaitText(pend);
    return;
  }

  if (STATE.phase === 'gameover') { instr.textContent = ''; return; }
  if (!STATE.you?.alive) { instr.textContent = '☠ Вы выбыли. Наблюдайте за станцией.'; return; }
  if (!isMyTurn()) { instr.textContent = 'Не ваш ход — ждите своей очереди.'; return; }

  // --- мой ход ---
  if (ui.mode === 'play-target' || ui.mode === 'exchange-target' || ui.mode === 'seduction-target') {
    instr.textContent = ui.mode === 'exchange-target'
      ? 'Выберите соседа для обмена (подсвечен).'
      : 'Выберите цель (подсвечена).';
    addBtn(tray, 'Отмена', resetSelection, 'btn-ghost');
    return;
  }
  if (ui.mode === 'seduction-pick') {
    instr.textContent = 'Соблазнение: выберите карту, которую отдадите.';
    addBtn(tray, 'Отмена', resetSelection, 'btn-ghost');
    return;
  }

  if (!ui.selectedCard) {
    instr.textContent = 'Ваш ход: выберите карту — разыграйте действие или отдайте при обмене.';
    return;
  }

  const card = STATE.you.hand.find((c) => c.uid === ui.selectedCard);
  if (!card) { ui.selectedCard = null; return; }
  instr.textContent = `«${card.name}» — ${card.desc}`;

  if (card.kind === 'action' || card.kind === 'obstacle') {
    addBtn(tray, `Разыграть «${card.name}»`, () => startPlay(card), 'btn-primary');
  }
  if (card.kind !== 'infected' || STATE.you.role === 'thing' || STATE.you.role === 'infected') {
    // отдать в обмен можно любую карту (заражение имеет смысл только у Нечто/заражённого)
  }
  addBtn(tray, 'Отдать в обмен', () => startExchange(card), 'btn-ghost');
  addBtn(tray, 'Отмена', resetSelection, 'btn-ghost');
}

function startPlay(card) {
  ui.playCard = card;
  const t = card.target;
  if (card.key === 'seduction') { ui.mode = 'seduction-pick'; return render(); }
  if (card.key === 'axe') return renderAxeChoices(card);
  if (t === 'any-self') { ui.mode = 'play-target'; return render(); }
  if (t === 'self') {
    socket.emit('play', { uid: card.uid, params: {} }, ackErr);
    return resetSelection(true);
  }
  // adjacent / any → выбор цели
  ui.mode = 'play-target';
  render();
}

function renderAxeChoices(card) {
  const tray = $('action-tray');
  const instr = $('instruction');
  tray.innerHTML = '';
  instr.textContent = '🪓 Топор: что сломать?';
  const you = STATE.you;
  if (you.quarantine > 0) {
    addBtn(tray, 'Снять карантин', () => {
      socket.emit('play', { uid: card.uid, params: { removeQuarantine: true } }, ackErr);
      resetSelection(true);
    }, 'btn-primary');
  }
  const nb = you.neighbors;
  if (nb.left != null && nb.leftDoor) addBtn(tray, 'Сломать дверь слева', () => { socket.emit('play', { uid: card.uid, params: { targetSeat: nb.left } }, ackErr); resetSelection(true); });
  if (nb.right != null && nb.rightDoor) addBtn(tray, 'Сломать дверь справа', () => { socket.emit('play', { uid: card.uid, params: { targetSeat: nb.right } }, ackErr); resetSelection(true); });
  addBtn(tray, 'Отмена', resetSelection, 'btn-ghost');
}

function startExchange(card) {
  ui.playCard = card;
  ui.mode = 'exchange-target';
  render();
}

function onSeatClick(player) {
  if (ui.mode === 'play-target') {
    socket.emit('play', { uid: ui.playCard.uid, params: { targetSeat: player.seat } }, ackErr);
    resetSelection(true);
  } else if (ui.mode === 'exchange-target') {
    socket.emit('exchange', { uid: ui.playCard.uid, targetSeat: player.seat }, ackErr);
    resetSelection(true);
  } else if (ui.mode === 'seduction-target') {
    socket.emit('play', { uid: ui.playCard.uid, params: { targetSeat: player.seat, cardUid: ui.seductionGive } }, ackErr);
    resetSelection(true);
  }
}

function clickHandCard(card) {
  const pend = STATE.pending;
  if (pend && pend.forYou && pend.type === 'resolve') {
    if (ui.resolveSel.has(card.uid)) ui.resolveSel.delete(card.uid);
    else if (ui.resolveSel.size < 3) ui.resolveSel.add(card.uid);
    return render();
  }
  if (pend && pend.forYou && pend.type === 'exchange') {
    ui.selectedCard = card.uid; // карта для ответа
    return render();
  }
  if (ui.mode === 'seduction-pick') {
    if (card.uid === ui.playCard.uid) return; // нельзя отдать саму «соблазнение»
    ui.seductionGive = card.uid;
    ui.mode = 'seduction-target';
    return render();
  }
  if (isMyTurn()) {
    ui.selectedCard = ui.selectedCard === card.uid ? null : card.uid;
    return render();
  }
}

// ---------- ответы ----------
function renderExchangeResponse(pend) {
  const tray = $('action-tray');
  const instr = $('instruction');
  instr.textContent = `${esc(pend.fromName)} предлагает обмен. Кликните карту, чтобы отдать её в ответ — или защититесь.`;
  if (ui.selectedCard) {
    const c = STATE.you.hand.find((x) => x.uid === ui.selectedCard);
    if (c) addBtn(tray, `Отдать «${c.name}»`, () => {
      socket.emit('respondExchange', { giveCardUid: ui.selectedCard }, ackErr);
      resetSelection();
    }, 'btn-primary');
  }
  const noThanks = STATE.you.hand.find((c) => c.key === 'no_thanks');
  const terror = STATE.you.hand.find((c) => c.key === 'terror');
  if (noThanks) addBtn(tray, '🙅 Нет, спасибо', () => { socket.emit('respondExchange', { defenseUid: noThanks.uid }, ackErr); resetSelection(); }, 'btn-ghost');
  if (terror) addBtn(tray, '😱 Ужас', () => { socket.emit('respondExchange', { defenseUid: terror.uid }, ackErr); resetSelection(); }, 'btn-ghost');
}

function renderDefenseResponse(pend) {
  const tray = $('action-tray');
  const instr = $('instruction');
  if (pend.reactsTo === 'flamethrower') {
    instr.textContent = `🔥 ${esc(pend.actorName)} поджигает вас!`;
    const def = STATE.you.hand.find((c) => c.key === 'no_barbecue');
    if (def) addBtn(tray, '🧯 Шашлык отменяется!', () => { socket.emit('respondDefense', { use: true, defenseUid: def.uid }, ackErr); }, 'btn-primary');
    addBtn(tray, 'Принять судьбу', () => socket.emit('respondDefense', { use: false }, ackErr), 'btn-ghost');
  } else {
    instr.textContent = `${esc(pend.actorName)} меняется с вами местами.`;
    const def = STATE.you.hand.find((c) => c.key === 'missed');
    if (def) addBtn(tray, '💨 Мимо!', () => { socket.emit('respondDefense', { use: true, defenseUid: def.uid }, ackErr); }, 'btn-primary');
    addBtn(tray, 'Пропустить', () => socket.emit('respondDefense', { use: false }, ackErr), 'btn-ghost');
  }
}

function renderResolveResponse() {
  const tray = $('action-tray');
  const instr = $('instruction');
  instr.textContent = `🧠 Решимость: выберите до 3 карт для сброса (выбрано ${ui.resolveSel.size}).`;
  addBtn(tray, `Сбросить и добрать (${ui.resolveSel.size})`, () => {
    socket.emit('finishResolve', { uids: [...ui.resolveSel] }, ackErr);
    resetSelection();
  }, 'btn-primary');
  addBtn(tray, 'Ничего не менять', () => { socket.emit('finishResolve', { uids: [] }, ackErr); resetSelection(); }, 'btn-ghost');
}

function pendingWaitText(pend) {
  if (pend.type === 'exchange') return `Ожидаем ответ игрока ${pend.toName} на обмен…`;
  if (pend.type === 'defense') return `Ожидаем реакцию игрока ${pend.defenderName}…`;
  if (pend.type === 'resolve') return 'Игрок собирается с мыслями…';
  return 'Ожидание…';
}

// ---------- цели ----------
function validTargets() {
  const set = new Set();
  if (!STATE || !STATE.you) return set;
  const you = STATE.you;
  const alive = STATE.players.filter((p) => p.alive && p.id !== you.id);
  const nb = you.neighbors;
  const adj = [];
  if (nb.left != null && !nb.leftDoor) adj.push(nb.left);
  if (nb.right != null && !nb.rightDoor) adj.push(nb.right);

  if (ui.mode === 'exchange-target') { adj.forEach((s) => set.add(s)); }
  else if (ui.mode === 'seduction-target') { alive.forEach((p) => set.add(p.seat)); }
  else if (ui.mode === 'play-target' && ui.playCard) {
    const t = ui.playCard.target;
    if (t === 'any-self') { set.add(you.seat); alive.forEach((p) => set.add(p.seat)); }
    else if (t === 'any') alive.forEach((p) => set.add(p.seat));
    else adj.forEach((s) => set.add(s));
  }
  return set;
}

// ---------- модалка раскрытия ----------
function showReveal(data) {
  const root = $('modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  const cards = (data.cards || []).map((c) => `
    <div class="game-card kind-${c.kind || 'action'}" style="cursor:default">
      <div class="ci">${c.icon || '🂠'}</div>
      <div class="cn">${esc(c.name || '—')}</div>
      <div class="ck">${kindLabel(c.kind)}</div>
    </div>`).join('');
  overlay.innerHTML = `<div class="modal">
    <h3>${esc(data.title || 'Раскрытие')}</h3>
    <div class="reveal-cards">${cards || '<div class="turn-sub">пусто</div>'}</div>
    <button class="btn-primary" style="min-width:140px">Понятно</button>
  </div>`;
  overlay.querySelector('button').onclick = () => overlay.remove();
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  root.appendChild(overlay);
  if (data.everyone) setTimeout(() => overlay.remove(), 8000);
}

// ---------- журнал ----------
function renderLog() {
  if (!STATE?.log) return;
  const box = $('log-entries');
  box.innerHTML = STATE.log.map((e) => `<div class="entry">${esc(e.text)}</div>`).join('');
  box.scrollTop = box.scrollHeight;
}

// ---------- helpers ----------
function addBtn(parent, label, fn, cls = 'btn-ghost') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = label;
  b.onclick = fn;
  parent.appendChild(b);
}
function resetSelection(rerender = true) {
  ui.selectedCard = null;
  ui.mode = null;
  ui.playCard = null;
  ui.seductionGive = null;
  ui.resolveSel.clear();
  if (rerender) render();
}
function ackErr(res) {
  if (res && !res.ok) toast(res.error || 'Ошибка', 'danger');
}
function kindLabel(kind) {
  return { action: 'действие', defense: 'защита', obstacle: 'препятствие', infected: 'заражение', panic: 'паника', thing: 'нечто' }[kind] || '';
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
