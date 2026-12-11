/**
 * App entry: lobby → room → play → settle (local AI + optional multiplayer).
 */

import {
  createInitialState, addPlayer, addAI, fillAI, startHand, playCards, pass,
  submitTribute, submitReturnTribute, runAITurn, runAITribute, rematchSameRoom,
  dissolveToLobby, PHASE, startMatch, finishSkillPickAndDeal,
  allSkillsPicked, applySkillAction as resolveSkillAction,
} from './game.js';
import {
  autoArrange, defaultArrange, isArrangedGroup,
  autoArrangeKeepingManual, arrangeSelectedCards, restoreSelectedGroups,
} from './arrange.js';
import { aiChoosePlay } from './ai.js';
import {syncHandView, reconcileHandGroups} from './hand-view.js';
import {nextLegalHint, createHintCycle} from './hints.js';
const hintCycle = createHintCycle();
import {createCardEffectsRenderer, captureCardPositions} from './card-effects.js';
import {createPlayFx} from './play-fx.js';
import {
  showScreen, renderLobby, renderRoomWait, renderTable, renderSkillPick, toast,
  bindHandSelection, getSelectedCards, $, showSkillDesc, hideSkillDesc, showAllSkillGroups, renderCard,
  isMyTributeStep, renderTurnTimers,
} from './ui.js';
import { NetClient, defaultWsUrl } from './network.js';
import {
  pickSkillGroup, autoPickSkill, PICK_SECONDS, PICK_PREVIEW_SECONDS, skillEligible,
} from './skills/engine.js';

import {PROMPT_SECONDS, createTurnClock, syncTurnClock, createAIClock, aiWaitForState} from './timing.js';
const localTurnClock = createTurnClock();
const localAIClock = createAIClock();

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
  pendingGainIds: new Set(),
  groups: null,
  arrangeMode: 'auto', // none | auto | manual
  oneClickDone: false, // 一键理 toggle: a second click restores all singles
  manualSpecs: [],
  turnSecondsLeft: null,
  skillPickSecondsLeft: null,
  skillPromptSecondsLeft: null,
  skillDraft: {},
  lastBannerId: null,
  bannerShownAt: 0,
  bannerHideTimer: null,
};

const cardEffects = createCardEffectsRenderer({renderCard,onUpdate: () => {
  if ([PHASE.PLAY, PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE, PHASE.SETTLE].includes(state.phase)) renderTable(state, ui);
}});
const playFx = createPlayFx();

let skillPickTimerId = null;
let skillPromptTimerId = null;
let skillPromptKey = null;

function selectionKey(set) {
  return [...(set || [])].sort().join(',');
}

function clearHintMemory() {
  hintSelectionKey = null;
  Object.assign(hintCycle, createHintCycle());
}

function afterArrangeRender() {
  renderTable(state, ui);
  syncArrangeButton();
  updateTimerDom(ui.turnSecondsLeft);
}

/**
 * 一键理 / 自主理 share one slot in the tool bar.
 * >= 2 selected cards → 自主理 replaces 一键理; 0 or 1 → 一键理 is always shown.
 */
function syncArrangeButton() {
  const auto = $('#btn-arrange');
  const manual = $('#btn-manual-arrange');
  if (!auto || !manual) return;
  const many = (ui.selected?.size || 0) >= 2;
  auto.classList.toggle('hidden', many);
  manual.classList.toggle('hidden', !many);
  auto.dataset.action = many ? 'manual' : 'auto';
  manual.dataset.action = many ? 'manual' : 'auto';
}

function currentGroups() {
  return ui.groups || defaultArrange(state.hands?.[state.localSeat] || [], state.bankLevel);
}

function playerName() {
  return $('#player-name')?.value?.trim() || net.playerName;
}

/** Keep the typed nickname for this connection AND for a later reconnect's hello. */
function syncPlayerName() {
  net.playerName = playerName();
  localStorage.setItem('gd-name', net.playerName);
  return net.playerName;
}

function syncGroupsFromHand() {
  ui.groups = reconcileHandGroups(state.hands?.[state.localSeat] || [], state.bankLevel, ui.arrangeMode, ui.groups);
}

function refreshLobby() {
  showScreen('lobby');
  renderLobby(rooms, { connected: net.connected });
}

/** 新一局发牌后先把牌局淡入展示 5 秒，再淡出到选择技能页。
 *  纯展示层：不改 state.phase、不动服务端权威计时，倒计时与联机广播照常推进。 */
const SKILL_PICK_INTRO_MS = 5000;
const SKILL_PICK_FADE_MS = 500;
let skillPickIntroTimer = null;
let skillPickIntroFadeTimer = null;
function clearSkillPickIntro() {
  if (skillPickIntroTimer) { clearTimeout(skillPickIntroTimer); skillPickIntroTimer = null; }
  if (skillPickIntroFadeTimer) { clearTimeout(skillPickIntroFadeTimer); skillPickIntroFadeTimer = null; }
}
function clearIntroClasses() {
  $('#screen-table')?.classList.remove('peek-only', 'intro-preview', 'intro-visible', 'intro-fading');
  $('#screen-skill-pick')?.classList.remove('intro-enter', 'intro-visible');
}
function finishSkillPickIntro() {
  clearSkillPickIntro();
  ui.skillPickIntro = false;
  clearIntroClasses();
  if (state.phase !== PHASE.SKILL_PICK) { refresh(); return; }
  renderSkillPick(state, ui);
  const pick = $('#screen-skill-pick');
  pick?.classList.add('intro-enter');
  requestAnimationFrame(() => requestAnimationFrame(() => pick?.classList.add('intro-visible')));
  skillPickIntroFadeTimer = setTimeout(() => pick?.classList.remove('intro-enter', 'intro-visible'), SKILL_PICK_FADE_MS + 50);
}
function startSkillPickIntro() {
  ui.introShownFor = state.skills?.pickDeadline;
  ui.skillPickIntro = true;
  clearSkillPickIntro();
  const table = $('#screen-table');
  table?.classList.remove('intro-fading', 'intro-visible');
  table?.classList.add('peek-only', 'intro-preview');
  renderTable(state, ui);
  requestAnimationFrame(() => requestAnimationFrame(() => table?.classList.add('intro-visible')));
  skillPickIntroTimer = setTimeout(() => {
    table?.classList.remove('intro-visible');
    table?.classList.add('intro-fading');
    skillPickIntroFadeTimer = setTimeout(finishSkillPickIntro, SKILL_PICK_FADE_MS);
  }, SKILL_PICK_INTRO_MS);
}

/** 技能选择页按住按钮时临时切到牌桌查看自己已发到的手牌；松开即返回。
 *  只换渲染视图，不改 state.phase，选技能倒计时与联机状态照常推进。 */
function setPeekTable(on) {
  if (ui.skillPickIntro) return; // 开局 5 秒预览期间由 intro 独占视图
  const peeking = !!on;
  if (ui.peekTable === peeking) return;
  if (peeking && state.phase !== PHASE.SKILL_PICK) return;
  ui.peekTable = peeking;
  $('#screen-table')?.classList.toggle('peek-only', peeking);
  if (peeking) {
    renderTable(state, ui);
    return;
  }
  ui.selected?.clear();
  if (state.phase === PHASE.SKILL_PICK) renderSkillPick(state, ui);
  else refresh();
}

function refresh() {
  ui.online = mode === 'online';
  // 选技能阶段结束（超时/四家选完）时若还在预览/按住，必须解除只读视图，否则牌桌点不动。
  if (state.phase !== PHASE.SKILL_PICK && (ui.peekTable || ui.skillPickIntro)) {
    ui.peekTable = false;
    ui.skillPickIntro = false;
    clearSkillPickIntro();
    clearIntroClasses();
  }
  if (mode !== 'online') syncTurnClock(state, localTurnClock);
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
    // 新一局（pickDeadline 变化）先淡入牌局预览 5 秒，之后才进入选择技能页
    const newIntro = !!state.skills?.pickDeadline
      && ui.introShownFor !== state.skills.pickDeadline && !ui.skillPickIntro;
    if (newIntro) startSkillPickIntro();
    // 预览/按住查看期间状态广播不能把玩家强行拉回选择页
    else if (ui.peekTable || ui.skillPickIntro) renderTable(state, ui);
    else renderSkillPick(state, ui);
    scheduleSkillPickTimer();
    scheduleAI();
    maybeFinishSkillPick();
    return;
  }
  if ([PHASE.DEALING, PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE, PHASE.PLAY, PHASE.SETTLE].includes(state.phase)) {
    clearSkillPickTimer();
    if (!ui.groups) syncGroupsFromHand();
    renderTable(state, ui);
    syncArrangeButton();
    scheduleSkillPromptTimer();
    scheduleAI();
    scheduleTurnTimer();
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
  ui.arrangeMode = 'auto';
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
  const deadline = state.skills?.pickDeadline || (Date.now() + (PICK_SECONDS + PICK_PREVIEW_SECONDS) * 1000);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    ui.skillPickSecondsLeft = left;
    const el = $('#skill-pick-timer');
    if (el) el.textContent = String(left);
    if (left <= 0) {
      clearSkillPickTimer();
      if (mode === 'online') return; // server chooses once at the shared deadline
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
  skillPromptKey = null;
}

function scheduleSkillPromptTimer() {
  const prompt = state.skills?.prompt;
  if (!prompt || prompt.seat !== state.localSeat) {
    clearSkillPromptTimer();
    return;
  }
  const key = prompt.skillId + ':' + prompt.deadline;
  if (skillPromptTimerId && skillPromptKey === key) return;
  clearSkillPromptTimer();
  ui.skillDraft = {};
  skillPromptKey = key;
  const deadline = prompt.deadline || (Date.now() + PROMPT_SECONDS * 1000);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    ui.skillPromptSecondsLeft = left;
    const el = $('#skill-confirm-timer');
    if (el) el.textContent = String(left);
    if (left <= 0) {
      clearSkillPromptTimer();
      if (mode !== 'online') onSkillCancel(); // server handles online prompt expiry
    }
  };
  tick();
  skillPromptTimerId = setInterval(tick, 200);
}

function setState(next) {
  const previous = state;
  const positions = captureCardPositions();
  const freshEffects = cardEffects.ingest(previous, next, ui, positions);
  const newHand = previous.roomId !== next.roomId || previous.localSeat !== next.localSeat ||
    previous.skills?.pickDeadline !== next.skills?.pickDeadline;
  if (newHand) playFx.reset();
  state = next;
  if (syncHandView(previous, state, ui)) clearHintMemory();
  refresh();
  // Only a display overlay: the played cards themselves are never removed.
  playFx.ingest(freshEffects, state.bankLevel);
  void cardEffects.play(ui);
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

/** 每个回合都起同一个轻量计时器：四家 HUD 里当前回合那家实时显示剩余秒数。 */
function scheduleTurnTimer() {
  const playable = state.phase === PHASE.PLAY && !state.skills?.prompt;
  if (!playable || !state.turnDeadline) {
    clearTurnTimer();
    updateTimerDom(null);
    return;
  }
  const key = state.currentSeat + ':' + state.turnDeadline;
  if (turnSeatKey === key && turnTimerId) return;
  clearTurnTimer();
  turnSeatKey = key;
  turnEndsAt = state.turnDeadline;
  const tick = () => {
    const left = Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
    ui.turnSecondsLeft = left;
    updateTimerDom(left);
    if (left <= 0) {
      clearTurnTimer();
      // 本地模式只有自己的回合需要超时自动出牌；联机超时由服务端权威处理。
      if (mode !== 'online' && state.phase === PHASE.PLAY && state.currentSeat === state.localSeat) autoPlayOnTimeout();
    }
  };
  tick();
  if (turnSeatKey === key) turnTimerId = setInterval(tick, 200);
}

function updateTimerDom(seconds) {
  const wrap = $('#turn-timer');
  const num = $('#turn-timer-num');
  // 中央小鸡计时器只属于自己的回合；四家 HUD 倒计时按当前回合座位实时走。
  const isMine = state.phase === PHASE.PLAY && state.currentSeat === state.localSeat && !state.skills?.prompt;
  if (wrap && num) {
    if (seconds == null || !isMine) {
      wrap.classList.add('hidden');
      num.textContent = '';
    } else {
      wrap.classList.remove('hidden');
      num.textContent = String(seconds);
      wrap.classList.toggle('urgent', seconds <= 5);
    }
  }
  renderTurnTimers(state, seconds);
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
  if (state.phase !== PHASE.PLAY || state.currentSeat !== state.localSeat) return toast('未轮到你出牌');
  if (state.skills?.prompt) return toast('请先完成技能选牌');
  const seat = state.localSeat;
  const prev = state.lastCombo && state.lastComboSeat !== seat ? state.lastCombo : null;
  const choice = nextLegalHint(state.hands[seat], prev, state.bankLevel, {
    seat, lastComboSeat: state.lastComboSeat, turnKey: state.history.length,
  }, hintCycle);
  if (choice.action === 'pass') {
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    return toast(choice.label);
  }
  ui.selected = new Set(choice.cards.map(c => c.id));
  hintSelectionKey = selectionKey(ui.selected);
  afterArrangeRender();
  const reason = choice.onlyBombs ? '仅炸弹可压：' : '提示：';
  const warning = choice.teammateWinning ? ' · 当前队友领先，可自行选择不出' : '';
  toast(reason + choice.label + '（' + choice.index + '/' + choice.total + '）' +
    (choice.total > 1 ? ' · 再次点击切换' : '') + warning);
}

function scheduleAI() {
  clearTimeout(aiTimer);
  if (mode === 'online') return;
  const delay = aiWaitForState(state, localAIClock);
  if (delay == null) return;
  aiTimer = setTimeout(() => {
    if ([PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE].includes(state.phase)) {
      setState(runAITribute(state));
    } else {
      ui.skillDraft = {};
      setState(runAITurn(state));
      maybeFinishSkillPick();
    }
  }, delay);
}

/* ---------- Lobby actions ---------- */

function createLocalRoom() {
  const id = String(Math.floor(100000 + Math.random() * 900000));
  syncPlayerName();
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
  ui.arrangeMode = 'auto';
  setState(s);
  toast(`房间 ${id} 已创建`);
}

function joinLocalByCode(code) {
  toast('单机模式：请创建房间并加人机。联机请启动 server。');
  if (!net.connected) return;
  net.joinRoom(code);
}

/* ---------- Dissolve room (host-only, usable during a game) ---------- */

let dissolveArmed = null;

function resetDissolveArm() {
  if (!dissolveArmed) return;
  clearTimeout(dissolveArmed.timer);
  const btn = dissolveArmed.btn;
  btn.setAttribute('aria-label', dissolveArmed.label || '解散房间');
  btn.title = '解散房间';
  btn.classList.remove('armed');
  dissolveArmed = null;
}

/** Two taps instead of a blocking dialog, so a stray tap never kicks the room. */
function requestDissolve(btn) {
  if (!btn) return;
  if (dissolveArmed?.btn === btn) {
    resetDissolveArm();
    dissolveRoom();
    return;
  }
  resetDissolveArm();
  // The dissolve control is now an icon hotspot (no text label): keep the
  // two-tap confirmation on aria-label/title instead of clobbering textContent.
  const label = btn.getAttribute('aria-label');
  btn.setAttribute('aria-label', '再点一次确认');
  btn.title = '再点一次确认';
  btn.classList.add('armed');
  toast('再点一次确认：所有玩家会被退回大厅');
  dissolveArmed = { btn, label, timer: setTimeout(resetDissolveArm, 4000) };
}

function dissolveRoom() {
  const online = mode === 'online';
  if (online) net.dissolve();
  clearTurnTimer();
  setState(dissolveToLobby(state));
  mode = 'local';
  refreshLobby();
  toast(online ? '已请求解散房间' : '房间已解散');
}

/* ---------- Buttons ---------- */

function wire() {
  // 按住查看牌局（pointer 事件同时覆盖鼠标与触屏；在牌桌上松开也能回到选择技能页）
  const hold = $('#btn-hold-table');
  if (hold) {
    hold.addEventListener('pointerdown', (e) => { e.preventDefault(); setPeekTable(true); });
    hold.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointerup', () => setPeekTable(false));
    window.addEventListener('pointercancel', () => setPeekTable(false));
    window.addEventListener('blur', () => setPeekTable(false));
    hold.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setPeekTable(true); }
    });
    hold.addEventListener('keyup', () => setPeekTable(false));
  }

  $('#btn-create').onclick = () => {
    syncPlayerName();
    if (net.connected) net.createRoom('A');
    else createLocalRoom();
  };

  $('#btn-join').onclick = () => {
    const code = $('#join-code').value.trim();
    if (!code) return toast('请输入房间号');
    syncPlayerName();
    if (net.connected) net.joinRoom(code);
    else joinLocalByCode(code);
  };

  $('#btn-random-join').onclick = () => {
    if (net.connected && rooms.length) {
      syncPlayerName();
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
    // UI 已置灰，这里再挡一道：联机时非房主不能靠脚本/消息触发开局。
    if (!state.seats[state.localSeat]?.isHost) return;
    if (mode === 'online') {
      net.startGame();
      return;
    }
    let s = fillAI(state);
    s = startMatch(s);
    ui.selected = new Set();
    ui.arrangeMode = 'auto';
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

  $('#btn-view-skills')?.addEventListener('click', () => showAllSkillGroups(state));

  // Skill icons: opponent/teammate always inspect; only an eligible self skill activates.
  document.addEventListener('click', (e) => {
    const icon = e.target.closest('.skill-icon');
    if (!icon) return;
    const seat = Number(icon.dataset.seat);
    const skillId = icon.dataset.skillId;
    if (Number.isNaN(seat) || !skillId) return;

    const inst = state.skills?.instances?.[seat];
    const sk = inst?.skills?.find((x) => x.id === skillId);
    if (!sk) return;
    if (seat !== state.localSeat || icon.dataset.inspectOnly === '1') {
      showSkillDesc(state, seat, skillId);
      return;
    }

    // Self active + eligible → start activation; else show description
    if (seat === state.localSeat && sk.type === 'active' && !(sk.usesLeft != null && sk.usesLeft <= 0)) {
      if (!skillEligible(state, seat, skillId).ok) {
        showSkillDesc(state, seat, skillId);
        return;
      }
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

  /**
   * 一键理 / 自主理 / 恢复, as specified by the reference game:
   *  - 一键理 groups only cards that were NOT grouped by 自主理;
   *  - clicking 一键理 on an already 一键理'd hand restores all cards to singles;
   *  - 自主理 needs >=2 selected cards, invalid combos get a toast, valid ones
   *    become one labeled group marked source:'manual';
   *  - 恢复 with a selection ungroups just that arranged group, with no
   *    selection it restores the whole hand to singles.
   */
  function oneClickArrange() {
    const hand = state.hands[state.localSeat] || [];
    ui.selected = new Set();
    clearHintMemory();
    if (ui.oneClickDone) {
      // Toggle: 一键理 → 再次点击 → 全部恢复成单牌.
      ui.groups = defaultArrange(hand, state.bankLevel);
      ui.arrangeMode = 'none';
      ui.oneClickDone = false;
      afterArrangeRender();
      toast('已恢复全部单牌');
      return;
    }
    ui.groups = autoArrangeKeepingManual(ui.groups, hand, state.bankLevel);
    ui.arrangeMode = 'auto';
    ui.oneClickDone = true;
    afterArrangeRender();
    toast('一键理牌完成');
  }

  function manualArrange() {
    const selected = getSelectedCards(state, ui);
    if (selected.length < 2) return toast('请先选择两张以上的牌');
    const result = arrangeSelectedCards(currentGroups(), selected, state.bankLevel);
    if (result.error) return toast(result.error);
    const selectedIds = new Set(selected.map((c) => c.id));
    const label = result.groups.find((g) => g.cards.some((c) => selectedIds.has(c.id)) && g.label)?.label;
    ui.arrangeMode = 'manual';
    ui.oneClickDone = false;
    ui.groups = result.groups;
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast(label ? `已理成${label}` : '自主理牌完成');
  }

  function restoreArrange() {
    const hand = state.hands[state.localSeat] || [];
    if (!ui.selected.size) {
      ui.groups = defaultArrange(hand, state.bankLevel);
      ui.arrangeMode = 'none';
      ui.oneClickDone = false;
      ui.selected = new Set();
      clearHintMemory();
      afterArrangeRender();
      toast('已恢复全部单牌');
      return;
    }
    const result = restoreSelectedGroups(currentGroups(), ui.selected, state.bankLevel);
    if (result.error) return toast(result.error);
    ui.groups = result.groups;
    ui.arrangeMode = result.groups.some(isArrangedGroup) ? 'manual' : 'none';
    ui.oneClickDone = false;
    ui.selected = new Set();
    clearHintMemory();
    afterArrangeRender();
    toast('已恢复选中牌组');
  }

  $('#btn-arrange').onclick = oneClickArrange;
  $('#btn-manual-arrange').onclick = manualArrange;
  $('#btn-reset-sel').onclick = restoreArrange;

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

  $('#btn-dissolve').onclick = () => requestDissolve($('#btn-dissolve'));
  $('#btn-dissolve-room').onclick = () => requestDissolve($('#btn-dissolve-room'));

  // Topbar clock: real Beijing time (Asia/Shanghai), HH:MM, never the baked 16:30.
  const clockEl = $('#tb-time');
  if (clockEl) {
    const tick = () => {
      const parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date());
      clockEl.textContent = parts.replace(/\s/g, '').slice(-5);
    };
    tick();
    setInterval(tick, 15000);
  }

  bindHandSelection(ui, () => {
    // selection changed via click/drag — keep timer visible and swap the 理牌 button
    updateTimerDom(ui.turnSecondsLeft);
    syncArrangeButton();
  });
  syncArrangeButton();

  const nameInput = $('#player-name');
  if (nameInput) {
    if (!nameInput.value) nameInput.value = net.playerName;
    // A reconnect sends `hello` with net.playerName, so persist edits as they happen.
    nameInput.addEventListener('change', syncPlayerName);
    nameInput.addEventListener('blur', syncPlayerName);
  }
}

function onPlay() {
  if ((state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) && !isMyTributeStep(state)) {
    return toast('等待其他玩家进还贡');
  }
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
  if (r.error) return toast(r.error);
  setState(r.state);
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
  setState(r.state);
}

/* ---------- Online handlers ---------- */

function setNetStatus(connected) {
  const dot = $('#net-status');
  if (!dot) return;
  dot.classList.toggle('off', !connected);
  dot.title = connected ? '已连接服务器' : '重新连接中 / 未连接';
}

function showReconnect(text) {
  const el = $('#reconnect-banner');
  if (!el) return;
  const label = $('#reconnect-text');
  if (label) label.textContent = text;
  el.classList.remove('hidden');
}

function hideReconnect() {
  $('#reconnect-banner')?.classList.add('hidden');
}

/** A resumed snapshot is authoritative; drop stale local selections/animations. */
function resetOnlineView() {
  cardEffects.reset(ui);
  ui.selected = new Set();
  ui.groups = null;
  ui.arrangeMode = 'auto';
  ui.skillDraft = {};
  clearHintMemory();
}

function wireNet() {
  net.on('room_list', (msg) => {
    rooms = msg.rooms || [];
    if (!state.roomId) refreshLobby();
  });

  net.on('room_update', (msg) => {
    mode = 'online';
    if (msg.resumed) resetOnlineView();
    cardEffects.reset(ui);
    state = msg.state;
    state.localSeat = msg.localSeat ?? state.localSeat;
    ui.arrangeMode = 'auto';
    syncGroupsFromHand();
    ui.selected = new Set();
    refresh();
  });

  net.on('game_state', (msg) => {
    mode = 'online';
    const next = msg.state;
    next.localSeat = msg.localSeat ?? state.localSeat;
    if (msg.resumed) resetOnlineView();
    setState(next);
  });

  net.on('error', (msg) => toast(msg.message || '错误'));

  net.on('left', (msg) => {
    clearTurnTimer();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
    net.listRooms();
    if (msg?.reason === 'dissolved') toast('房主已解散房间，可以重新建房');
  });

  // A dropped socket must NOT throw the player back to the lobby: the server
  // keeps the seat during the grace window while the phone reconnects.
  net.on('disconnect', () => {
    setNetStatus(false);
    if (net.everConnected) showReconnect('网络断开，正在重连…');
    else refreshLobby();
  });

  net.on('reconnecting', ({attempt}) => {
    setNetStatus(false);
    showReconnect(`正在重连（第 ${attempt} 次）…`);
  });

  net.on('reconnected', () => {
    setNetStatus(true);
    hideReconnect();
    toast('已恢复联机');
    net.listRooms();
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
  setNetStatus(ok);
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
    ui.oneClickDone = true;
    ui.groups = autoArrangeKeepingManual(ui.groups, state.hands[state.localSeat], state.bankLevel);
    renderTable(state, ui);
    syncArrangeButton();
  },
  arrangeSelected(cardIds) {
    const hand = state.hands[state.localSeat] || [];
    const selected = hand.filter((c) => cardIds.includes(c.id));
    const base = ui.groups || defaultArrange(hand, state.bankLevel);
    const result = arrangeSelectedCards(base, selected, state.bankLevel);
    if (result.error) return result;
    ui.arrangeMode = 'manual';
    ui.oneClickDone = false;
    ui.groups = result.groups;
    ui.selected = new Set();
    renderTable(state, ui);
    syncArrangeButton();
    return result;
  },
  resetArrange() {
    ui.arrangeMode = 'none';
    ui.oneClickDone = false;
    ui.groups = defaultArrange(state.hands[state.localSeat], state.bankLevel);
    renderTable(state, ui);
    syncArrangeButton();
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
