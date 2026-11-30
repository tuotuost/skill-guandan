/**
 * DOM rendering for lobby, room, table, settlement.
 */

import {
  SUIT_SYMBOL, SUIT_COLOR, displayRank, isWild, isLevelCard,
  isLegalTributeCard, isLegalReturnTributeCard,
} from './cards.js';
import { levelView, seatName, teamOf, PHASE } from './game.js';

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

export function renderCard(card, {
  tiny = false, selectable = false, selected = false, disabled = false, levelRank = '2',
} = {}) {
  const el = document.createElement('div');
  el.className = 'card';
  if (tiny) el.classList.add('tiny');
  if (selected) el.classList.add('selected');
  if (disabled) el.classList.add('disabled');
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
  if (selectable && !disabled) el.dataset.selectable = '1';
  if (disabled) el.dataset.disabled = '1';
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

export function renderTable(state, ui) {
  showScreen('table');
  const lv = levelView(state);
  $('#score-us').textContent = displayLevel(lv.us);
  $('#score-them').textContent = displayLevel(lv.them);
  $('#goal-text').textContent = `目标 过${state.goal} · 打${lv.bank}`;

  const felt = $('#felt');
  $all('.seat', felt).forEach((el) => {
    const pos = el.dataset.pos;
    const absSeat = (state.localSeat + { bottom: 0, right: 1, top: 2, left: 3 }[pos]) % 4;
    renderSeat(el, state, absSeat, pos, ui);
  });

  $('#center-msg').textContent = state.message || '';

  const isMine = state.phase === PHASE.PLAY && state.currentSeat === state.localSeat;
  const canPass = isMine && !!state.lastCombo;
  $('#btn-play').disabled = !isMine;
  $('#btn-pass').disabled = !canPass;
  $('#btn-hint').disabled = !isMine;
  $('#btn-play').classList.toggle('hidden', !isMine && state.phase === PHASE.PLAY);
  $('#btn-pass').classList.toggle('hidden', !isMine);
  $('#btn-hint').classList.toggle('hidden', !isMine);

  const timer = $('#turn-timer');
  if (timer) {
    if (isMine && ui.turnSecondsLeft != null) {
      timer.classList.remove('hidden');
      const num = $('#turn-timer-num');
      if (num) num.textContent = String(ui.turnSecondsLeft);
      timer.classList.toggle('urgent', ui.turnSecondsLeft <= 5);
    } else if (!isMine) {
      timer.classList.add('hidden');
    }
  }

  const tributeHint = $('#tribute-hint');
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    tributeHint.classList.remove('hidden');
    tributeHint.textContent = state.phase === PHASE.TRIBUTE
      ? '进贡：只能选最大的牌'
      : '还贡：只能还3–10点的牌';
    $('#btn-play').textContent = state.phase === PHASE.TRIBUTE ? '进贡' : '还贡';
    $('#btn-play').disabled = false;
    $('#btn-play').classList.remove('hidden');
    $('#btn-pass').classList.add('hidden');
    $('#btn-hint').classList.add('hidden');
    timer?.classList.add('hidden');
  } else {
    tributeHint.classList.add('hidden');
    $('#btn-play').textContent = '出牌';
  }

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

function cardSelectable(card, state) {
  const hand = state.hands[state.localSeat] || [];
  if (state.phase === PHASE.TRIBUTE) {
    return isLegalTributeCard(card, hand, state.bankLevel);
  }
  if (state.phase === PHASE.RETURN_TRIBUTE) {
    return isLegalReturnTributeCard(card);
  }
  return true;
}

function renderHand(container, state, ui) {
  container.innerHTML = '';
  const groups = ui.groups || state.arranged[state.localSeat] || [];
  const selected = ui.selected || new Set();
  const levelRank = state.bankLevel;
  const mode = ui.arrangeMode || 'none';

  container.classList.toggle('mode-smart', mode === 'smart' || mode === 'manual');
  container.classList.toggle('mode-auto', mode === 'auto');
  container.classList.toggle('mode-manual', mode === 'manual');
  container.classList.toggle('mode-none', mode === 'none');

  // Drop illegal selections during tribute phases
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    for (const id of [...selected]) {
      const card = (state.hands[state.localSeat] || []).find((c) => c.id === id);
      if (!card || !cardSelectable(card, state)) selected.delete(id);
    }
  }

  for (const g of groups) {
    const wrap = document.createElement('div');
    // Only the unlabeled singles stream is horizontal; pairs/combos stack vertically
    const isStream = g.kind === 'singles' || (g.kind === 'single' && !g.label) || (g.cards.length === 1 && !g.label);
    wrap.className = 'hand-group' + (isStream ? ' row' : ' stack-col');
    if (g.kind === 'bomb') wrap.classList.add('kind-bomb');
    if (g.kind === 'consec' || g.kind === 'plate' || g.kind === 'straight' || g.kind === 'sf' || g.kind === 'fullhouse') {
      wrap.classList.add('kind-combo');
    }
    const stack = document.createElement('div');
    stack.className = 'stack';
    for (const c of g.cards) {
      const ok = cardSelectable(c, state);
      stack.appendChild(renderCard(c, {
        selectable: ok,
        selected: selected.has(c.id),
        disabled: !ok,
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

/**
 * Click toggle + pointer drag/swipe multi-select across hand cards.
 */
export function bindHandSelection(ui, onChange) {
  const area = $('#hand-groups');
  let dragging = false;
  let dragMode = null; // 'add' | 'remove'
  let suppressClick = false;
  const touched = new Set();

  const cardFromPoint = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest?.('.card[data-selectable]') || null;
  };

  const applyCard = (card) => {
    if (!card || card.dataset.disabled === '1') return;
    const id = card.dataset.id;
    if (!id || touched.has(id)) return;
    touched.add(id);
    if (dragMode === 'add') {
      ui.selected.add(id);
      card.classList.add('selected');
    } else if (dragMode === 'remove') {
      ui.selected.delete(id);
      card.classList.remove('selected');
    }
    onChange?.();
  };

  area.onpointerdown = (e) => {
    const card = e.target.closest('.card[data-selectable]');
    if (!card) return;
    e.preventDefault();
    dragging = true;
    suppressClick = true;
    touched.clear();
    const id = card.dataset.id;
    const wasSelected = ui.selected.has(id);
    dragMode = wasSelected ? 'remove' : 'add';
    area.setPointerCapture?.(e.pointerId);
    applyCard(card);
  };

  area.onpointermove = (e) => {
    if (!dragging) return;
    applyCard(cardFromPoint(e.clientX, e.clientY));
  };

  const endDrag = () => {
    dragging = false;
    dragMode = null;
    touched.clear();
  };

  area.onpointerup = endDrag;
  area.onpointercancel = endDrag;
  area.onpointerleave = (e) => {
    if (dragging && e.buttons === 0) endDrag();
  };

  // Suppress the click that follows pointerup (avoids double toggle)
  area.onclick = (e) => {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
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
