/**
 * DOM rendering for lobby, room, table, settlement.
 */

import { SUIT_SYMBOL, SUIT_COLOR, displayRank, isWild, isLevelCard } from './cards.js';
import { levelView, seatName, teamOf, PHASE, comboLabel } from './game.js';
import { autoArrange, regroupManual } from './arrange.js';

export function $(sel, root = document) { return root.querySelector(sel); }
export function $all(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function showScreen(name) {
  $all('.screen').forEach((el) => el.classList.add('hidden'));
  const el = $(`#screen-${name}`);
  if (el) el.classList.remove('hidden');
}

export function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2000);
}

export function renderCard(card, { tiny = false, selectable = false, selected = false, levelRank = '2' } = {}) {
  const el = document.createElement('div');
  el.className = 'card';
  if (tiny) el.classList.add('tiny');
  if (selected) el.classList.add('selected');
  if (card.hidden) {
    el.classList.add('back');
    return el;
  }
  if (card.suit === 'BJ' || card.suit === 'SJ') {
    el.classList.add('joker', 'red');
    el.innerHTML = `<div class="rank">${card.suit === 'BJ' ? '大' : '小'}</div><div class="suit">王</div>`;
  } else {
    const color = SUIT_COLOR[card.suit];
    el.classList.add(color);
    if (isWild(card, levelRank)) el.classList.add('wild');
    el.innerHTML = `<div class="rank">${displayRank(card)}</div><div class="suit">${SUIT_SYMBOL[card.suit]}</div>`;
    if (isLevelCard(card, levelRank)) {
      el.innerHTML += `<span class="level-mark">${isWild(card, levelRank) ? '配' : '级'}</span>`;
    }
  }
  el.dataset.id = card.id;
  if (selectable) el.dataset.selectable = '1';
  return el;
}

export function renderLobby(rooms, { connected }) {
  const grid = $('#room-grid');
  grid.innerHTML = '';
  if (!rooms.length) {
    grid.innerHTML = `<div style="opacity:0.7;padding:24px">暂无房间，创建一个开始吧</div>`;
  }
  for (const r of rooms) {
    const card = document.createElement('div');
    card.className = 'room-card';
    card.innerHTML = `
      <div class="room-card-head">
        <span>房间 · 经典 · 过${r.goal || 'A'}</span>
        <span>${r.count}/4</span>
      </div>
      <div class="room-card-body">
        <div class="room-avatar">${escapeHtml((r.hostName || '?')[0])}</div>
        <div class="room-info">
          <div class="host">${escapeHtml(r.hostName || '房主')}</div>
          <div class="rid">房间号: ${r.id}</div>
        </div>
        <button class="btn btn-primary" data-join="${r.id}">加入</button>
      </div>`;
    grid.appendChild(card);
  }
  const dot = $('#net-status');
  if (dot) {
    dot.classList.toggle('off', !connected);
    dot.title = connected ? '已连接服务器' : '单机模式 / 未连接';
  }
}

export function renderRoomWait(state) {
  showScreen('room');
  $('#room-id-display').textContent = `房间号 ${state.roomId}`;
  const row = $('#seat-row');
  row.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const p = state.seats[i];
    const slot = document.createElement('div');
    slot.className = 'seat-slot' + (p ? ' filled' : '') + (p?.isAI ? ' ai' : '');
    slot.innerHTML = p
      ? `<div class="av">${p.isAI ? 'AI' : escapeHtml(p.name[0] || '?')}</div><div>${escapeHtml(p.name)}</div><div style="font-size:0.7rem;opacity:0.7">${i === 0 ? '房主位' : `座位${i + 1}`}</div>`
      : `<div class="av">+</div><div>空位</div>`;
    row.appendChild(slot);
  }
  const filled = state.seats.filter(Boolean).length;
  $('#btn-start').disabled = filled < 4;
  $('#btn-add-ai').disabled = filled >= 4;
}

function seatPos(localSeat, absoluteSeat) {
  // Map absolute seat to UI position relative to local (bottom)
  const rel = (absoluteSeat - localSeat + 4) % 4;
  return ['bottom', 'right', 'top', 'left'][rel];
}

export function renderTable(state, ui) {
  showScreen('table');
  const lv = levelView(state);
  $('#score-us').textContent = displayLevel(lv.us);
  $('#score-them').textContent = displayLevel(lv.them);
  $('#goal-text').textContent = `目标 过${state.goal} · 打${lv.bank}`;

  const felt = $('#felt');
  // Clear dynamic seats except structure
  $all('.seat', felt).forEach((el) => {
    const pos = el.dataset.pos;
    const absSeat = (state.localSeat + { bottom: 0, right: 1, top: 2, left: 3 }[pos]) % 4;
    renderSeat(el, state, absSeat, pos, ui);
  });

  $('#center-msg').textContent = state.message || '';

  // Action buttons
  const isMine = state.phase === PHASE.PLAY && state.currentSeat === state.localSeat;
  const canPass = isMine && !!state.lastCombo;
  $('#btn-play').disabled = !isMine;
  $('#btn-pass').disabled = !canPass;
  $('#btn-play').classList.toggle('hidden', !isMine && state.phase === PHASE.PLAY);
  $('#btn-pass').classList.toggle('hidden', !isMine);

  // Tribute UI
  const tributeHint = $('#tribute-hint');
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    tributeHint.classList.remove('hidden');
    tributeHint.textContent = state.phase === PHASE.TRIBUTE
      ? '请选择一张牌进贡'
      : '请选择一张牌还贡';
    $('#btn-play').textContent = state.phase === PHASE.TRIBUTE ? '进贡' : '还贡';
    $('#btn-play').disabled = false;
    $('#btn-play').classList.remove('hidden');
    $('#btn-pass').classList.add('hidden');
  } else {
    tributeHint.classList.add('hidden');
    $('#btn-play').textContent = '出牌';
  }

  // Settlement
  const settle = $('#settle-overlay');
  if (state.phase === PHASE.SETTLE && state.settlement) {
    settle.classList.remove('hidden');
    renderSettlement(state);
  } else {
    settle.classList.add('hidden');
  }
}

function displayLevel(r) {
  return r === '10' ? '10' : r;
}

function renderSeat(el, state, seat, pos, ui) {
  const p = state.seats[seat];
  const myTeam = teamOf(state.localSeat);
  const isOpp = teamOf(seat) !== myTeam;
  const badge = el.querySelector('.player-badge');
  badge.className = 'player-badge' + (isOpp ? ' opponent' : '');
  badge.querySelector('.av').textContent = p?.isAI ? 'AI' : (p?.name?.[0] || '?');
  badge.querySelector('.name').textContent = p?.name || '空';
  badge.querySelector('.tag').textContent = seat === state.localSeat ? '自己' : isOpp ? '对手' : '队友';
  badge.querySelector('.count').textContent = `${state.hands[seat]?.length ?? 0}张`;

  const played = el.querySelector('.played-area');
  played.innerHTML = '';
  const cards = state.played[seat] || [];
  if (state.phase === PHASE.PLAY && state.currentSeat !== seat && cards.length === 0) {
    // check last history for pass
    const last = [...state.history].reverse().find((h) => h.seat === seat);
    if (last?.action === 'pass' && state.lastCombo) {
      const flag = document.createElement('div');
      flag.className = 'pass-flag';
      flag.textContent = '不出';
      played.appendChild(flag);
    }
  }
  for (const c of cards) {
    played.appendChild(renderCard(c, { tiny: true, levelRank: state.bankLevel }));
  }

  if (pos === 'bottom') {
    renderHand(el.querySelector('.hand-groups'), state, ui);
  }
}

function renderHand(container, state, ui) {
  container.innerHTML = '';
  const groups = ui.groups || state.arranged[state.localSeat] || [];
  const selected = ui.selected || new Set();
  const levelRank = state.bankLevel;

  for (const g of groups) {
    const wrap = document.createElement('div');
    wrap.className = 'hand-group' + (g.kind === 'singles' || g.cards.length <= 2 ? ' row' : '');
    const stack = document.createElement('div');
    stack.className = 'stack';
    for (const c of g.cards) {
      stack.appendChild(renderCard(c, {
        selectable: true,
        selected: selected.has(c.id),
        levelRank,
      }));
    }
    wrap.appendChild(stack);
    if (g.label) {
      const lab = document.createElement('div');
      lab.className = 'group-label';
      lab.textContent = g.label;
      wrap.appendChild(lab);
    }
    container.appendChild(wrap);
  }
}

function renderSettlement(state) {
  const s = state.settlement;
  const lv = levelView(state);
  const names = ['头游', '二游', '三游', '末游'];
  let rows = names.map((n, i) => {
    const seat = s.finishOrder[i];
    return `${n}：${escapeHtml(seatName(state, seat))}`;
  }).join('<br>');
  rows += `<br>结果：${s.doubleDown ? '双下' : '单下'} +${s.levelUp}级`;
  rows += `<br>我方 ${displayLevel(lv.us)}　对方 ${displayLevel(lv.them)}`;
  if (s.matchOver) rows += `<br><strong>${escapeHtml(s.winnerLabel)} 胜利！</strong>`;
  $('#settle-rows').innerHTML = rows;
}

export function bindHandSelection(ui, onChange) {
  const area = $('#hand-groups');
  area.onclick = (e) => {
    const card = e.target.closest('.card[data-selectable]');
    if (!card) return;
    const id = card.dataset.id;
    if (ui.selected.has(id)) ui.selected.delete(id);
    else ui.selected.add(id);
    card.classList.toggle('selected');
    onChange?.();
  };
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function getSelectedCards(state, ui) {
  const hand = state.hands[state.localSeat] || [];
  return hand.filter((c) => ui.selected.has(c.id));
}
