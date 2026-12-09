/** Phone layout + session-resume regressions. Run: node --test scripts/mobile-smoke.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const html = read('index.html');
const styles = read('css/styles.css');
const mobile = read('css/mobile.css');
const networkSrc = read('js/network.js');
const serverSrc = read('server/server.js');
const uiSrc = read('js/ui.js');
const mainSrc = read('js/main.js');

test('page declares a phone viewport, safe-area support and loads the phone stylesheet', () => {
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /width=device-width/);
  assert.match(html, /<link rel="stylesheet" href="css\/mobile\.css"/);
  assert.ok(fs.existsSync(path.join(ROOT, 'css/mobile.css')));
  // The phone stylesheet must come after the desktop one so it can override it.
  assert.ok(html.indexOf('css/mobile.css') > html.indexOf('css/styles.css'));
});

test('room code input uses the numeric phone keypad', () => {
  assert.match(html, /id="join-code"[^>]*inputmode="numeric"/);
});

test('desktop stylesheet no longer hides the left/right seats', () => {
  assert.doesNotMatch(styles, /\.seat-left,\s*\.seat-right\s*\{\s*display:\s*none/);
  assert.match(styles, /\.player-badge\.offline/);
  assert.match(styles, /\.reconnect-banner/);
});

test('phone stylesheet keeps all four seats visible and uses a dynamic viewport', () => {
  assert.match(mobile, /\.seat-left,\s*\.seat-right\s*\{\s*display:\s*flex/);
  assert.match(mobile, /\.bottom-row > \.player-badge\s*\{\s*display:\s*flex/);
  assert.doesNotMatch(mobile, /\.bottom-row > \.player-badge \{ display: none/);
  assert.match(mobile, /100dvh/);
  assert.match(mobile, /env\(safe-area-inset-top/);
  assert.match(mobile, /env\(safe-area-inset-bottom/);
  assert.match(mobile, /orientation:\s*landscape/);
  for (const pos of ['top', 'left', 'right', 'bottom']) {
    assert.match(html, new RegExp(`class="seat seat-${pos}"`));
  }
});

test('slow card demos stay in the free centre gap on a narrow felt', () => {
  assert.match(read('js/card-effects.js'), /felt\.width < 700/);
  assert.match(read('js/card-effects.js'), /function demoStage/);
});

test('hand scrolls horizontally on phones without blocking native swipe scrolling', () => {
  assert.match(mobile, /\.hand-groups\s*\{[\s\S]*?overflow-x:\s*auto/);
  assert.match(mobile, /touch-action:\s*pan-x/);
  assert.match(mobile, /flex-wrap:\s*nowrap\s*!important/);
  // Vertical stacks are flattened so ranks stay readable in a single row.
  assert.match(mobile, /hand-group\.stack-col \.stack\s*\{\s*flex-direction:\s*row/);
  // Desktop keeps its original no-scroll drag behaviour.
  assert.match(styles, /\.hand-groups\s*\{[\s\S]*?touch-action:\s*none/);
});

test('touch, swipe and tap selection are distinguished by gesture direction', () => {
  assert.match(uiSrc, /e\.pointerType === 'touch'/);
  assert.match(uiSrc, /Math\.abs\(dx\) > 8/);
  assert.match(uiSrc, /Math\.abs\(dy\) > 10/);
  assert.match(uiSrc, /oncontextmenu/);
  assert.match(uiSrc, /p\?\.disconnected \? ' offline'/);
});

test('popups are scrollable and touch targets are at least 38px on phones', () => {
  assert.match(mobile, /\.btn \{ min-height: 38px/);
  assert.match(mobile, /\.btn-lg \{ min-height: 44px/);
  assert.match(mobile, /skill-modal-card[\s\S]*?max-height: calc\(100dvh/);
  assert.match(mobile, /skill-confirm-body \{ max-height: 40dvh/);
});

test('reconnect banner is present and wired to network lifecycle events', () => {
  assert.match(html, /id="reconnect-banner"/);
  assert.match(html, /id="reconnect-text"/);
  assert.match(mainSrc, /net\.on\('disconnect'/);
  assert.match(mainSrc, /net\.on\('reconnecting'/);
  assert.match(mainSrc, /net\.on\('reconnected'/);
  assert.match(mainSrc, /function showReconnect/);
  assert.match(mainSrc, /function resetOnlineView/);
  // A dropped socket shows the banner instead of kicking the player to the lobby.
  assert.match(mainSrc, /if \(net\.everConnected\) showReconnect/);
});

test('client keeps a stable playerId, resumes the session and queues moves while offline', () => {
  assert.match(networkSrc, /localStorage\.getItem\('gd-pid'\)/);
  assert.match(networkSrc, /resume:\s*resumed/);
  assert.match(networkSrc, /scheduleReconnect\(\)/);
  assert.match(networkSrc, /retryNow\(\)/);
  assert.match(networkSrc, /flushPending\(\)/);
  assert.match(networkSrc, /QUEUE_TTL_MS/);
  assert.match(networkSrc, /visibilitychange/);
});

test('server holds the seat during a grace window instead of leaving on socket close', () => {
  assert.match(serverSrc, /RECONNECT_GRACE_MS/);
  assert.match(serverSrc, /LOBBY_GRACE_MS/);
  assert.match(serverSrc, /function scheduleLeave/);
  assert.match(serverSrc, /function resumePlayer/);
  assert.match(serverSrc, /function restoreConnection/);
  assert.match(serverSrc, /scheduleLeave\(playerId\)/);
  assert.doesNotMatch(serverSrc, /ws\.on\('close'[\s\S]{0,180}leaveCurrent\(playerId\)/);
});

/* ---------- behavioural test of the reconnect client with a fake WebSocket ---------- */

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.onopen = this.onclose = this.onmessage = this.onerror = null;
    FakeWebSocket.instances.push(this);
  }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  open() { this.readyState = 1; this.onopen?.(); }
  close() { if (this.readyState !== 3) { this.readyState = 3; this.onclose?.(); } }
  receive(obj) { this.onmessage?.({data: JSON.stringify(obj)}); }
}

test('dropped socket reconnects with the same playerId and flushes a queued move', async () => {
  const store = new Map();
  const previous = {
    localStorage: globalThis.localStorage,
    WebSocket: globalThis.WebSocket,
    window: globalThis.window,
  };
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const lanLocation = {protocol: 'http:', hostname: '30.29.138.19', port: '3080', host: '30.29.138.19:3080'};
  globalThis.window = {location: lanLocation};
  globalThis.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  try {
    const {NetClient, defaultWsUrl} = await import('../js/network.js');
    assert.equal(defaultWsUrl(), 'ws://30.29.138.19:3080');
    // A public https domain has no explicit port: the socket must stay on 443,
    // otherwise a cloud deployment would try to reach :3080 and never connect.
    globalThis.window.location = {protocol: 'https:', hostname: 'guandan.example.com', port: '', host: 'guandan.example.com'};
    assert.equal(defaultWsUrl(), 'wss://guandan.example.com');
    globalThis.window.location = lanLocation;

    const net = new NetClient();
    const playerId = net.playerId;
    const events = [];
    for (const type of ['disconnect', 'reconnecting', 'reconnected']) {
      net.on(type, (data) => events.push({type, data}));
    }

    const first = net.connect(defaultWsUrl());
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    assert.equal(await first, true);
    assert.equal(net.connected, true);
    assert.equal(ws1.sent[0].type, 'hello');
    assert.equal(ws1.sent[0].playerId, playerId);
    assert.equal(ws1.sent[0].resume, false);

    // Phone drops its socket, then taps "出牌" before the network comes back.
    ws1.close();
    assert.equal(net.connected, false);
    net.gameAction('play', {cardIds: ['c-1']});
    net.listRooms(); // not queueable, must be dropped
    assert.equal(net.pending.length, 1);
    assert.ok(events.some(e => e.type === 'disconnect'));
    assert.ok(events.some(e => e.type === 'reconnecting'));

    // Skip the backoff the way a phone waking from sleep does.
    net.retryNow();
    const ws2 = FakeWebSocket.instances[1];
    ws2.open();

    assert.equal(net.connected, true);
    assert.ok(events.some(e => e.type === 'reconnected'));
    assert.equal(ws2.sent[0].type, 'hello');
    assert.equal(ws2.sent[0].playerId, playerId, 'playerId must be stable so the seat can be restored');
    assert.equal(ws2.sent[0].resume, true);
    assert.deepEqual(ws2.sent[1], {type: 'game_action', action: 'play', cardIds: ['c-1']});
    assert.equal(ws2.sent.length, 2, 'room_list must not be replayed');
    assert.equal(net.pending.length, 0);

    // Application messages still route through the normal handlers.
    let got = null;
    net.on('game_state', (msg) => { got = msg; });
    ws2.receive({type: 'game_state', state: {phase: 'play'}, localSeat: 1, resumed: true});
    assert.equal(got.resumed, true);
    assert.equal(got.localSeat, 1);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test('mid-game dissolve is host-only, two-tap confirmed and kicks the whole room', () => {
  assert.match(html, /id="btn-dissolve-room"[^>]*aria-label="解散房间，把房间内所有玩家退回大厅"/);
  assert.match(html, /class="btn btn-danger btn-compact hidden" id="btn-dissolve-room"/);
  assert.match(styles, /\.topbar-actions\s*\{/);
  assert.match(mobile, /#btn-dissolve-room[^{]*\{[^}]*white-space: nowrap/);
  assert.match(uiSrc, /classList\.toggle\('hidden', !\(ui\.online && state\.seats\[state\.localSeat\]\?\.isHost\)/);
  assert.match(mainSrc, /function requestDissolve\(btn\)/);
  assert.match(mainSrc, /再点一次确认/);
  assert.match(serverSrc, /仅房主可解散房间/);
  assert.match(serverSrc, /function dissolveRoom\(room\)/);
  assert.match(serverSrc, /\{ type: 'left', reason: 'dissolved' \}/);
  assert.match(mainSrc, /msg\?\.reason === 'dissolved'/);
});

test('table art layer scales against the 1334x750 canvas and the hand opens as a wall', () => {
  const theme = read('css/figma-theme.css');
  // One design pixel, so positions never drift apart when the window resizes.
  assert.match(theme, /--s: min\(0\.07496vw, 0\.13333vh\)/);
  assert.match(theme, /--card-w: calc\(96 \* var\(--s\)\)/);
  assert.match(theme, /url\('\.\.\/assets\/table-bg-1334\.png'\)/);
  assert.match(theme, /url\('\.\.\/assets\/avatar-frame-white\.png'\)/);
  assert.match(theme, /url\('\.\.\/assets\/badge-rank\.png'\)/);
  assert.ok(html.indexOf('css/figma-theme.css') < html.indexOf('css/mobile.css'));
  // The default hand view is the arranged 牌墙, not the flat unsorted row.
  assert.match(mainSrc, /arrangeMode: 'auto'/);
  assert.match(read('js/hand-view.js'), /if\(newHand\)\{ui\.arrangeMode='auto';ui\.groups=null;\}/);
});
