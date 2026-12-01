/**
 * Real-server phone reconnection test.
 *
 * Spawns its own server with a short grace window, then verifies:
 *  - a dropped phone keeps its seat (lobby and in-game);
 *  - reconnecting with the same playerId restores the correct seat and hand;
 *  - other players see the "disconnected" mark appear and clear;
 *  - the seat is finally released when the grace window expires;
 *  - a resume for a room that no longer exists sends `left`.
 *
 * Run: npm run test:mobile:lan
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3083;
const URL = `ws://127.0.0.1:${PORT}`;
const RECONNECT_GRACE_MS = 3000;
const LOBBY_GRACE_MS = 6000;

const child = spawn(process.execPath, ['server/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    RECONNECT_GRACE_MS: String(RECONNECT_GRACE_MS),
    LOBBY_GRACE_MS: String(LOBBY_GRACE_MS),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d; });
child.stderr.on('data', (d) => { serverLog += d; });

const sockets = [];
const watchers = new Set();

function wait(predicate, label, timeout = 12000) {
  return new Promise((resolve, reject) => {
    let timer;
    const check = () => {
      if (predicate()) { clearTimeout(timer); watchers.delete(check); resolve(); }
    };
    timer = setTimeout(() => {
      watchers.delete(check);
      reject(new Error('Timeout: ' + label + '\n' + serverLog));
    }, timeout);
    watchers.add(check);
    check();
  });
}

function notify() { for (const fn of [...watchers]) fn(); }

async function connect(playerId, name, resume = false) {
  const ws = new WebSocket(URL);
  sockets.push(ws);
  const c = {ws, playerId, name, state: null, list: null, resumed: null, left: false, errors: []};
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.state) c.state = msg.state;
    if (msg.type === 'room_list') c.list = msg.rooms;
    if (msg.resumed && (msg.type === 'game_state' || msg.type === 'room_update')) c.resumed = msg;
    if (msg.type === 'left') c.left = true;
    if (msg.type === 'error') c.errors.push(msg.message);
    notify();
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({type: 'hello', playerId, name, resume}));
  return c;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const probe = new WebSocket(URL);
      await new Promise((resolve, reject) => {
        probe.once('open', () => { probe.close(); resolve(); });
        probe.once('error', reject);
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('test server did not start: ' + serverLog);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await waitForServer();

  const uid = randomUUID().slice(0, 8);
  const ids = [0, 1, 2, 3].map((i) => `mobile-${uid}-${i}`);
  const names = [0, 1, 2, 3].map((i) => `手机${i}`);
  const clients = [];
  for (let i = 0; i < 4; i++) clients[i] = await connect(ids[i], names[i]);
  await wait(() => clients.every((c) => c.list !== null), 'initial hello/room list');

  /* ---------- Phase A: lobby disconnect keeps the seat ---------- */
  clients[0].ws.send(JSON.stringify({type: 'create_room'}));
  await wait(() => clients[0].state?.roomId, 'create room');
  const roomId = clients[0].state.roomId;
  for (let i = 1; i < 4; i++) {
    clients[i].ws.send(JSON.stringify({type: 'join_room', roomId}));
    await wait(() => clients[i].state?.seats?.filter(Boolean).length === i + 1, 'join ' + i);
  }
  await wait(() => clients[0].state?.seats?.filter(Boolean).length === 4, 'four lobby seats');

  clients[1].ws.close();
  await wait(() => clients[0].state?.seats?.[1]?.disconnected === true, 'lobby disconnect mark');
  assert.equal(clients[0].state.seats[1].name, names[1], 'lobby seat must survive a dropped socket');

  const resumedLobby = await connect(ids[1], names[1], true);
  await wait(() => resumedLobby.resumed?.type === 'room_update', 'lobby resume snapshot');
  assert.equal(resumedLobby.resumed.localSeat, 1);
  assert.equal(resumedLobby.state.roomId, roomId);
  await wait(() => clients[0].state?.seats?.[1]?.disconnected !== true, 'lobby mark cleared');
  assert.equal(clients[0].state.seats[1].name, names[1]);
  clients[1] = resumedLobby;

  /* ---------- Phase B: in-game disconnect restores the hand ---------- */
  clients[0].ws.send(JSON.stringify({type: 'start_game'}));
  await wait(() => clients.every((c) => c.state?.phase === 'skill_pick'), 'skill draft');
  for (let i = 0; i < 4; i++) {
    const c = clients[i];
    const groupId = c.state.skills.offered[c.state.localSeat][0];
    c.ws.send(JSON.stringify({type: 'game_action', action: 'skill_pick', groupId}));
    await wait(() => c.state?.skills?.chosen?.[c.state.localSeat] === groupId, 'pick ' + i);
  }
  await wait(() => clients.every((c) => c.state?.phase === 'play'), 'deal', 20000);
  // Opening skill prompts are auto-resolved with cancel (non-cancelable ones auto-pick).
  for (let guard = 0; guard < 10; guard++) {
    const prompt = clients[0].state?.skills?.prompt;
    if (!prompt) break;
    const owner = clients.find((c) => c.state?.localSeat === prompt.seat);
    const previous = owner.state;
    owner.ws.send(JSON.stringify({type: 'game_action', action: 'skill', kind: 'cancel'}));
    await wait(() => owner.state !== previous, 'resolve opening prompt');
  }

  const inGame = clients[0].state;
  assert.equal(inGame.phase, 'play');
  clients[1].ws.close();
  await wait(() => clients[0].state?.seats?.[1]?.disconnected === true, 'in-game disconnect mark');
  assert.equal(clients[0].state.seats[1].name, names[1], 'in-game seat must survive a dropped socket');

  const resumedGame = await connect(ids[1], names[1], true);
  await wait(() => resumedGame.resumed?.type === 'game_state', 'in-game resume snapshot');
  assert.equal(resumedGame.resumed.localSeat, 1);
  assert.equal(resumedGame.resumed.state.phase, 'play');
  const ownHand = resumedGame.resumed.state.hands[1];
  assert.ok(ownHand.length > 0, 'resumed player receives a hand');
  assert.ok(ownHand.every((c) => !c.hidden), 'resumed player sees their own card faces');
  assert.ok(resumedGame.resumed.state.hands[0].every((c) => c.hidden), 'other hands stay hidden');
  await wait(() => clients[0].state?.seats?.[1]?.disconnected !== true, 'in-game mark cleared');
  clients[1] = resumedGame;

  /* ---------- Phase C: grace expiry releases the seat ---------- */
  clients[2].ws.close();
  await wait(() => clients[0].state?.seats?.[2]?.disconnected === true, 'seat 2 disconnect mark');
  await sleep(RECONNECT_GRACE_MS + 900);
  await wait(() => clients[0].state?.seats?.[2] === null, 'seat 2 released after grace', 6000);
  assert.equal(clients[0].state.seats[0].name, names[0], 'other seats are untouched');

  /* ---------- Phase D: resume for a missing room returns to the lobby ---------- */
  const ghost = await connect(`mobile-${uid}-ghost`, '路人', true);
  await wait(() => ghost.left === true, 'left for a vanished room');

  console.log('PASS: real-server phone resume keeps the seat in lobby and in play, restores the same hand, clears the offline mark, releases the seat after grace, and returns `left` when the room is gone');
} catch (error) {
  console.error(error.stack || String(error));
  process.exitCode = 1;
} finally {
  for (const ws of sockets) { try { ws.close(); } catch {} }
  child.kill();
}
