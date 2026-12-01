/**
 * Verify a cloud deployment end-to-end: share-code session, static assets,
 * same-origin wss, four-client multiplayer, authoritative play, seat resume.
 *
 * Usage:
 *   node scripts/cloud-smoke.mjs "https://<domain>/?sharecode=<code>"
 *
 * The publishing gateway grants a session cookie on the first visit with the
 * share code. Browsers then load assets and open wss with that cookie, which is
 * exactly what this script emulates.
 */
import assert from 'node:assert/strict';
import https from 'node:https';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';

const rawUrl = process.argv[2];
if (!rawUrl) {
  console.error('Usage: node scripts/cloud-smoke.mjs "https://<domain>/?sharecode=<code>"');
  process.exit(2);
}
const target = new URL(rawUrl);
const host = target.host;
const shareCode = target.searchParams.get('sharecode');
assert.ok(shareCode, 'URL must contain ?sharecode=');

function get(path, cookie = '') {
  return new Promise((resolve, reject) => {
    const req = https.get({
      host, path, timeout: 15000,
      headers: cookie ? {Cookie: cookie} : {},
    }, (res) => {
      let size = 0;
      res.on('data', (c) => { size += c.length; });
      res.on('end', () => resolve({
        status: res.statusCode,
        type: res.headers['content-type'],
        setCookie: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; '),
        size,
      }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('HTTP timeout ' + path)); });
    req.on('error', reject);
  });
}

const clients = [];
const watchers = new Set();
const notify = () => { for (const fn of [...watchers]) fn(); };
function wait(predicate, label, timeout = 20000) {
  return new Promise((resolve, reject) => {
    let timer;
    const check = () => {
      if (predicate()) { clearTimeout(timer); watchers.delete(check); resolve(); }
    };
    timer = setTimeout(() => { watchers.delete(check); reject(new Error('Timeout: ' + label)); }, timeout);
    watchers.add(check);
    check();
  });
}

async function connect(cookie, playerId, name, resume = false) {
  const ws = new WebSocket(`wss://${host}`, {
    headers: {Cookie: cookie},
    handshakeTimeout: 15000,
  });
  const c = {ws, playerId, state: null, list: null, resumed: null, errors: []};
  clients.push(c);
  ws.on('message', (data) => {
    const msg = JSON.parse(String(data));
    if (msg.state) c.state = msg.state;
    if (msg.type === 'room_list') c.list = msg.rooms;
    if (msg.resumed) c.resumed = msg;
    if (msg.type === 'error') c.errors.push(msg.message);
    notify();
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({type: 'hello', playerId, name, resume}));
  return c;
}

try {
  // 1. Share code grants a session cookie; assets are then reachable.
  const first = await get(target.pathname + target.search);
  assert.equal(first.status, 200, 'share link must return 200');
  assert.ok(first.setCookie, 'share link must set a session cookie');
  const cookie = first.setCookie;
  for (const path of ['/css/styles.css', '/css/mobile.css', '/js/network.js', '/js/main.js']) {
    const res = await get(path, cookie);
    assert.equal(res.status, 200, path + ' must load with the session cookie');
  }
  console.log('PASS: share link + cookie session; HTML, CSS and JS assets all 200');

  // 2. Same-origin wss (no share code in the URL) is what the browser opens.
  const tag = randomUUID().slice(0, 8);
  const ids = [0, 1, 2, 3].map((i) => `cloud-${tag}-${i}`);
  const cs = [];
  for (let i = 0; i < 4; i++) cs[i] = await connect(cookie, ids[i], `云端${i}`);
  await wait(() => cs.every((c) => c.list !== null), 'four websocket greetings');
  console.log('PASS: four same-origin wss connections established');

  // 3. Full authoritative multiplayer flow.
  cs[0].ws.send(JSON.stringify({type: 'create_room'}));
  await wait(() => cs[0].state?.roomId, 'create room');
  const roomId = cs[0].state.roomId;
  for (let i = 1; i < 4; i++) {
    cs[i].ws.send(JSON.stringify({type: 'join_room', roomId}));
    await wait(() => cs[i].state?.seats?.filter(Boolean).length === i + 1, 'join ' + i);
  }
  cs[0].ws.send(JSON.stringify({type: 'start_game'}));
  await wait(() => cs.every((c) => c.state?.phase === 'skill_pick'), 'skill draft');
  for (let i = 0; i < 4; i++) {
    const c = cs[i];
    const groupId = c.state.skills.offered[c.state.localSeat][0];
    c.ws.send(JSON.stringify({type: 'game_action', action: 'skill_pick', groupId}));
    await wait(() => c.state?.skills?.chosen?.[c.state.localSeat] === groupId, 'pick ' + i);
  }
  await wait(() => cs.every((c) => c.state?.phase === 'play'), 'deal', 30000);
  assert.equal(cs[0].state.phase, 'play');
  assert.equal(cs[0].state.hands.length, 4);
  // Resolve any opening skill prompt so a real play is possible.
  for (let guard = 0; guard < 8; guard++) {
    const prompt = cs[0].state?.skills?.prompt;
    if (!prompt) break;
    const owner = cs.find((c) => c.state?.localSeat === prompt.seat);
    const before = owner.state;
    owner.ws.send(JSON.stringify({type: 'game_action', action: 'skill', kind: 'cancel'}));
    await wait(() => owner.state !== before, 'resolve opening prompt');
  }
  const seat = cs[0].state.currentSeat;
  const actor = cs.find((c) => c.state?.localSeat === seat);
  const before = actor.state;
  const card = actor.state.hands[seat][0];
  actor.ws.send(JSON.stringify({type: 'game_action', action: 'play', cardIds: [card.id]}));
  await wait(() => actor.state !== before, 'authoritative play');
  console.log('PASS: room, draft, deal and an authoritative play all run in the cloud sandbox');

  // 4. A phone that drops its socket keeps and resumes its seat.
  cs[1].ws.close();
  await wait(() => cs[0].state?.seats?.[1]?.disconnected === true, 'disconnect mark');
  const back = await connect(cookie, ids[1], '云端1', true);
  await wait(() => back.resumed?.type === 'game_state', 'resume snapshot');
  assert.equal(back.resumed.localSeat, 1);
  assert.ok(back.resumed.state.hands[1].every((c) => !c.hidden), 'resumed hand must be visible');
  await wait(() => cs[0].state?.seats?.[1]?.disconnected !== true, 'mark cleared');
  console.log('PASS: dropped phone keeps its seat and resumes the same hand');

  console.log('CLOUD DEPLOYMENT VERIFIED');
} catch (error) {
  console.error('FAIL:', error.stack || String(error));
  process.exitCode = 1;
} finally {
  for (const c of clients) { try { c.ws.close(); } catch {} }
}
