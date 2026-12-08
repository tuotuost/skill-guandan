/** A nickname typed after the socket opened must win over the name sent in `hello`. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3084;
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
  const c = {ws, playerId, name, state: null, localSeat: null, list: null, errors: []};
  ws.on('message', raw => {
    const msg = JSON.parse(String(raw));
    if (msg.state) c.state = msg.state;
    if (msg.localSeat != null) c.localSeat = msg.localSeat;
    if (msg.type === 'room_list') c.list = msg.rooms;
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

try {
  await waitForServer();
  const uid = randomUUID().slice(0, 8);
  // hello registers the default name; the renamed value is sent with create/join.
  const host = await connect('name-host-' + uid, '默认房主');
  await wait(() => host.list !== null, 'host hello');
  host.ws.send(JSON.stringify({type: 'create_room', goal: 'A', name: '自定义房主'}));
  await wait(() => host.state?.seats?.[0]?.name === '自定义房主', 'create_room uses typed name');
  assert.equal(host.state.seats[0].name, '自定义房主');
  assert.equal(host.localSeat, 0);
  const roomId = host.state.roomId;
  await wait(() => host.list?.some(r => r.id === roomId && r.hostName === '自定义房主'), 'lobby shows host name');

  const guest = await connect('name-guest-' + uid, '默认玩家');
  await wait(() => guest.list !== null, 'guest hello');
  guest.ws.send(JSON.stringify({type: 'join_room', roomId, name: '自定义玩家'}));
  await wait(() => guest.state?.seats?.[1]?.name === '自定义玩家', 'join_room uses typed name');
  assert.equal(guest.state.seats[0].name, '自定义房主');
  assert.equal(guest.state.seats[1].name, '自定义玩家');
  assert.equal(guest.localSeat, 1);
  assert.deepEqual(host.errors, []); assert.deepEqual(guest.errors, []);

  // Omitting the name keeps the hello-registered fallback (older clients / reconnect).
  const legacy = await connect('name-legacy-' + uid, '默认名C');
  await wait(() => legacy.list !== null, 'legacy hello');
  legacy.ws.send(JSON.stringify({type: 'join_room', roomId}));
  await wait(() => legacy.state?.seats?.[2]?.name === '默认名C', 'join without name falls back');
  console.log('PASS: typed nickname replaces the hello-registered name on create/join; room list and all seats agree; missing name keeps fallback');
} catch (e) { console.error(e.stack); process.exitCode = 1; }
finally {
  for (const ws of sockets) ws.close();
  child.kill();
}
