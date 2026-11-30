/**
 * App entry: lobby → room → play → settle (local AI + optional multiplayer).
 */

import {
  createInitialState, addPlayer, addAI, fillAI, startHand, playCards, pass,
  submitTribute, submitReturnTribute, runAITurn, runAITribute, rematchSameRoom,
  dissolveToLobby, PHASE, startMatch, finishSkillPickAndDeal, resumeAfterSkillPrompt,
  allSkillsPicked,
} from './game.js';
import {
  autoArrange, defaultArrange, arrangeByMode,
  arrangeSelectedCards, restoreSelectedGroups,
} from './arrange.js';
import { aiChoosePlay } from './ai.js';
import {
  showScreen, renderLobby, renderRoomWait, renderTable, renderSkillPick, toast,
  bindHandSelection, getSelectedCards, $, showSkillDesc, hideSkillDesc,
} from './ui.js';
import { NetClient, defaultWsUrl } from './network.js';
import {
  pickSkillGroup, resolveSkillAction, autoPickSkill, PICK_SECONDS,
} from './skills/engine.js';

const TURN_SECONDS = 15;

const net = new NetClient();
let state = createInitialState();
let mode = 'local'; // 'local' | 'online'
let rooms = [];
let aiTimer = null;
let turnTimerId = null;
let turnEndsAt = 0;
let turnSeatKey = null; // `${handId}-${seat}` to restart timer once per turn
let hintSelectionKey = null;

const ui = {
  selected: new Set(),
  groups: null,
  arrangeMode: 'none', // none | auto | manual
  manualSpecs: [],
  turnSecondsLeft: null,
  skillPickSecondsLeft: null,
  skillPromptSecondsLeft: null,
  skillDraft: {},
  lastBannerId: null,
  bannerShownAt: 0,
  bannerHideTimer: null,
};

let skillPickTimerId = null;
let skillPromptTimerId = null;

function selectionKey(set) {
  return [...(set || [])].sort().join(',');
}

function clearHintMemory() {
  hintSelectionKey = null;
}

function afterArrangeRender() {
  renderTable(state, ui);
  updateTimerDom(ui.turnSecondsLeft);
}

function playerName() {
  return $('#player-name')?.value?.trim() || net.playerName;
}

function syncGroupsFromHand() {
  const hand = state.hands?.[state.localSeat] || [];
  if (ui.arrangeMode === 'auto') {
    ui.groups = autoArrange(hand, state.bankLevel);
    return;
  }
  if (ui.arrangeMode === 'manual' && ui.groups?.length) {
    const ids = new Set(hand.map((c) => c.id));
    ui.groups = ui.groups
      .map((g) => ({ ...g, cards: g.cards.filter((c) => ids.has(c.id)) }))
      .filter((g) => g.cards.length);
    const present = new Set(flattenGroupIds(ui.groups));
    const missing = hand.filter((c) => !present.has(c.id));
    if (missing.length) {
      ui.groups.push({ label: '', kind: 'singles', cards: missing });
    }
    if (!ui.groups.length) {
      ui.arrangeMode = 'none';
      ui.groups = defaultArrange(hand, state.bankLevel);
    }
    return;
  }
  ui.arrangeMode = 'none';
  ui.groups = arrangeByMode(hand, state.bankLevel, 'none');
}

function flattenGroupIds(groups) {
  return (groups || []).flatMap((g) => g.cards.map((c) => c.id));
}

function refreshLobby() {
  showScreen('lobby');
  renderLobby(rooms, { connected: net.connected });
}

function refresh() {
  if (state.phase === PHASE.LOBBY && !state.roomId) {
    clearTurnTimer();
    clearSkillPickTimer();
    clearSkillPromptTimer();
    refreshLobby();
    return;
  }
  if (state.roomId && state.phase === PHASE.LOBBY) {
    clearTurnTimer();
    clearSkillPickTimer();
    clearSkillPromptTimer();
    renderRoomWait(state);
    return;
  }
  if (state.phase === PHASE.SKILL_PICK) {
    clearTurnTimer();
    renderSkillPick(state, ui);
    scheduleSkillPickTimer();
    scheduleAI();
    maybeFinishSkillPick();
    return;
  }
  if ([PHASE.DEALING, PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE, PHASE.PLAY, PHASE.SETTLE].includes(state.phase)) {
    clearSkillPickTimer();
    if (!ui.groups) syncGroupsFromHand();
    renderTable(state, ui);
    scheduleSkillPromptTimer();
    scheduleAI();
    scheduleHumanTurnTimer();
    return;
  }
  if (state.roomId) {
    clearTurnTimer();
    renderRoomWait(state);
  }
}

function maybeFinishSkillPick() {
  if (state.phase !== PHASE.SKILL_PICK) return;
  if (!allSkillsPicked(state)) return;
  if (mode === 'online') return; // server deals
  const s = finishSkillPickAndDeal(state);
  ui.selected = new Set();
  ui.arrangeMode = 'none';
  ui.groups = null;
  ui.skillDraft = {};
  setState(s);
}

function clearSkillPickTimer() {
  if (skillPickTimerId) {
    clearInterval(skillPickTimerId);
    skillPickTimerId = null;
  }
  ui.skillPickSecondsLeft = null;
}

function scheduleSkillPickTimer() {
  if (state.phase !== PHASE.SKILL_PICK) {
    clearSkillPickTimer();
    return;
  }
  if (skillPickTimerId) return;
  const deadline = state.skills?.pickDeadline || (Date.now() + PICK_SECONDS * 1000);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    ui.skillPickSecondsLeft = left;
    const el = $('#skill-pick-timer');
    if (el) el.textContent = String(left);
    if (left <= 0) {
      clearSkillPickTimer();
      if (mode === 'online') {
        if (!state.skills?.chosen?.[state.localSeat]) {
          net.gameAction('skill_pick', { groupId: state.skills?.offered?.[state.localSeat]?.[0] });
        }
        return;
      }
      let s = state;
      if (!s.skills?.chosen?.[s.localSeat]) {
        s = autoPickSkill(s, s.localSeat).state;
      }
      // AI picks
      s = runAITurn({ ...s, phase: PHASE.SKILL_PICK });
      setState(s);
      maybeFinishSkillPick();
    }
  };
  tick();
  skillPickTimerId = setInterval(tick, 200);
}

function clearSkillPromptTimer() {
  if (skillPromptTimerId) {
    clearInterval(skillPromptTimerId);
    skillPromptTimerId = null;
  }
  ui.skillPromptSecondsLeft = null;
}

function scheduleSkillPromptTimer() {
  const prompt = state.skills?.prompt;
  if (!prompt || prompt.seat !== state.localSeat) {
    clearSkillPromptTimer();
    return;
  }
  if (skillPromptTimerId) return;
  const deadline = prompt.deadline || (Date.now() + 12000);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    ui.skillPromptSecondsLeft = left;
    const el = $('#skill-confirm-timer');
    if (el) el.textContent = String(left);
    if (left <= 0) {
      clearSkillPromptTimer();
      onSkillCancel();
    }
  };
  tick();
  skillPromptTimerId = setInterval(tick, 200);
}

function setState(next) {
  const prevHandLen = state.hands?.[state.localSeat]?.length;
  const prevSeat = state.currentSeat;
  state = next;
  if ([PHASE.PLAY, PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE, PHASE.DEALING].includes(state.phase)) {
    const handLen = state.hands?.[state.localSeat]?.length;
    // Re-apply player's arrange mode when hand composition changes (not force unsorted)
    if (handLen !== prevHandLen || prevSeat !== state.currentSeat || !ui.groups) {
      syncGroupsFromHand();
    } else {
      // Filter out cards no longer in hand (safety)
      const ids = new Set((state.hands[state.localSeat] || []).map((c) => c.id));
      ui.groups = (ui.groups || [])
        .map((g) => ({ ...g, cards: g.cards.filter((c) => ids.has(c.id)) }))
        .filter((g) => g.cards.length);
      if (!ui.groups.length) syncGroupsFromHand();
    }
  }
  refresh();
}

function clearTurnTimer() {
  if (turnTimerId) {
    clearInterval(turnTimerId);
    turnTimerId = null;
  }
  turnEndsAt = 0;
  turnSeatKey = null;
  ui.turnSecondsLeft = null;
  const el = $('#turn-timer');
  if (el) el.classList.add('hidden');
}

function scheduleHumanTurnTimer() {
  const isMine = state.phase === PHASE.PLAY && state.currentSeat === state.localSeat;
  const seat = state.seats[state.localSeat];
  if (!isMine || seat?.isAI) {
    clearTurnTimer();
    updateTimerDom(null);
    return;
  }

  const key = `${state.history?.length || 0}-${state.currentSeat}-${state.hands[state.localSeat]?.length}`;
  if (turnSeatKey === key && turnTimerId) {
    // keep running
    return;
  }

  clearTurnTimer();
  turnSeatKey = key;
  turnEndsAt = Date.now() + TURN_SECONDS * 1000;
  ui.turnSecondsLeft = TURN_SECONDS;
  updateTimerDom(TURN_SECONDS);

  turnTimerId = setInterval(() => {
    const left = Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
    ui.turnSecondsLeft = left;
    updateTimerDom(left);
    if (left <= 0) {
      clearTurnTimer();
      autoPlayOnTimeout();
    }
  }, 200);
}

function updateTimerDom(seconds) {
  const wrap = $('#turn-timer');
  const num = $('#turn-timer-num');
  if (!wrap || !num) return;
  if (seconds == null) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  num.textContent = String(seconds);
  wrap.classList.toggle('urgent', seconds <= 5);
}

function autoPlayOnTimeout() {
  if (state.phase !== PHASE.PLAY || state.currentSeat !== state.localSeat) return;
  const seat = state.localSeat;
  const prev = state.lastCombo && state.lastComboSeat !== seat ? state.lastCombo : null;
  const choice = aiChoosePlay(state.hands[seat], prev, state.bankLevel, {
    seat,
    lastComboSeat: state.lastComboSeat,
  });
  toast(choice.action === 'pass' ? '超时，自动不出' : '超时，自动出牌');
  if (mode === 'online') {
    if (choice.action === 'pass') net.gameAction('pass', {});
    else net.gameAction('play', { cardIds: choice.cards.map((c) => c.id) });
    return;
  }
  if (choice.action === 'pass') {
    const r = pass(state, state.localSeat);
    if (!r.error) {
      ui.selected = new Set();
      setState(r.state);
    }
  } else {
    const r = playCards(state, state.localSeat, choice.cards);
    if (!r.error) {
      ui.selected = new Set();
      setState(r.state);
    }
  }
}

function applyHint() {
  if (state.phase !== PHASE.PLAY || state.currentSeat !== state.localSeat) {
    toast('未轮到你出牌');
    return;
  }
  const seat = state.localSeat;
  const prev = state.lastCombo && state.lastComboSeat !== seat ? state.lastCombo : null;
  const choice = aiChoosePlay(state.hands[seat], prev, state.bankLevel, {
    seat,
    lastComboSeat: state.lastComboSeat,
  });
  if (choice.action === 'pass') {
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast('没有可压的牌，建议不出');
    return;
  }
  const ids = choice.cards.map((c) => c.id);
  const key = [...ids].sort().join(',');
  // Second click on same hint clears selection
  if (hintSelectionKey === key && selectionKey(ui.selected) === key) {
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast('已取消提示');
    return;
  }
  ui.selected = new Set(ids);
  hintSelectionKey = key;
  afterArrangeRender();
  toast('已选中提示牌型');
}

function scheduleAI() {
  clearTimeout(aiTimer);
  if (mode === 'online') return;
  if (state.phase === PHASE.SETTLE || state.phase === PHASE.LOBBY) return;

  if (state.phase === PHASE.SKILL_PICK) {
    const needAI = state.seats.some((p, i) => p?.isAI && !state.skills?.chosen?.[i]);
    if (needAI) {
      aiTimer = setTimeout(() => {
        setState(runAITurn(state));
        maybeFinishSkillPick();
      }, 400);
    }
    return;
  }

  // Skill prompt for AI
  if (state.skills?.prompt && state.seats[state.skills.prompt.seat]?.isAI) {
    aiTimer = setTimeout(() => {
      let s = runAITurn(state);
      if (s._skillForcePassSeat != null) {
        const ps = s._skillForcePassSeat;
        delete s._skillForcePassSeat;
        const r = pass(s, ps);
        s = r.state;
      } else if (!s.skills?.prompt) {
        s = resumeAfterSkillPrompt(s);
      }
      ui.skillDraft = {};
      setState(s);
    }, 500);
    return;
  }

  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    aiTimer = setTimeout(() => {
      setState(runAITribute(state));
    }, 600);
    return;
  }

  if (state.phase === PHASE.PLAY) {
    // Human prompt blocks
    if (state.skills?.prompt) return;
    const p = state.seats[state.currentSeat];
    if (p?.isAI) {
      aiTimer = setTimeout(() => {
        setState(runAITurn(state));
      }, 700 + Math.random() * 500);
    }
  }
}

/* ---------- Lobby actions ---------- */

function createLocalRoom() {
  const id = String(Math.floor(100000 + Math.random() * 900000));
  net.playerName = playerName();
  localStorage.setItem('gd-name', net.playerName);
  let s = createInitialState({ roomId: id });
  s.phase = PHASE.LOBBY;
  s = addPlayer(s, 0, {
    id: net.playerId,
    name: net.playerName,
    isAI: false,
    isHost: true,
  });
  s.localSeat = 0;
  mode = 'local';
  ui.selected = new Set();
  ui.groups = null;
  ui.arrangeMode = 'none';
  setState(s);
  toast(`房间 ${id} 已创建`);
}

function joinLocalByCode(code) {
  toast('单机模式：请创建房间并加人机。联机请启动 server。');
  if (!net.connected) return;
  net.joinRoom(code);
}

/* ---------- Buttons ---------- */

function wire() {
  $('#btn-create').onclick = () => {
    net.playerName = playerName();
    localStorage.setItem('gd-name', net.playerName);
    if (net.connected) net.createRoom('A');
    else createLocalRoom();
  };

  $('#btn-join').onclick = () => {
    const code = $('#join-code').value.trim();
    if (!code) return toast('请输入房间号');
    net.playerName = playerName();
    if (net.connected) net.joinRoom(code);
    else joinLocalByCode(code);
  };

  $('#btn-random-join').onclick = () => {
    if (net.connected && rooms.length) {
      const open = rooms.find((r) => r.count < 4);
      if (open) net.joinRoom(open.id);
      else toast('没有可加入的房间');
    } else {
      createLocalRoom();
    }
  };

  $('#room-grid').onclick = (e) => {
    const btn = e.target.closest('[data-join]');
    if (!btn) return;
    net.playerName = playerName();
    if (net.connected) net.joinRoom(btn.dataset.join);
    else toast('请先启动联机服务器，或点「创建房间」单机游玩');
  };

  $('#btn-add-ai').onclick = () => {
    if (mode === 'online') {
      net.addBot();
      return;
    }
    const empty = state.seats.findIndex((p) => !p);
    if (empty < 0) return toast('座位已满');
    setState(addAI(state, empty));
  };

  $('#btn-fill-ai').onclick = () => {
    if (mode === 'online') {
      for (let i = 0; i < 3; i++) net.addBot();
      return;
    }
    setState(fillAI(state));
  };

  $('#btn-start').onclick = () => {
    if (mode === 'online') {
      net.startGame();
      return;
    }
    let s = fillAI(state);
    s = startMatch(s);
    ui.selected = new Set();
    ui.arrangeMode = 'none';
    ui.groups = null;
    ui.skillDraft = {};
    setState(s);
  };

  $('#skill-offer-row')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-group-id]');
    if (!card || state.phase !== PHASE.SKILL_PICK) return;
    const groupId = card.dataset.groupId;
    if (mode === 'online') {
      net.gameAction('skill_pick', { groupId });
      return;
    }
    const r = pickSkillGroup(state, state.localSeat, groupId);
    if (r.error) return toast(r.error);
    setState(r.state);
    maybeFinishSkillPick();
  });

  // Skill icons: click → desc; ready active → activate
  document.addEventListener('click', (e) => {
    const icon = e.target.closest('.skill-icon');
    if (!icon) return;
    const seat = Number(icon.dataset.seat);
    const skillId = icon.dataset.skillId;
    if (Number.isNaN(seat) || !skillId) return;

    const inst = state.skills?.instances?.[seat];
    const sk = inst?.skills?.find((x) => x.id === skillId);
    if (!sk) return;

    // Self active + eligible → start activation; else show description
    if (seat === state.localSeat && sk.type === 'active' && !(sk.usesLeft != null && sk.usesLeft <= 0)) {
      if (mode === 'online') {
        net.gameAction('skill', { kind: 'activate', skillId });
        return;
      }
      const r = resolveSkillAction(state, state.localSeat, { kind: 'activate', skillId });
      if (r.error) {
        showSkillDesc(state, seat, skillId);
        toast(r.error);
        return;
      }
      ui.skillDraft = {};
      setState(r.state);
      return;
    }
    showSkillDesc(state, seat, skillId);
  });

  $('#btn-skill-desc-close')?.addEventListener('click', () => hideSkillDesc());
  $('#skill-desc-panel')?.addEventListener('click', (e) => {
    if (e.target.id === 'skill-desc-panel') hideSkillDesc();
  });

  $('#skill-confirm-body')?.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-option]');
    if (opt) {
      ui.skillDraft = { ...ui.skillDraft, option: opt.dataset.option };
      renderTable(state, ui);
      return;
    }
    const seatChip = e.target.closest('[data-target-seat]');
    if (seatChip) {
      ui.skillDraft = { ...ui.skillDraft, targetSeat: Number(seatChip.dataset.targetSeat) };
      renderTable(state, ui);
      return;
    }
    const card = e.target.closest('[data-prompt-card]');
    if (!card) return;
    const id = card.dataset.promptCard;
    const prompt = state.skills?.prompt;
    if (!prompt) return;
    if (prompt.kind === 'steal_from_straight' || prompt.kind === 'bomb_discard') {
      ui.skillDraft = { ...ui.skillDraft, cardId: id, cardIds: [id] };
    } else if (prompt.kind === 'seize_pass') {
      const set = new Set(ui.skillDraft.cardIds || []);
      if (set.has(id)) set.delete(id);
      else if (set.size < 2) set.add(id);
      ui.skillDraft = { ...ui.skillDraft, cardIds: [...set] };
    } else if (prompt.kind === 'force_a2345') {
      const set = new Set(ui.skillDraft.cardIds || []);
      if (set.has(id)) set.delete(id);
      else if (set.size < 3) set.add(id);
      ui.skillDraft = { ...ui.skillDraft, cardIds: [...set] };
    } else if (prompt.kind === 'opening_gift') {
      const set = new Set(ui.skillDraft.cardIds || []);
      if (set.has(id)) set.delete(id);
      else if (set.size < 2) set.add(id);
      ui.skillDraft = { ...ui.skillDraft, cardIds: [...set] };
    } else if (prompt.kind === 'cede_lead') {
      const set = new Set(ui.skillDraft.cardIds || []);
      if (set.has(id)) set.delete(id);
      else if (set.size < 2) set.add(id);
      ui.skillDraft = { ...ui.skillDraft, cardIds: [...set] };
    }
    renderTable(state, ui);
  });

  $('#btn-skill-cancel')?.addEventListener('click', () => onSkillCancel());
  $('#btn-skill-ok')?.addEventListener('click', () => onSkillConfirm());

  $('#btn-leave-room').onclick = () => {
    if (mode === 'online') net.leaveRoom();
    clearTurnTimer();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
  };

  $('#btn-play').onclick = () => onPlay();
  $('#btn-pass').onclick = () => onPass();
  $('#btn-hint').onclick = () => applyHint();

  // 一键理: toggle — first arranges all; second restores entire hand
  $('#btn-arrange').onclick = () => {
    const hand = state.hands[state.localSeat] || [];
    if (ui.arrangeMode === 'auto') {
      ui.arrangeMode = 'none';
      ui.manualSpecs = [];
      ui.selected = new Set();
      clearHintMemory();
      ui.groups = defaultArrange(hand, state.bankLevel);
      afterArrangeRender();
      toast('已取消一键理牌');
      return;
    }
    ui.arrangeMode = 'auto';
    ui.manualSpecs = [];
    ui.selected = new Set();
    clearHintMemory();
    ui.groups = autoArrange(hand, state.bankLevel);
    afterArrangeRender();
    toast('一键理牌完成');
  };

  // 自主理: only group a valid selected combo; if 一键理 active, restore all first
  $('#btn-manual-arrange').onclick = () => {
    const hand = state.hands[state.localSeat] || [];
    const selected = getSelectedCards(state, ui);
    if (!selected.length) {
      toast('请先选择要理的牌');
      return;
    }
    if (ui.arrangeMode === 'auto') {
      ui.arrangeMode = 'none';
      ui.groups = defaultArrange(hand, state.bankLevel);
      ui.manualSpecs = [];
    }
    const base = ui.groups || defaultArrange(hand, state.bankLevel);
    const result = arrangeSelectedCards(base, selected, state.bankLevel);
    if (result.error) {
      toast(result.error);
      return;
    }
    const selectedIds = new Set(selected.map((c) => c.id));
    const label = result.groups.find((g) => g.cards.some((c) => selectedIds.has(c.id)) && g.label)?.label;
    ui.arrangeMode = 'manual';
    ui.groups = result.groups;
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast(label ? `已理成${label}` : '自主理牌完成');
  };

  // 恢复: ungroup only currently selected arranged group(s)
  $('#btn-reset-sel').onclick = () => {
    const hand = state.hands[state.localSeat] || [];
    const base = ui.groups || defaultArrange(hand, state.bankLevel);
    const result = restoreSelectedGroups(base, ui.selected, state.bankLevel);
    if (result.error) {
      toast(result.error);
      return;
    }
    ui.groups = result.groups;
    const stillArranged = result.groups.some((g) => g.label || (g.kind !== 'singles' && g.kind !== 'single'));
    ui.arrangeMode = stillArranged ? 'manual' : 'none';
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast('已恢复选中牌组');
  };

  $('#btn-rematch').onclick = () => {
    if (mode === 'online') {
      net.rematch();
      return;
    }
    ui.selected = new Set();
    ui.arrangeMode = 'none';
    ui.groups = null;
    setState(rematchSameRoom(state));
  };

  $('#btn-dissolve').onclick = () => {
    if (mode === 'online') net.dissolve();
    clearTurnTimer();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
    toast('房间已解散');
  };

  bindHandSelection(ui, () => {
    // selection changed via click/drag — keep timer visible
    updateTimerDom(ui.turnSecondsLeft);
  });

  const nameInput = $('#player-name');
  if (nameInput && !nameInput.value) nameInput.value = net.playerName;
}

function onPlay() {
  const cards = getSelectedCards(state, ui);
  if (!cards.length) return toast('请选择牌');

  if (state.phase === PHASE.TRIBUTE) {
    if (cards.length !== 1) return toast('进贡请选一张最大的牌');
    if (mode === 'online') {
      net.gameAction('tribute', { cardId: cards[0].id });
      return;
    }
    const r = submitTribute(state, state.localSeat, cards[0].id);
    if (r.error) return toast(r.error);
    ui.selected = new Set();
    clearHintMemory();
    setState(r.state);
    return;
  }
  if (state.phase === PHASE.RETURN_TRIBUTE) {
    if (cards.length !== 1) return toast('还贡请选一张3–10点的牌');
    if (mode === 'online') {
      net.gameAction('return_tribute', { cardId: cards[0].id });
      return;
    }
    const r = submitReturnTribute(state, state.localSeat, cards[0].id);
    if (r.error) return toast(r.error);
    ui.selected = new Set();
    clearHintMemory();
    setState(r.state);
    return;
  }

  if (mode === 'online') {
    clearHintMemory();
    net.gameAction('play', { cardIds: cards.map((c) => c.id) });
    return;
  }

  const r = playCards(state, state.localSeat, cards);
  if (r.error) return toast(r.error);
  ui.selected = new Set();
  clearHintMemory();
  setState(r.state);
}

function onPass() {
  if (mode === 'online') {
    clearHintMemory();
    net.gameAction('pass', {});
    return;
  }
  const r = pass(state, state.localSeat);
  if (r.error) return toast(r.error);
  ui.selected = new Set();
  clearHintMemory();
  setState(r.state);
}

function onSkillCancel() {
  if (!state.skills?.prompt || state.skills.prompt.seat !== state.localSeat) return;
  if (mode === 'online') {
    net.gameAction('skill', { kind: 'cancel' });
    ui.skillDraft = {};
    return;
  }
  const r = resolveSkillAction(state, state.localSeat, { kind: 'cancel' });
  ui.skillDraft = {};
  clearSkillPromptTimer();
  let s = r.state;
  s = resumeAfterSkillPrompt(s);
  setState(s);
}

function onSkillConfirm() {
  if (!state.skills?.prompt || state.skills.prompt.seat !== state.localSeat) return;
  const draft = ui.skillDraft || {};
  const payload = {
    kind: 'confirm',
    option: draft.option,
    cardId: draft.cardId,
    cardIds: draft.cardIds,
    targetSeat: draft.targetSeat,
  };
  if (mode === 'online') {
    net.gameAction('skill', payload);
    ui.skillDraft = {};
    return;
  }
  const r = resolveSkillAction(state, state.localSeat, payload);
  if (r.error) return toast(r.error);
  ui.skillDraft = {};
  clearSkillPromptTimer();
  let s = r.state;
  if (r.forcePass) {
    const pr = pass(s, state.localSeat);
    if (!pr.error) s = pr.state;
  } else {
    s = resumeAfterSkillPrompt(s);
  }
  setState(s);
}

/* ---------- Online handlers ---------- */

function wireNet() {
  net.on('room_list', (msg) => {
    rooms = msg.rooms || [];
    if (!state.roomId) refreshLobby();
  });

  net.on('room_update', (msg) => {
    mode = 'online';
    state = msg.state;
    state.localSeat = msg.localSeat ?? state.localSeat;
    ui.arrangeMode = 'none';
    syncGroupsFromHand();
    ui.selected = new Set();
    refresh();
  });

  net.on('game_state', (msg) => {
    mode = 'online';
    const prevLen = state.hands?.[state.localSeat]?.length;
    state = msg.state;
    state.localSeat = msg.localSeat ?? state.localSeat;
    const handLen = state.hands?.[state.localSeat]?.length;
    if (handLen !== prevLen || !ui.groups) syncGroupsFromHand();
    refresh();
  });

  net.on('error', (msg) => toast(msg.message || '错误'));

  net.on('left', () => {
    clearTurnTimer();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
  });

  net.on('disconnect', () => {
    if (mode === 'online') toast('与服务器断开，可继续单机');
    refreshLobby();
  });
}

async function boot() {
  wire();
  wireNet();
  refreshLobby();

  const solo = new URLSearchParams(location.search).has('solo');
  if (solo) {
    toast('单机模式');
    return;
  }

  const url = defaultWsUrl();
  const ok = await net.connect(url);
  if (ok) {
    toast('已连接联机服务');
    net.listRooms();
  } else {
    toast('单机模式（可创建房间+人机）');
  }
}

boot();

// Test / screenshot hook
window.__GUANDAN__ = {
  getState: () => state,
  getMode: () => mode,
  getUi: () => ui,
  arrange() {
    ui.arrangeMode = 'auto';
    ui.groups = autoArrange(state.hands[state.localSeat], state.bankLevel);
    renderTable(state, ui);
  },
  arrangeSelected(cardIds) {
    const hand = state.hands[state.localSeat] || [];
    const selected = hand.filter((c) => cardIds.includes(c.id));
    const base = ui.groups || defaultArrange(hand, state.bankLevel);
    const result = arrangeSelectedCards(base, selected, state.bankLevel);
    if (result.error) return result;
    ui.arrangeMode = 'manual';
    ui.groups = result.groups;
    ui.selected = new Set();
    renderTable(state, ui);
    return result;
  },
  resetArrange() {
    ui.arrangeMode = 'none';
    ui.groups = defaultArrange(state.hands[state.localSeat], state.bankLevel);
    renderTable(state, ui);
  },
  async playToSettle(maxSteps = 400) {
    clearTimeout(aiTimer);
    clearTurnTimer();
    clearSkillPickTimer();
    let steps = 0;
    while (steps++ < maxSteps && state.phase !== PHASE.SETTLE) {
      if (state.phase === PHASE.SKILL_PICK) {
        setState(runAITurn(state));
        if (allSkillsPicked(state)) {
          setState(finishSkillPickAndDeal(state));
        }
        continue;
      }
      if (state.skills?.prompt) {
        setState(runAITurn(state));
        if (state._skillForcePassSeat != null) {
          const ps = state._skillForcePassSeat;
          delete state._skillForcePassSeat;
          const r = pass(state, ps);
          if (!r.error) setState(r.state);
        } else if (!state.skills?.prompt) {
          setState(resumeAfterSkillPrompt(state));
        }
        continue;
      }
      if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
        setState(runAITribute(state));
        if (state.phase === PHASE.TRIBUTE) {
          const step = state.tributeState.steps.find((t) => t.from === state.localSeat && !t.card);
          if (step) {
            const card = state.hands[state.localSeat][0];
            const r = submitTribute(state, state.localSeat, card.id);
            if (!r.error) setState(r.state);
          }
        }
        if (state.phase === PHASE.RETURN_TRIBUTE) {
          const step = state.tributeState.returnSteps.find((t) => t.from === state.localSeat && !t.card);
          if (step) {
            const card = state.hands[state.localSeat][state.hands[state.localSeat].length - 1];
            const r = submitReturnTribute(state, state.localSeat, card.id);
            if (!r.error) setState(r.state);
          }
        }
        continue;
      }
      if (state.phase !== PHASE.PLAY) break;
      const seat = state.currentSeat;
      if (state.seats[seat]?.isAI) {
        setState(runAITurn(state));
      } else {
        const prev = state.lastCombo && state.lastComboSeat !== seat ? state.lastCombo : null;
        const choice = aiChoosePlay(state.hands[seat], prev, state.bankLevel, {
          seat,
          lastComboSeat: state.lastComboSeat,
        });
        if (choice.action === 'pass') {
          const r = pass(state, seat);
          if (r.error) break;
          setState(r.state);
        } else {
          const r = playCards(state, seat, choice.cards);
          if (r.error) break;
          setState(r.state);
        }
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    return state.phase === PHASE.SETTLE;
  },
};
