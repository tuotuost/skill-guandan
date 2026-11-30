/**
 * App entry: lobby → room → play → settle (local AI + optional multiplayer).
 */

import {
  createInitialState, addPlayer, addAI, fillAI, startHand, playCards, pass,
  submitTribute, submitReturnTribute, runAITurn, runAITribute, rematchSameRoom,
  dissolveToLobby, PHASE, teamOf, cloneState,
} from './game.js';
import { analyzeCombo, canBeat } from './rules.js';
import { autoArrange } from './arrange.js';
import {
  showScreen, renderLobby, renderRoomWait, renderTable, toast, bindHandSelection,
  getSelectedCards, $,
} from './ui.js';
import { NetClient, defaultWsUrl } from './network.js';

const net = new NetClient();
let state = createInitialState();
let mode = 'local'; // 'local' | 'online'
let rooms = [];
let aiTimer = null;

const ui = {
  selected: new Set(),
  groups: null,
  arrangeMode: 'auto', // auto | manual
  manualSpecs: [],
};

function playerName() {
  return $('#player-name')?.value?.trim() || net.playerName;
}

function refreshLobby() {
  showScreen('lobby');
  renderLobby(rooms, { connected: net.connected });
}

function refresh() {
  if (state.phase === PHASE.LOBBY && !state.roomId) {
    refreshLobby();
    return;
  }
  if (state.phase === PHASE.LOBBY || (state.roomId && state.phase === PHASE.LOBBY)) {
    // waiting in room — we use a pseudo phase: seats filled but not started
  }
  if (state.roomId && state.phase === PHASE.LOBBY) {
    renderRoomWait(state);
    return;
  }
  if ([PHASE.DEALING, PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE, PHASE.PLAY, PHASE.SETTLE].includes(state.phase)) {
    if (!ui.groups) ui.groups = state.arranged[state.localSeat];
    renderTable(state, ui);
    scheduleAI();
    return;
  }
  if (state.roomId) {
    renderRoomWait(state);
  }
}

function setState(next) {
  state = next;
  if (state.phase === PHASE.PLAY || state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    ui.groups = state.arranged[state.localSeat];
  }
  refresh();
}

function scheduleAI() {
  clearTimeout(aiTimer);
  if (mode === 'online') return; // server drives AI
  if (state.phase === PHASE.SETTLE || state.phase === PHASE.LOBBY) return;

  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    aiTimer = setTimeout(() => {
      setState(runAITribute(state));
    }, 600);
    return;
  }

  if (state.phase === PHASE.PLAY) {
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
  setState(s);
  toast(`房间 ${id} 已创建`);
}

function joinLocalByCode(code) {
  // Solo: joining means create that room id if we're only local demo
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
    s = startHand(s);
    ui.selected = new Set();
    ui.groups = null;
    setState(s);
  };

  $('#btn-leave-room').onclick = () => {
    if (mode === 'online') net.leaveRoom();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
  };

  $('#btn-play').onclick = () => onPlay();
  $('#btn-pass').onclick = () => onPass();
  $('#btn-arrange').onclick = () => {
    ui.arrangeMode = 'auto';
    ui.groups = autoArrange(state.hands[state.localSeat], state.bankLevel);
    ui.selected = new Set();
    renderTable(state, ui);
    toast('一键理牌完成');
  };
  $('#btn-manual-arrange').onclick = () => {
    // Group current selection into a manual bucket
    const cards = getSelectedCards(state, ui);
    if (cards.length < 1) {
      toast('先选中要归组的牌');
      return;
    }
    const restIds = new Set(cards.map((c) => c.id));
    // Rebuild groups: selected as one group, others stay
    const flat = state.hands[state.localSeat];
    const selectedGroup = { id: `g-${Date.now()}`, label: '自选', cardIds: cards.map((c) => c.id) };
    const otherIds = flat.filter((c) => !restIds.has(c.id)).map((c) => c.id);
    // Keep existing manual groups minus selected
    ui.manualSpecs = (ui.manualSpecs || [])
      .map((g) => ({ ...g, cardIds: g.cardIds.filter((id) => !restIds.has(id)) }))
      .filter((g) => g.cardIds.length);
    ui.manualSpecs.push(selectedGroup);
    if (otherIds.length) {
      // leftover as free
    }
    ui.groups = (() => {
      const specs = [...ui.manualSpecs];
      const used = new Set(specs.flatMap((g) => g.cardIds));
      const leftover = flat.filter((c) => !used.has(c.id)).map((c) => c.id);
      if (leftover.length) specs.push({ id: 'rest', label: '', cardIds: leftover });
      return regroupFromSpecs(flat, specs, state.bankLevel);
    })();
    ui.selected = new Set();
    ui.arrangeMode = 'manual';
    renderTable(state, ui);
    toast('已归入自选分组');
  };
  $('#btn-reset-sel').onclick = () => {
    ui.selected = new Set();
    renderTable(state, ui);
  };

  $('#btn-rematch').onclick = () => {
    if (mode === 'online') {
      net.rematch();
      return;
    }
    ui.selected = new Set();
    ui.groups = null;
    setState(rematchSameRoom(state));
  };

  $('#btn-dissolve').onclick = () => {
    if (mode === 'online') net.dissolve();
    setState(dissolveToLobby(state));
    mode = 'local';
    refreshLobby();
    toast('房间已解散');
  };

  bindHandSelection(ui, () => {});

  const nameInput = $('#player-name');
  if (nameInput && !nameInput.value) nameInput.value = net.playerName;
}

function regroupFromSpecs(hand, specs, levelRank) {
  const byId = Object.fromEntries(hand.map((c) => [c.id, c]));
  return specs.map((sp) => ({
    label: sp.label,
    kind: 'manual',
    cards: sp.cardIds.map((id) => byId[id]).filter(Boolean),
  })).filter((g) => g.cards.length);
}

function onPlay() {
  const cards = getSelectedCards(state, ui);
  if (!cards.length) return toast('请选择牌');

  if (state.phase === PHASE.TRIBUTE) {
    if (cards.length !== 1) return toast('进贡请选一张');
    if (mode === 'online') {
      net.gameAction('tribute', { cardId: cards[0].id });
      return;
    }
    const r = submitTribute(state, state.localSeat, cards[0].id);
    if (r.error) return toast(r.error);
    ui.selected = new Set();
    setState(r.state);
    return;
  }
  if (state.phase === PHASE.RETURN_TRIBUTE) {
    if (cards.length !== 1) return toast('还贡请选一张');
    if (mode === 'online') {
      net.gameAction('return_tribute', { cardId: cards[0].id });
      return;
    }
    const r = submitReturnTribute(state, state.localSeat, cards[0].id);
    if (r.error) return toast(r.error);
    ui.selected = new Set();
    setState(r.state);
    return;
  }

  if (mode === 'online') {
    net.gameAction('play', { cardIds: cards.map((c) => c.id) });
    return;
  }

  const r = playCards(state, state.localSeat, cards);
  if (r.error) return toast(r.error);
  ui.selected = new Set();
  setState(r.state);
}

function onPass() {
  if (mode === 'online') {
    net.gameAction('pass', {});
    return;
  }
  const r = pass(state, state.localSeat);
  if (r.error) return toast(r.error);
  ui.selected = new Set();
  setState(r.state);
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
    ui.groups = state.arranged?.[state.localSeat] || null;
    ui.selected = new Set();
    refresh();
  });

  net.on('game_state', (msg) => {
    mode = 'online';
    state = msg.state;
    state.localSeat = msg.localSeat ?? state.localSeat;
    ui.groups = state.arranged?.[state.localSeat] || ui.groups;
    refresh();
  });

  net.on('error', (msg) => toast(msg.message || '错误'));

  net.on('left', () => {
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

// Test / screenshot hook — drive local AI+human loop to settlement
window.__GUANDAN__ = {
  getState: () => state,
  getMode: () => mode,
  arrange() {
    ui.groups = autoArrange(state.hands[state.localSeat], state.bankLevel);
    renderTable(state, ui);
  },
  /** Run until settlement (local mode). Human seat auto-plays via AI helper. */
  async playToSettle(maxSteps = 400) {
    const { aiChoosePlay } = await import('./ai.js');
    clearTimeout(aiTimer);
    let steps = 0;
    while (steps++ < maxSteps && state.phase !== PHASE.SETTLE) {
      if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
        setState(runAITribute(state));
        // human tribute if still needed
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
        const choice = aiChoosePlay(state.hands[seat], prev, state.bankLevel);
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
