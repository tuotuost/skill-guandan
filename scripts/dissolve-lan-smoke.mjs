/** Host-only hard reset: kick everyone mid-game and allow an immediate restart. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3085;
const URL = `ws://127.0.0.1:${PORT}`;
const child = spawn(process.execPath, ['server/server.js'], {
  cwd: ROOT, env: {...process.env, PORT: String(PORT)}, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d; });
child.stderr.on('data', d => { serverLog += d; });

const sockets = [], watchers = new Set();
function notify() { for (const fn of [...watchers]) fn(); }
function wait(predicate, label, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) { clearTimeout(timer); watchers.delete(check); resolve(); }
    };
    const timer = setTimeout(() => {
      watchers.delete(check);
      reject(new Error('Timeout: ' + label + '\n' + serverLog));
    }, timeout);
    watchers.add(check); check();
  });
}
async function connect(playerId, name) {
  const ws = new WebSocket(URL); sockets.push(ws);
  const c = {ws, playerId, name, state: null, localSeat: null, list: null, left: null, errors: [], gameMessages: 0};
  ws.on('message', raw => {
    const msg = JSON.parse(String(raw));
    if (msg.state) c.state = msg.state;
    if (msg.type === 'game_state' || msg.type === 'room_update') c.gameMessages++;
    if (msg.localSeat != null) c.localSeat = msg.localSeat;
    if (msg.type === 'room_list') c.list = msg.rooms;
    if (msg.type === 'left') c.left = msg;
    if (msg.type === 'error') c.errors.push(msg.message);
    notify();
  });
  await new Promise((resolve, reject) => {ws.once('open', resolve); ws.once('error', reject);});
  ws.send(JSON.stringify({type: 'hello', playerId, name}));
  return c;
}
async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const probe = new WebSocket(URL);
      await new Promise((resolve, reject) => {probe.once('open', () => {probe.close(); resolve();}); probe.once('error', reject);});
      return;
    } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('test server did not start: ' + serverLog);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  await waitForServer();
  const uid = randomUUID().slice(0, 8);
  const clients = [];
  for (let i = 0; i < 4; i++) clients.push(await connect(`dissolve-${uid}-${i}`, '玩家' + i));
  await wait(() => clients.every(c => c.list !== null), 'all hellos');

  clients[0].ws.send(JSON.stringify({type: 'create_room', goal: 'A', name: '房主'}));
  await wait(() => clients[0].state?.roomId, 'create_room');
  const roomId = clients[0].state.roomId;
  for (let i = 1; i < 4; i++) clients[i].ws.send(JSON.stringify({type: 'join_room', roomId, name: '玩家' + i}));
  await wait(() => clients[3].state?.seats?.[3]?.name === '玩家3', 'four humans joined');

  // A non-host must not be able to kick everyone.
  clients[1].ws.send(JSON.stringify({type: 'dissolve'}));
  await wait(() => clients[1].errors.includes('仅房主可解散房间'), 'non-host dissolve rejected');
  assert.ok(clients[0].list.some(r => r.id === roomId), 'room survives a non-host dissolve');
  assert.ok(clients.every(c => !c.left), 'nobody is kicked by a non-host');

  // Start a real game and move into the play phase.
  clients[0].ws.send(JSON.stringify({type: 'start_game'}));
  await wait(() => clients.every(c => c.state?.phase === 'skill_pick' && c.state.skills.offered[c.localSeat]?.length === 3), 'start_game');
  for (const c of clients) {
    const group = c.state.skills.offered[c.localSeat][0];
    c.ws.send(JSON.stringify({type: 'game_action', action: 'skill_pick', groupId: group}));
    await wait(() => c.state?.skills?.chosen?.[c.localSeat], `skill pick ${c.localSeat}`);
  }
  await wait(() => clients.every(c => ['play', 'tribute', 'return_tribute'].includes(c.state?.phase)), 'play phase');

  // Host dissolves mid-game: all four humans are kicked, room disappears, AI stops.
  clients[0].ws.send(JSON.stringify({type: 'dissolve'}));
  await wait(() => clients.every(c => c.left?.reason === 'dissolved'), 'everyone receives left(dissolved)');
  await wait(() => clients.every(c => !(c.list || []).some(r => r.id === roomId)), 'room removed from lobby');
  const before = clients.map(c => c.gameMessages);
  await sleep(600);
  assert.deepEqual(clients.map(c => c.gameMessages), before, 'no more game broadcasts after dissolve');

  // Restart is possible right away with the same connections.
  clients[0].ws.send(JSON.stringify({type: 'create_room', goal: 'A', name: '新房主'}));
  await wait(() => clients[0].state?.roomId && clients[0].state.roomId !== roomId, 'host can create a new room');
  assert.equal(clients[0].state.seats[0].name, '新房主');
  console.log('PASS: host-only mid-game dissolve kicks all four humans, deletes the room, stops AI, and allows an immediate restart');
} catch (e) { console.error(e.stack); process.exitCode = 1; }
finally {
  for (const ws of sockets) ws.close();
  child.kill();
}
