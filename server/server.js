/**
 * Minimal Guandan WebSocket + static file server.
 * Run: node server/server.js
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';

import {
  createInitialState, addPlayer, addAI, fillAI, startHand, playCards, pass,
  submitTribute, submitReturnTribute, runAITurn, runAITribute, rematchSameRoom,
  publicState, PHASE, cloneState, startMatch, finishSkillPickAndDeal,
  allSkillsPicked, applySkillAction as resolveSkillAction,
  markRematchReady, allRematchReady,
} from '../js/game.js';
import { pickSkillGroup } from '../js/skills/engine.js';
import {aiChoosePlay} from '../js/ai.js';
import {createTurnClock, syncTurnClock, createAIClock, aiWaitForState} from '../js/timing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.join(__dirname, '..'));
const PORT = Number(process.env.PORT || 3080);
/**
 * A phone may lose its socket while the screen is locked or Wi-Fi is switching.
 * Keep the seat for this long before releasing it. Overridable for tests.
 */
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS || 90000);
const LOBBY_GRACE_MS = Number(process.env.LOBBY_GRACE_MS || 15000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

/** @type {Map<string, Room>} */
const rooms = new Map();
/** playerId -> ws */
const sockets = new Map();
/** playerId -> grace timer, while a disconnected phone may still reclaim its seat */
const leaveTimers = new Map();

function createRoomId() {
  let id;
  do { id = String(Math.floor(100000 + Math.random() * 900000)); }
  while (rooms.has(id));
  return id;
}

/** Nickname supplied with create/join wins over the one registered at socket open. */
function seatName(raw, fallback) {
  const name = typeof raw === 'string' ? raw.trim().slice(0, 12) : '';
  return name || fallback;
}

function roomPublic(room) {
  return {
    id: room.id,
    hostName: room.state.seats.find((s) => s?.isHost)?.name || '房主',
    count: room.state.seats.filter(Boolean).length,
    goal: room.state.goal,
    playing: room.state.phase !== PHASE.LOBBY,
  };
}

function broadcastLobby() {
  const list = [...rooms.values()]
    .filter((r) => r.state.phase === PHASE.LOBBY)
    .map(roomPublic);
  for (const [, ws] of sockets) {
    send(ws, { type: 'room_list', rooms: list });
  }
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function sendState(room) {
  room.turnClock ||= createTurnClock();
  syncTurnClock(room.state, room.turnClock);
  for (const [seat, pid] of room.seatPlayers.entries()) {
    const ws = sockets.get(pid);
    if (!ws) continue;
    const view = publicState(room.state, seat);
    send(ws, { type: 'game_state', state: view, localSeat: seat });
  }
  // Also send room_update style while lobby
  if (room.state.phase === PHASE.LOBBY) {
    for (const [seat, pid] of room.seatPlayers.entries()) {
      const ws = sockets.get(pid);
      if (!ws) continue;
      send(ws, { type: 'room_update', state: room.state, localSeat: seat });
    }
  }
}

function findSeat(room, playerId) {
  for (const [seat, pid] of room.seatPlayers.entries()) {
    if (pid === playerId) return seat;
  }
  return -1;
}

/** One scheduler per room: AI delays plus server-authoritative human timeouts. */
function pumpAI(room) {
  clearTimeout(room.aiTimer);
  room.turnClock ||= createTurnClock();
  room.aiClock ||= createAIClock();
  const s = room.state;
  syncTurnClock(s, room.turnClock);
  if (s.phase === PHASE.SETTLE || s.phase === PHASE.LOBBY) {
    aiWaitForState(s, room.aiClock);
    return;
  }
  const aiDelay = aiWaitForState(s, room.aiClock);
  let delay = aiDelay;
  let action = aiDelay == null ? null : 'ai';
  const atDeadline = (deadline, kind) => {
    if (deadline == null) return;
    const remaining = Math.max(0, deadline - Date.now());
    if (delay == null || remaining < delay) {delay = remaining; action = kind;}
  };
  if (s.phase === PHASE.SKILL_PICK) atDeadline(s.skills.pickDeadline, 'pick-timeout');
  if (s.skills?.prompt) atDeadline(s.skills.prompt.deadline, 'prompt-timeout');
  else if (s.phase === PHASE.PLAY && !s.seats[s.currentSeat]?.isAI) atDeadline(s.turnDeadline, 'turn-timeout');
  if (delay == null) return;
  room.aiTimer = setTimeout(() => {
    if (!rooms.has(room.id)) return;
    let current = room.state;
    if (action === 'pick-timeout') {
      current = finishSkillPickAndDeal(current);
    } else if (action === 'prompt-timeout') {
      current = resolveSkillAction(current, current.skills.prompt.seat, {kind: 'cancel'}).state;
    } else if (action === 'turn-timeout') {
      const seat = current.currentSeat;
      const prev = current.lastComboSeat === seat ? null : current.lastCombo;
      const choice = aiChoosePlay(current.hands[seat], prev, current.bankLevel, {seat, lastComboSeat: current.lastComboSeat});
      const result = choice.action === 'pass' ? pass(current, seat) : playCards(current, seat, choice.cards);
      current = result.state;
    } else if ([PHASE.TRIBUTE, PHASE.RETURN_TRIBUTE].includes(current.phase)) {
      current = runAITribute(current);
    } else {
      current = runAITurn(current);
      if (current.phase === PHASE.SKILL_PICK && allSkillsPicked(current)) current = finishSkillPickAndDeal(current);
    }
    room.state = current;
    sendState(room);
    pumpAI(room);
  }, delay);
}

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400); res.end('Bad Request'); return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.resolve(ROOT, path.normalize(urlPath).replace(/^[/\\]+/, ''));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  let playerId = null;
  let playerName = '玩家';

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }

    if (msg.type === 'hello') {
      playerId = msg.playerId;
      playerName = seatName(msg.name, playerName);
      // Supersede an older live socket for this same playerId (duplicate tab).
      const previous = sockets.get(playerId);
      if (previous && previous !== ws && previous.readyState === 1) {
        try { previous.close(); } catch {}
      }
      sockets.set(playerId, ws);
      cancelLeave(playerId);
      restoreConnection(playerId);
      broadcastLobby();
      // A resumed phone whose room has already gone should return to the lobby.
      if (msg.resume) resumePlayer(playerId, ws);
      return;
    }
    if (!playerId) return;

    if (msg.type === 'list_rooms') {
      broadcastLobby();
      return;
    }

    if (msg.type === 'create_room') {
      playerName = seatName(msg.name, playerName);
      leaveCurrent(playerId);
      const id = createRoomId();
      const state = createInitialState({ roomId: id });
      state.phase = PHASE.LOBBY;
      const room = {
        id,
        state,
        seatPlayers: new Map(),
        aiTimer: null,
      };
      room.state = addPlayer(room.state, 0, {
        id: playerId, name: playerName, isAI: false, isHost: true,
      });
      room.seatPlayers.set(0, playerId);
      rooms.set(id, room);
      send(ws, { type: 'room_update', state: room.state, localSeat: 0 });
      broadcastLobby();
      return;
    }

    if (msg.type === 'join_room') {
      playerName = seatName(msg.name, playerName);
      const room = rooms.get(String(msg.roomId));
      if (!room) return send(ws, { type: 'error', message: '房间不存在' });
      if (room.state.phase !== PHASE.LOBBY) return send(ws, { type: 'error', message: '对局已开始' });
      leaveCurrent(playerId);
      const empty = room.state.seats.findIndex((s) => !s);
      if (empty < 0) return send(ws, { type: 'error', message: '房间已满' });
      room.state = addPlayer(room.state, empty, {
        id: playerId, name: playerName, isAI: false, isHost: false,
      });
      room.seatPlayers.set(empty, playerId);
      sendState(room);
      broadcastLobby();
      return;
    }

    if (msg.type === 'add_bot') {
      const room = roomOf(playerId);
      if (!room) return;
      const empty = room.state.seats.findIndex((s) => !s);
      if (empty < 0) return send(ws, { type: 'error', message: '座位已满' });
      room.state = addAI(room.state, empty);
      room.seatPlayers.set(empty, `bot-${empty}`);
      sendState(room);
      broadcastLobby();
      return;
    }

    if (msg.type === 'start_game') {
      const room = roomOf(playerId);
      if (!room) return;
      const seat = findSeat(room, playerId);
      // 房主可能已转移（原房主离房），按 isHost 判定而不是固定座位 0。
      if (!room.state.seats[seat]?.isHost) return send(ws, { type: 'error', message: '仅房主可开始' });
      room.state = fillAI(room.state);
      // map bot seats
      room.state.seats.forEach((p, i) => {
        if (p?.isAI) room.seatPlayers.set(i, p.id);
      });
      room.state = startMatch(room.state);
      sendState(room);
      broadcastLobby();
      pumpAI(room);
      return;
    }

    if (msg.type === 'game_action') {
      const room = roomOf(playerId);
      if (!room) return;
      const seat = findSeat(room, playerId);
      if (seat < 0) return;

      let result;
      if (msg.action === 'skill_pick') {
        result = pickSkillGroup(room.state, seat, msg.groupId);
        if (result.error) return send(ws, { type: 'error', message: result.error });
        room.state = result.state;
        if (allSkillsPicked(room.state)) {
          room.state = finishSkillPickAndDeal(room.state);
        }
        sendState(room);
        pumpAI(room);
        return;
      }
      if (msg.action === 'skill') {
        result = resolveSkillAction(room.state, seat, {
          kind: msg.kind || 'confirm',
          skillId: msg.skillId,
          option: msg.option,
          cardId: msg.cardId,
          cardIds: msg.cardIds,
          targetSeat: msg.targetSeat,
          cancel: msg.kind === 'cancel',
        });
        if (result.error) return send(ws, { type: 'error', message: result.error });
        room.state = result.state;
        sendState(room);
        pumpAI(room);
        return;
      }
      if (msg.action === 'play') {
        if (room.state.skills?.prompt) {
          return send(ws, { type: 'error', message: '请先处理技能' });
        }
        const hand = room.state.hands[seat];
        const cards = hand.filter((c) => (msg.cardIds || []).includes(c.id));
        result = playCards(room.state, seat, cards);
      } else if (msg.action === 'pass') {
        if (room.state.skills?.prompt) {
          return send(ws, { type: 'error', message: '请先处理技能' });
        }
        result = pass(room.state, seat);
      } else if (msg.action === 'tribute') {
        result = submitTribute(room.state, seat, msg.cardId);
      } else if (msg.action === 'return_tribute') {
        result = submitReturnTribute(room.state, seat, msg.cardId);
      }
      if (!result) return;
      if (result.error) return send(ws, { type: 'error', message: result.error });
      room.state = result.state;
      sendState(room);
      pumpAI(room);
      return;
    }

    // 过A总结算的「再来一局」：整局从头开始（级数/分数/统计清零），不需要四家准备。
    if (msg.type === 'new_match') {
      const room = roomOf(playerId);
      if (!room || room.state.phase !== PHASE.SETTLE || !room.state.settlement?.matchOver) return;
      room.state = rematchSameRoom(room.state);
      sendState(room);
      pumpAI(room);
      return;
    }
    // 「继续」= 这一家准备好，不是立刻开下一把；四家全部准备好才发牌。
    if (msg.type === 'rematch') {
      const room = roomOf(playerId);
      if (!room || room.state.phase !== PHASE.SETTLE) return;
      const seat = findSeat(room, playerId);
      if (seat < 0) return;
      room.state = markRematchReady(room.state, seat);
      // 房间里的 AI 座位无需点击，视为已准备。
      for (let i = 0; i < 4; i++) {
        if (room.state.seats[i]?.isAI) room.state.rematchReady[i] = true;
      }
      if (allRematchReady(room.state)) {
        room.state = rematchSameRoom(room.state);
        sendState(room);
        pumpAI(room);
      } else {
        sendState(room);
      }
      return;
    }

    if (msg.type === 'dissolve') {
      const room = roomOf(playerId);
      if (!room) {
        send(ws, { type: 'left' });
        broadcastLobby();
        return;
      }
      const seat = findSeat(room, playerId);
      if (seat < 0 || !room.state.seats[seat]?.isHost) {
        return send(ws, { type: 'error', message: '仅房主可解散房间' });
      }
      dissolveRoom(room);
      return;
    }

    if (msg.type === 'leave_room') {
      leaveCurrent(playerId);
      send(ws, { type: 'left' });
      broadcastLobby();
      return;
    }
  });

  ws.on('close', () => {
    if (!playerId) return;
    // A newer connection already owns this playerId; its seat must survive.
    if (sockets.get(playerId) !== ws) return;
    scheduleLeave(playerId);
    broadcastLobby();
  });
});

function roomOf(playerId) {
  for (const room of rooms.values()) {
    if ([...room.seatPlayers.values()].includes(playerId)) return room;
  }
  return null;
}

function cancelLeave(playerId) {
  const timer = leaveTimers.get(playerId);
  if (timer) {
    clearTimeout(timer);
    leaveTimers.delete(playerId);
  }
}

/** Clear the disconnect mark so every client sees that the seat is back. */
function restoreConnection(playerId) {
  const room = roomOf(playerId);
  if (!room) return;
  const seat = findSeat(room, playerId);
  if (seat < 0 || !room.state.seats[seat]?.disconnected) return;
  delete room.state.seats[seat].disconnected;
  sendState(room);
}

/** Re-send the authoritative view to a phone that just re-attached its playerId. */
function resumePlayer(playerId, ws) {
  const room = roomOf(playerId);
  if (!room) return send(ws, {type: 'left'});
  const seat = findSeat(room, playerId);
  if (seat < 0) return send(ws, {type: 'left'});
  if (room.state.phase === PHASE.LOBBY) {
    send(ws, {type: 'room_update', state: room.state, localSeat: seat, resumed: true});
  } else {
    room.turnClock ||= createTurnClock();
    syncTurnClock(room.state, room.turnClock);
    send(ws, {type: 'game_state', state: publicState(room.state, seat), localSeat: seat, resumed: true});
  }
}

/** Hold the seat during a short mobile disconnect instead of removing it. */
function scheduleLeave(playerId) {
  cancelLeave(playerId);
  const room = roomOf(playerId);
  if (!room) {
    sockets.delete(playerId);
    return;
  }
  const seat = findSeat(room, playerId);
  if (seat < 0 || !room.state.seats[seat]) {
    sockets.delete(playerId);
    return;
  }
  room.state.seats[seat].disconnected = true;
  sendState(room);
  const grace = room.state.phase === PHASE.LOBBY ? LOBBY_GRACE_MS : RECONNECT_GRACE_MS;
  const timer = setTimeout(() => {
    leaveTimers.delete(playerId);
    const current = sockets.get(playerId);
    if (current && current.readyState === 1) return; // it reconnected in time
    const stillRoom = roomOf(playerId);
    leaveCurrent(playerId);
    sockets.delete(playerId);
    broadcastLobby();
    if (stillRoom && rooms.has(stillRoom.id)) sendState(stillRoom);
  }, grace);
  leaveTimers.set(playerId, timer);
}

/** Host-only hard reset: every human goes back to the lobby so a stuck game can be restarted. */
function dissolveRoom(room) {
  clearTimeout(room.aiTimer);
  rooms.delete(room.id);
  for (const pid of room.seatPlayers.values()) {
    cancelLeave(pid);
    const ws = sockets.get(pid);
    if (ws && ws.readyState === 1) send(ws, { type: 'left', reason: 'dissolved' });
  }
  room.seatPlayers.clear();
  broadcastLobby();
}

function leaveCurrent(playerId) {
  cancelLeave(playerId);
  const room = roomOf(playerId);
  if (!room) return;
  const seat = findSeat(room, playerId);
  if (seat >= 0) {
    room.state.seats[seat] = null;
    room.seatPlayers.delete(seat);
  }
  const humans = room.state.seats.filter((s) => s && !s.isAI);
  if (!humans.length) {
    clearTimeout(room.aiTimer);
    rooms.delete(room.id);
  } else if (room.state.phase === PHASE.LOBBY) {
    // transfer host
    const hostSeat = room.state.seats.findIndex((s) => s && !s.isAI);
    if (hostSeat >= 0) room.state.seats[hostSeat].isHost = true;
    sendState(room);
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Guandan demo http://0.0.0.0:${PORT}`);
});