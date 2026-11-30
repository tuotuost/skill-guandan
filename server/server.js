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
  resumeAfterSkillPrompt, allSkillsPicked,
} from '../js/game.js';
import { pickSkillGroup, resolveSkillAction } from '../js/skills/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.join(__dirname, '..'));
const PORT = Number(process.env.PORT || 3080);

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

function createRoomId() {
  let id;
  do { id = String(Math.floor(100000 + Math.random() * 900000)); }
  while (rooms.has(id));
  return id;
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

function pumpAI(room) {
  clearTimeout(room.aiTimer);
  const tick = () => {
    let s = room.state;
    if (s.phase === PHASE.SETTLE || s.phase === PHASE.LOBBY) return;

    if (s.phase === PHASE.SKILL_PICK) {
      const before = JSON.stringify(s.skills?.chosen);
      s = runAITurn(s);
      if (JSON.stringify(s.skills?.chosen) !== before) {
        room.state = s;
        sendState(room);
      }
      if (allSkillsPicked(s)) {
        room.state = finishSkillPickAndDeal(s);
        sendState(room);
        room.aiTimer = setTimeout(tick, 400);
        return;
      }
      // Timeout auto-pick for humans who stalled
      if (s.skills?.pickDeadline && Date.now() > s.skills.pickDeadline) {
        room.state = finishSkillPickAndDeal(s);
        sendState(room);
        room.aiTimer = setTimeout(tick, 400);
        return;
      }
      room.aiTimer = setTimeout(tick, 400);
      return;
    }

    if (s.skills?.prompt && s.seats[s.skills.prompt.seat]?.isAI) {
      s = runAITurn(s);
      if (s._skillForcePassSeat != null) {
        const ps = s._skillForcePassSeat;
        delete s._skillForcePassSeat;
        s = pass(s, ps).state;
      } else if (!s.skills?.prompt) {
        s = resumeAfterSkillPrompt(s);
      }
      room.state = s;
      sendState(room);
      room.aiTimer = setTimeout(tick, 400);
      return;
    }

    // Prompt timeout for humans
    if (s.skills?.prompt?.deadline && Date.now() > s.skills.prompt.deadline) {
      const seat = s.skills.prompt.seat;
      const r = resolveSkillAction(s, seat, { kind: 'cancel' });
      s = resumeAfterSkillPrompt(r.state);
      room.state = s;
      sendState(room);
      room.aiTimer = setTimeout(tick, 300);
      return;
    }

    if (s.skills?.prompt) {
      room.aiTimer = setTimeout(tick, 400);
      return;
    }

    if (s.phase === PHASE.TRIBUTE || s.phase === PHASE.RETURN_TRIBUTE) {
      const before = JSON.stringify(s);
      s = runAITribute(s);
      if (JSON.stringify(s) !== before) {
        room.state = s;
        sendState(room);
      }
      // continue if still tribute and AI left
      room.aiTimer = setTimeout(tick, 400);
      return;
    }

    if (s.phase === PHASE.PLAY) {
      const p = s.seats[s.currentSeat];
      if (p?.isAI) {
        room.state = runAITurn(s);
        sendState(room);
        room.aiTimer = setTimeout(tick, 500);
      }
    }
  };
  room.aiTimer = setTimeout(tick, 500);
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
      playerName = msg.name || playerName;
      sockets.set(playerId, ws);
      broadcastLobby();
      return;
    }
    if (!playerId) return;

    if (msg.type === 'list_rooms') {
      broadcastLobby();
      return;
    }

    if (msg.type === 'create_room') {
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
      if (seat !== 0) return send(ws, { type: 'error', message: '仅房主可开始' });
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
        let s = result.state;
        if (result.forcePass) {
          const pr = pass(s, seat);
          if (!pr.error) s = pr.state;
        } else if (!s.skills?.prompt) {
          s = resumeAfterSkillPrompt(s);
        }
        room.state = s;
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

    if (msg.type === 'rematch') {
      const room = roomOf(playerId);
      if (!room) return;
      room.state = rematchSameRoom(room.state);
      sendState(room);
      pumpAI(room);
      return;
    }

    if (msg.type === 'dissolve' || msg.type === 'leave_room') {
      leaveCurrent(playerId);
      send(ws, { type: 'left' });
      broadcastLobby();
      return;
    }
  });

  ws.on('close', () => {
    if (playerId) {
      leaveCurrent(playerId);
      sockets.delete(playerId);
      broadcastLobby();
    }
  });
});

function roomOf(playerId) {
  for (const room of rooms.values()) {
    if ([...room.seatPlayers.values()].includes(playerId)) return room;
  }
  return null;
}

function leaveCurrent(playerId) {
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
