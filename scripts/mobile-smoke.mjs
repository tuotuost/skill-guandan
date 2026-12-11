/** Phone layout + session-resume regressions. Run: node --test scripts/mobile-smoke.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';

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
  // 解散房间已移入顶栏胶囊右半（圆环热区），不再是独立红按钮。
  assert.match(html, /class="tb-cap tb-cap-right hidden" id="btn-dissolve-room"/);
  assert.match(html, /class="tb-cap tb-cap-left" id="btn-view-skills"/);
  assert.match(read('css/figma-theme.css'), /\.tb-cap-right \{[\s\S]*?background: none/);
  assert.match(uiSrc, /classList\.toggle\('hidden', !\(ui\.online && state\.seats\[state\.localSeat\]\?\.isHost\)/);
  assert.match(mainSrc, /function requestDissolve\(btn\)/);
  assert.match(mainSrc, /再点一次确认/);
  assert.match(serverSrc, /仅房主可解散房间/);
  assert.match(serverSrc, /function dissolveRoom\(room\)/);
  assert.match(serverSrc, /\{ type: 'left', reason: 'dissolved' \}/);
  assert.match(mainSrc, /msg\?\.reason === 'dissolved'/);
});

test('房间内只有房主能开始对局，其他人的开始按钮置灰', () => {
  assert.match(uiSrc, /const iAmHost = !!state\.seats\[state\.localSeat\]\?\.isHost/);
  assert.match(uiSrc, /startBtn\.disabled = filled < 4 \|\| !iAmHost/);
  assert.match(uiSrc, /startBtn\.classList\.toggle\('not-host', !iAmHost\)/);
  assert.match(uiSrc, /startBtn\.title = iAmHost \?/);
  assert.match(mainSrc, /if \(!state\.seats\[state\.localSeat\]\?\.isHost\) return;/);
  // 服务端按 isHost 判断（房主可转移），不再固定 seat 0
  assert.match(serverSrc, /if \(!room\.state\.seats\[seat\]\?\.isHost\) return send\(ws, \{ type: 'error', message: '仅房主可开始' \}\)/);
  assert.doesNotMatch(serverSrc, /if \(seat !== 0\) return send\(ws, \{ type: 'error', message: '仅房主可开始' \}\)/);
  assert.match(styles, /#btn-start\.not-host:disabled \{[\s\S]*?filter: grayscale\(1\)/);
});

test('table art layer scales against the 1334x750 canvas and the hand opens as a wall', () => {
  const theme = read('css/figma-theme.css');
  // One design pixel, so positions never drift apart when the window resizes.
  assert.match(theme, /--s: min\(0\.07496vw, 0\.13333vh\)/);
  assert.match(theme, /--card-w: calc\(96 \* var\(--s\)\)/);
  assert.match(theme, /url\('\.\.\/assets\/table-bg-pool\.png'\)/);
  assert.match(theme, /url\('\.\.\/assets\/avatar-frame-white\.png'\)/);
  assert.match(theme, /url\('\.\.\/assets\/badge-rank\.png'\)/);
  assert.ok(html.indexOf('css/figma-theme.css') < html.indexOf('css/mobile.css'));
  // 默认手牌是「同点数叠放、无标识」，不自动一键理；列步长压到 60 保证整副牌显示完整。
  assert.match(mainSrc, /arrangeMode: 'none', \/\//);
  assert.match(read('js/hand-view.js'), /if\(newHand\)\{ui\.arrangeMode='none';ui\.groups=null;/);
  assert.match(read('js/arrange.js'), /export function defaultArrange[\s\S]*?kind: 'rank'/);
  assert.match(theme, /\.hand-groups\.mode-none \.hand-group \+ \.hand-group \{ margin-left: calc\(-36 \* var\(--s\)\)/);
  // 选牌后不再被牌墙裁切：overflow 必须是 visible，且留出抬起余量。
  assert.match(theme, /overflow: visible;/);
  assert.match(theme, /padding: calc\(30 \* var\(--s\)\)/);
});

test('出牌区域没有重合层，弃牌库/分数/背景级牌标签已移除，级牌角标保留', () => {
  const theme = read('css/figma-theme.css');
  // Message lane between the marquee (120..180) and the buttons (248..322).
  assert.match(theme, /#screen-table > \.skill-banner/);
  assert.match(theme, /\.toast \{[\s\S]*?top: calc\(188 \* var\(--s\)\)/);
  assert.match(theme, /#screen-table > \.skill-banner \{ display: none/);
  assert.match(theme, /\.card-effects-layer \{ z-index: 2/);
  assert.match(theme, /#discard-pile, \.discard-pile::before, \.my-skills::before \{ display: none/);
  assert.match(theme, /\.card\.photo \.level-mark/);
  assert.match(theme, /#play-fx\.show/);
  assert.match(theme, /fx-straight-default\.png/);
  assert.match(read('js/play-fx.js'), /pointer-events: none/);
  assert.match(read('js/main.js'), /playFx\.ingest\(freshEffects, state\.bankLevel\)/);
});

test('对局组件库 HUD 全部接入（头像/头衔/过A/计时器/文字效果）', () => {
  const theme = read('css/figma-theme.css');
  const assets = [
    'topbar-more.png', 'topbar-level-us.png', 'topbar-level-them.png',
    'topbar-goal-arrow.png', 'topbar-icons.png', 'topbar-battery.png',
    'topbar-wifi.png', 'topbar-capsule.png',
    'avatar-common.png', 'badge-remain.png',
    'badge-host.png', 'badge-first.png', 'badge-title.png', 'icon-fen.png',
    'tag-team.png', 'tag-opp.png',
    'action-pass.png', 'action-hint.png', 'action-play.png', 'timer-real.png',
    'btn-restore.png', 'btn-sort.png', 'btn-chat.png', 'tips-bg-plate.png', 'tips-bg-weak.png',
    'table-logo.png',
    // straight-flush-label.png 的烘焙花色图已停用：四个花色改成真实可点 DOM
    'card-level-corner.png', 'card-combo-mark.png', 'card-wild-mark.png',
    'btn-blue-base.png', 'btn-icon-sort.png',
    'fx/fx-straight-default.png', 'fx/fx-sf-default.png', 'fx/fx-bomb-default.png',
    'fx/fx-superbomb-default.png', 'fx/fx-fullhouse-default.png',
    'fx/fx-plate-default.png', 'fx/fx-consec-default.png',
  ];
  const fxSrc = read('js/play-fx.js');
  for (const f of assets) {
    assert.ok(fs.existsSync(path.join(ROOT, 'assets/components', f)), f);
    assert.ok(theme.includes(`assets/components/${f}`) || fxSrc.includes(`assets/components/${f}`), 'not wired: ' + f);
  }
  assert.match(theme, /\.tool-bar::after/);       // display-only 聊天
  assert.match(theme, /\.table-topbar::before/);  // 我方A / 对方A / 目标过6
  assert.match(theme, /\.scoreboard, \.goal-chip, \.topbar-actions \{ display: none/);
  assert.match(theme, /\.topbar-left \{ left: 0/);
  assert.match(theme, /\.topbar-right \{ right: 0/);
  // 真实计时器来自 1008:52314，不再是截图裁出来的 action-clock-clean.png。
  assert.match(theme, /1008:52314/);
  assert.doesNotMatch(theme, /action-clock-clean\.png/);
  // 一键理 / 自主理 同一个位置互换。
  assert.match(theme, /\.tool-bar #btn-arrange\.hidden/);
  assert.match(read('js/main.js'), /function syncArrangeButton\(\)/);
  assert.match(read('js/main.js'), /const many = \(ui\.selected\?\.size \|\| 0\) >= 2/);
});

test('七种牌型各选一套特效，计时器放大，自主理按钮与恢复一致，按钮区不被压', () => {
  const theme = read('css/figma-theme.css');
  const fx = read('js/play-fx.js');
  assert.match(fx, /PLAY_FX_BY_COMBO/);
  assert.equal((fx.match(/fx\/fx-[\w-]+-default\.png/g) || []).length, 7);
  for (const name of ['straight', 'sf', 'bomb', 'superbomb', 'fullhouse', 'plate', 'consec'])
    assert.ok(fs.existsSync(path.join(ROOT, 'assets/components/fx', `fx-${name}-default.png`)), name);
  // 小鸡底盘 100x100，数字缩到 28 设计像素以内。
  assert.match(theme, /width: calc\(100 \* var\(--s\)\);\s*\n\s*height: calc\(100 \* var\(--s\)\)/);
  assert.match(theme, /font-size: calc\(28 \* var\(--s\)\)/);
  // 自主理复用 btn_对局内(小) 蓝胶囊 + 白色矢量 icon；文字与「恢复」烘焙字同尺寸
  // （Figma 30px / 144x47 组件缩到 124x43 → 26px），不能是溢出胶囊的 30px。
  assert.match(theme, /\.tool-bar #btn-manual-arrange \{\s*[\s\S]*?btn-blue-base\.png/);
  assert.match(theme, /\.tool-bar #btn-manual-arrange::before/);
  assert.match(theme, /btn-icon-sort\.png/);
  assert.match(theme, /\.tool-bar #btn-manual-arrange \{[^}]*font-size: calc\(23 \* var\(--s\)\)/);
  assert.match(theme, /\.tool-bar #btn-manual-arrange \{[^}]*padding: 0 calc\(6 \* var\(--s\)\) calc\(8 \* var\(--s\)\) calc\(38 \* var\(--s\)\)/);
  assert.doesNotMatch(theme, /\.tool-bar #btn-manual-arrange \{[^}]*font-size: calc\((26|30) \* var\(--s\)\)/);
  assert.doesNotMatch(theme, /chip-green\.png\),\s*linear-gradient\(180deg, #3ab982/);
  // 队友出牌区与房间信息都退出操作条带 y=248..322。
  assert.match(theme, /\.seat-top \.played-area \{ min-height: calc\(92 \* var\(--s\)\)/);
  assert.match(theme, /top: calc\(324 \* var\(--s\)\)/);
});

test('提示框文字 30px/底板 60%，提示自适应并在按钮带上方，不出标记放大', () => {
  const theme = read('css/figma-theme.css');
  // 弱提示 TEXT 2403:8928 是 30px 白字。
  assert.match(theme, /\.center-prompt \.msg \{[\s\S]*?font-size: calc\(30 \* var\(--s\)\)/);
  assert.match(theme, /\.center-prompt::before \{[\s\S]*?opacity: 0\.6/);
  // 515x80 只是最小尺寸，长文字靠 padding 撑开，不换行。
  assert.match(theme, /\.center-prompt \{[\s\S]*?width: max-content/);
  assert.match(theme, /\.center-prompt \{[\s\S]*?min-width: calc\(515 \* var\(--s\)\)/);
  assert.match(theme, /\.center-prompt \{[\s\S]*?min-height: calc\(80 \* var\(--s\)\)/);
  assert.match(theme, /\.center-prompt \{[\s\S]*?padding: calc\(10 \* var\(--s\)\) calc\(36 \* var\(--s\)\)/);
  assert.match(theme, /\.center-prompt \{[\s\S]*?white-space: nowrap/);
  assert.match(theme, /\.card-effect-label \{[\s\S]*?width: max-content/);
  assert.match(theme, /\.card-effect-label \{[\s\S]*?min-width: calc\(515 \* var\(--s\)\)/);
  assert.match(theme, /\.card-effect-label \{[\s\S]*?min-height: calc\(80 \* var\(--s\)\)/);
  assert.match(theme, /\.card-effect-label \{[\s\S]*?font: 700 calc\(30 \* var\(--s\)\)/);
  assert.match(theme, /\.card-effect-label::before/);
  // 两块底板在同一自适应消息栈里，从 y=88 开始到 y=248，正好在按钮带上沿之上。
  assert.match(theme, /\.prompt-stack \{[\s\S]*?top: calc\(88 \* var\(--s\)\)/);
  assert.match(theme, /\.prompt-stack \{[\s\S]*?z-index: 4/);
  assert.match(read('index.html'), /id="prompt-stack"/);
  assert.match(read('js/card-effects.js'), /stack\.appendChild\(label\);item\.labelEl = label/);
  assert.match(read('js/card-effects.js'), /item\.labelEl\?\.remove\(\)/);
  // 纯展示层不拦点击。
  assert.match(theme, /\.card-effect-label \{[\s\S]*?pointer-events: none/);
  // 不出标记从 0.9rem 放大到 40 设计像素。
  assert.match(theme, /\.pass-flag \{[\s\S]*?font-size: calc\(40 \* var\(--s\)\)/);
});

test('操作按钮按 btn_5号(对局) 干净组件还原，不垫任何多余背景', () => {
  const theme = read('css/figma-theme.css');
  const spec = 'C:/Users/xiaoshengwu/WorkBuddy/2026-11-30-16-33-18/figma-assets/spec';
  assert.match(theme, /1131:43396/);
  assert.match(theme, /1131:43395/);
  assert.match(theme, /1131:43394/);
  // 提示/出牌直接用组件集导出的原始位图，不做截图裁、不做修补。
  if (fs.existsSync(spec)) {
    assert.deepEqual(fs.readFileSync(path.join(ROOT, 'assets/components/action-hint.png')),
      fs.readFileSync(path.join(spec, 'btn5-blue-short.png')));
    assert.deepEqual(fs.readFileSync(path.join(ROOT, 'assets/components/action-play.png')),
      fs.readFileSync(path.join(spec, 'btn5-yellow-short.png')));
  }
  // 按钮盒子里只有一张 PNG：没有第二层渐变、没有 .btn-ghost 的半透明白底。
  assert.match(theme, /\.action-bar \.btn-lg \{[\s\S]*?background-color: transparent/);
  assert.match(theme, /\.action-bar \.btn-lg \{[\s\S]*?background-size: 100% 100%/);
  assert.match(theme, /#btn-hint \{ background-image: url\('\.\.\/assets\/components\/action-hint\.png'\); \}/);
  assert.match(theme, /#btn-play \{ background-image: url\('\.\.\/assets\/components\/action-play\.png'\); \}/);
  assert.doesNotMatch(theme, /url\('\.\.\/assets\/components\/action-(pass|hint|play)\.png'\), linear-gradient/);
  assert.doesNotMatch(theme, /url\('\.\.\/assets\/components\/btn-(restore|sort)\.png'\), linear-gradient/);
  // 以「不出」的胶囊 152x56 为基准，把几乎无留白的组件图缩到 156x64，
  // 使 提示/出牌 的可见胶囊与 不出 一致（不是改位图）。
  assert.match(theme, /#btn-hint, #btn-play \{\s*background-size: calc\(156 \* var\(--s\)\) calc\(64 \* var\(--s\)\)/);
  // 三条底边齐平：组件图下移 5.6px，抵消其与 不出 留白的不对称。
  assert.match(theme, /background-position: center calc\(10\.6 \* var\(--s\)\)/);
});

test('桌布用 1011:13939 原始底图，房间信息是实时文字，提示背景用弱提示组件', () => {
  const theme = read('css/figma-theme.css');
  const spec = 'C:/Users/xiaoshengwu/WorkBuddy/2026-11-30-16-33-18/figma-assets/spec';
  // The 1624x750 layer 1011:13938 is the untouched art (bg 1 = 1011:13939).
  assert.match(theme, /1011:13939/);
  assert.ok(fs.existsSync(path.join(ROOT, 'assets/table-bg-pool.png')));
  if (fs.existsSync(spec)) {
    assert.deepEqual(fs.readFileSync(path.join(ROOT, 'assets/table-bg-pool.png')),
      fs.readFileSync(path.join(spec, 'table-bg-clean.png')));
  }
  assert.doesNotMatch(theme, /tips-center-clean\.png/);
  assert.match(theme, /url\('\.\.\/assets\/components\/tips-bg-plate\.png'\)/);
  assert.match(theme, /url\('\.\.\/assets\/components\/tips-bg-weak\.png'\)/);
  assert.match(theme, /2403:8923/);
  assert.match(theme, /2403:8924/);
  const htmlSource = read('index.html');
  assert.match(htmlSource, /id="room-info-num"/);
  assert.match(htmlSource, /技能 进贡 双上升4级/);
  assert.match(read('js/ui.js'), /roomNum\.textContent = state\.roomId/);
  assert.match(theme, /\.room-info \{/);
});

test('恢复/一键理/自主理 按参考游戏的规则重构', () => {
  const main = read('js/main.js');
  const arrange = read('js/arrange.js');
  assert.match(main, /function oneClickArrange\(\)/);
  assert.match(main, /function manualArrange\(\)/);
  assert.match(main, /function restoreArrange\(\)/);
  assert.match(main, /ui\.oneClickDone/);
  assert.match(main, /selected\.length < 2/);
  assert.match(main, /autoArrangeKeepingManual\(ui\.groups, hand, state\.bankLevel\)/);
  assert.match(arrange, /export function autoArrangeKeepingManual/);
  assert.match(arrange, /source: 'manual'/);
  assert.match(read('js/hand-view.js'), /autoArrangeKeepingManual\(groups,hand,levelRank\)/);
});

test('牌墙按参考图压缩间距，真实牌面用透明底而非白底', () => {
  const theme = read('css/figma-theme.css');
  // 744x981 基础牌面本身是 RGBA（四角 alpha=0），白边来自 .card 的白底/灰边框。
  assert.match(theme, /\.card\.photo \{[^}]*background: transparent/);
  assert.match(theme, /\.card\.photo \{[^}]*border-color: transparent/);
  assert.doesNotMatch(read('css/styles.css'), /\.card\.photo \{[^}]*background: #fff/);
  // 列间无间隙、相邻组 4px 相叠，组内横排同一 96% 步长。
  assert.match(theme, /--row-overlap-x: calc\(-12 \* var\(--s\)\)/);
  assert.match(theme, /--unsorted-overlap-x: calc\(-12 \* var\(--s\)\)/);
  assert.match(theme, /\.hand-groups, \.hand-groups\.mode-smart[\s\S]*?gap: 0;/);
  assert.match(theme, /\.hand-group \+ \.hand-group \{ margin-left: calc\(-12 \* var\(--s\)\); \}/);
  // 卡片不投影；层级从左到右递增，右边的牌覆盖左边的牌。
  assert.match(theme, /\.card\.photo \{[^}]*box-shadow: none/);
  assert.match(theme, /\.hand-group \.stack \.card \{ box-shadow: none; \}/);
  assert.match(theme, /\.hand-group \{[^}]*position: relative/);
  const ui = read('js/ui.js');
  assert.match(ui, /wrap\.style\.zIndex = String\(\+\+layer\)/);
  assert.match(ui, /element\.style\.zIndex = String\(\+\+cardLayer\)/);
  // 牌面素材确实带 alpha 通道（PNG color type 6）。
  const png = fs.readFileSync(path.join(ROOT, 'assets/cards/10-C.png'));
  assert.equal(png[25], 6);
  assert.equal(png.readUInt32BE(16), 744);
});

test('四家头像组拆成干净素材 + 实时文字，房/首/剩X张/分数按条件显示', () => {
  const theme = read('css/figma-theme.css');
  const html = read('index.html');
  const ui = read('js/ui.js');
  const game = read('js/game.js');
  // 不再使用带烘焙文字的整组组件 / 抗贡小牌 / 旧 icon。
  for (const f of ['avatar-team.png', 'avatar-oppL.png', 'avatar-oppR.png', 'avatar-self.png',
    'icon-remain.png', 'icon-team.png']) {
    assert.doesNotMatch(theme + html, new RegExp(f.replace('.', '\\.')));
    assert.ok(!fs.existsSync(path.join(ROOT, 'assets/components', f)), f);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'assets/components/hud-kanggong.png')));
  // 干净素材：头像 932:1745、头像框 931:5200、剩X张底板 1008:41754、房/首/头衔/分。
  assert.match(theme, /932:1745/);
  assert.doesNotMatch(theme, /avatar-frame\.png/);
  assert.doesNotMatch(read('index.html'), /class="hud-frame"/);
  assert.match(theme, /1008:41754/);
  assert.match(theme, /1008:48214/);
  assert.match(theme, /949:9770/);
  assert.match(theme, /1001:32840/);
  assert.match(theme, /1008:46343/);
  assert.match(theme, /avatar-common\.png/);
  assert.equal((html.match(/class="hud-name"/g) || []).length, 4);
  assert.equal((html.match(/class="hud-points"/g) || []).length, 4);
  // 名字、分数、队友/对手、房、首、剩X张都是实时 DOM。
  assert.match(ui, /badge\.querySelector\('\.hud-name'\)\.textContent = name/);
  assert.match(ui, /badge\.querySelector\('\.hud-points'\)\.textContent = String\(state\.scoresBySeat\?\.\[seat\] \?\? 0\)/);
  assert.match(ui, /classList\.toggle\('hidden', !p\?\.isHost\)/);
  assert.match(ui, /seat !== \(state\.firstLead \?\? 0\)/);
  assert.match(ui, /count > 10 \|\| count === 0/);
  assert.match(ui, /badge\.querySelector\('\.hud-remain-num'\)\.textContent = String\(count\)/);
  // 每人分数默认 0，按掼蛋名次计分，下一把开始前累加。
  assert.match(game, /scoresBySeat: \[0, 0, 0, 0\]/);
  assert.match(game, /export const RANK_SCORE = \[3, 2, 1\]/); // 队伍计分：双上3/头三2/头末1，队友同分
  assert.match(game, /s\.pendingScores = rankScores\(settlement\.finishOrder\)/);
  assert.match(game, /s\.firstLead = s\.tributeState\?\.firstLead \?\? 0/);
});

test('级牌角标/逢人配/牌型标识换成 Figma 干净底板 + 实时竖排文字', () => {
  const theme = read('css/figma-theme.css');
  const ui = read('js/ui.js');
  assert.match(theme, /1008:41655/);
  assert.match(theme, /315:3359/);
  assert.match(theme, /315:3360/);
  assert.match(theme, /card-level-corner\.png/);
  assert.match(theme, /card-combo-mark\.png/);
  assert.match(theme, /card-wild-mark\.png/);
  // 绿色斜角底板 + 实时「级」文字，且 .card.wild 不再被基础样式刷成橙色块。
  assert.match(theme, /\.card \.level-mark, \.card\.wild \.level-mark \{/);
  assert.match(ui, /<span class="level-mark">级<\/span>/);
  // 牌型标识是叠在牌组最后一张牌上的竖排徽章，实时文字，不再用组下方标签。
  assert.match(theme, /\.combo-mark \{[\s\S]*?writing-mode: vertical-rl/);
  assert.match(theme, /\.combo-mark\.wild \{ background-image: url\('\.\.\/assets\/components\/card-wild-mark\.png'\)/);
  assert.doesNotMatch(theme, /\.group-label::before/);
  assert.match(ui, /last\.appendChild\(mark\)/);
  assert.match(ui, /g\.label === '逢人配' \|\| g\.label === '级\/配'/);
  assert.match(ui, /mark\.textContent = wild \? '逢人配' : g\.label/);
  assert.doesNotMatch(ui, /lab\.className = 'group-label'/);
});

test('王组无标识、牌型文字居中、级牌角标随牌尺寸缩放', () => {
  const theme = read('css/figma-theme.css');
  const ui = read('js/ui.js');
  // 单独的「王」组和级牌组都不需要牌型标识（逢人配仍保留橙标）。
  assert.match(ui, /if \(g\.label && !\['王', '级牌'\]\.includes\(g\.label\)\)/);
  // vertical-rl 下用 flex 双向居中，文字不再贴右。
  assert.match(theme, /\.combo-mark \{[\s\S]*?display: flex;[\s\S]*?align-items: center;[\s\S]*?justify-content: center;/);
  // 角标用卡片百分比尺寸，出牌后的 tiny 牌自动一起缩小，文字也单独缩。
  assert.match(theme, /\.card \.level-mark, \.card\.wild \.level-mark \{[\s\S]*?width: 72%; height: 48%/);
  assert.doesNotMatch(theme, /width: calc\(88 \* var\(--s\)\); height: calc\(124 \* var\(--s\)\)/);
  assert.match(theme, /\.card\.tiny \.level-mark \{ font-size: calc\(10 \* var\(--s\)\)/);
});

test('顶栏左右贴边、胶囊热区、北京时间与实时级数/目标', () => {
  const theme = read('css/figma-theme.css');
  const html = read('index.html');
  const uiSrc = read('js/ui.js');
  const mainSrc = read('js/main.js');
  // 不再使用烘焙了 A/A/过6/16:30 的整条顶栏图与目标底板。
  for (const f of ['topbar-wide.png', 'topbar-goal-top.png', 'topbar-goal-bottom.png']) {
    assert.doesNotMatch(theme + html, new RegExp(f.replace('.', '\\.')));
    assert.ok(!fs.existsSync(path.join(ROOT, 'assets/components', f)), f);
  }
  assert.match(theme, /1008:45941/);
  assert.match(theme, /\.topbar-left \{ left: 0/);
  assert.match(theme, /\.topbar-right \{ right: 0/);
  // 查看技能组 → 胶囊左半（背景不变）；解散房间 → 胶囊右半（红底）。
  assert.match(html, /class="tb-cap tb-cap-left" id="btn-view-skills"/);
  assert.match(html, /class="tb-cap tb-cap-right hidden" id="btn-dissolve-room"/);
  assert.match(theme, /\.tb-capsule \{[\s\S]*?topbar-capsule\.png/);
  assert.match(theme, /\.tb-cap-right \{[\s\S]*?background: none/);
  assert.doesNotMatch(theme, /\.tb-cap-right \{[^}]*rgba\(198, 40, 40/);
  assert.match(mainSrc, /\$\('#btn-view-skills'\)\?\.addEventListener\('click', \(\) => showAllSkillGroups\(state\)\)/);
  assert.match(mainSrc, /\$\('#btn-dissolve-room'\)\.onclick = \(\) => requestDissolve/);
  // 图标热区不能被 textContent 覆盖成确认文案。
  assert.match(mainSrc, /btn\.setAttribute\('aria-label', '再点一次确认'\)/);
  // 时间取真实北京时间，不是 16:30。
  assert.match(mainSrc, /timeZone: 'Asia\/Shanghai'/);
  assert.match(mainSrc, /hour: '2-digit', minute: '2-digit', hour12: false/);
  assert.match(html, /id="tb-time"/);
  // 我方/对方级数与目标都是实时 DOM。
  assert.match(uiSrc, /\$\('#score-us'\)\.textContent = displayLevel\(lv\.us\)/);
  assert.match(uiSrc, /\$\('#score-them'\)\.textContent = displayLevel\(lv\.them\)/);
  assert.match(uiSrc, /goalVal\.textContent = `过\$\{state\.goal \|\| 'A'\}`/);
  assert.match(html, /id="tb-goal-val">过A/);
  // 我方蓝色（白色牌身不变），对方仍是 Figma 红色底板。
  assert.match(theme, /\.tb-level\.us \.tb-level-lbl \{[\s\S]*?linear-gradient\(to top, #2e79c7, #1b57a0\)/);
  assert.match(theme, /color: #1b57a0; font-size: calc\(30 \* var\(--s\)\)/);
  assert.match(theme, /\.tb-level\.them \.tb-level-lbl \{ background-image: url\('\.\.\/assets\/components\/topbar-level-them\.png'\)/);
  assert.match(theme, /\.tb-level\.them \.tb-level-val \{ color: #b3281f/);
  // 电池/wifi 放大并下移，胶囊右半恢复灰底（无红色）。
  assert.match(theme, /\.tb-status \{[\s\S]*?top: calc\(12 \* var\(--s\)\)/);
  assert.match(theme, /\.tb-battery \{[\s\S]*?width: calc\(32 \* var\(--s\)\)/);
  assert.match(theme, /\.tb-wifi \{[\s\S]*?width: calc\(26 \* var\(--s\)\)/);
  assert.doesNotMatch(theme, /\.tb-cap\.armed \{ background: rgba\(230, 60, 40/);
});

test('级牌无标识、对手红色标识、四家头像统一、名称分数黑框回归', () => {
  const theme = read('css/figma-theme.css');
  const ui = read('js/ui.js');
  // 级牌组与王组都不带牌型标识。
  assert.match(ui, /!\['王', '级牌'\]\.includes\(g\.label\)/);
  // 对手用 1008:48045 红色渐变底板，队友仍是 1008:41739 蓝色。
  assert.match(theme, /1008:48045|1008:48043/);
  assert.match(theme, /\.player-badge\.opponent \.hud-tag \{ background-image: url\('\.\.\/assets\/components\/tag-opp\.png'\)/);
  assert.match(theme, /background: url\('\.\.\/assets\/components\/tag-team\.png'\)/);
  assert.ok(fs.existsSync(path.join(ROOT, 'assets/components/tag-opp.png')));
  // 头像框已删除，四家统一 98x98 头像本体。
  assert.match(theme, /width: calc\(98 \* var\(--s\)\); height: calc\(98 \* var\(--s\)\)/);
  assert.doesNotMatch(theme, /inset: calc\(-16 \* var\(--s\)\)/);
  assert.match(theme, /\.hud-art \{[\s\S]*?width: calc\(98 \* var\(--s\)\); height: calc\(98 \* var\(--s\)\)/);

  // 名称/分数黑色 20% 圆角底板（1008:47700 / 1008:47702）。
  assert.match(theme, /\.hud-info \{[\s\S]*?hud-info-plate\.png/);
  assert.match(theme, /\.hud-score \{[\s\S]*?hud-score-plate\.png/);
});

test('黑框统一居中、对手标识贴头像左下角、剩X张分区居中', () => {
  const theme = read('css/figma-theme.css');
  // 黑框四家统一 86x72（上下不超出可见头像），内部文字居中。
  assert.match(theme, /width: calc\(86 \* var\(--s\)\); height: calc\(72 \* var\(--s\)\)/);
  assert.match(theme, /\.hud-info \{[\s\S]*?align-items: center; justify-content: center; text-align: center/);
  assert.match(theme, /\.hud-score \{[\s\S]*?justify-content: center/);
  assert.match(theme, /max-width: calc\(105 \* var\(--s\)\); text-align: center/);
  // 对手标识贴头像左下角。
  assert.match(theme, /\.seat-left \.hud-tag, \.seat-right \.hud-tag \{ left: calc\(20 \* var\(--s\)\); top: calc\(63 \* var\(--s\)\); \}/);
  // 剩X张：我方在名称黑框右方底对齐 / 队友头像下方 / 对手黑框下方。
  assert.match(theme, /\.bottom-row > \.player-badge \.hud-remain \{ left: calc\(206 \* var\(--s\)\); top: calc\(45 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-top \.hud-remain \{ left: calc\(14 \* var\(--s\)\); top: calc\(103 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-left \.hud-remain, \.seat-right \.hud-remain \{ left: calc\(12 \* var\(--s\)\); top: calc\(180 \* var\(--s\)\); \}/);
  assert.doesNotMatch(theme, /\.seat-top \.hud-info \{[^}]*width: calc\(141/);
  // 「剩X张」被中央提示底板盖住是符合预期的，不额外抬层级。
  assert.doesNotMatch(theme, /\.seat-top \{ z-index: 5/);
  assert.doesNotMatch(theme, /\.hud-remain \{[^}]*z-index: 9/);
});

test('头像框删除、黑框与头像等高对齐、横向间隙一致、剩X张允许被提示盖住', () => {
  const theme = read('css/figma-theme.css');
  // 头像框整个删掉，头像回到 98x98 本体，不再放大或偏移。
  assert.doesNotMatch(theme, /\.hud-frame \{/);
  assert.doesNotMatch(theme, /avatar-frame\.png/);
  assert.match(theme, /\.hud-avatar \{[^}]*inset: 0/);
  // 黑框 72 高与可见头像齐平，横向座位顶对齐且间隙同为 14。
  assert.match(theme, /\.seat-top \.hud-art \{ left: calc\(8 \* var\(--s\)\); top: calc\(1 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-top \.hud-info \{ left: calc\(120 \* var\(--s\)\); top: calc\(15 \* var\(--s\)\); \}/);
  assert.match(theme, /\.bottom-row > \.player-badge \.hud-art \{ left: 0; top: calc\(-9 \* var\(--s\)\); \}/);
  assert.match(theme, /\.bottom-row > \.player-badge \.hud-info \{ left: calc\(112 \* var\(--s\)\); top: calc\(5 \* var\(--s\)\); \}/);
  // 竖排对手：黑框贴头像下沿，不再与头像重叠。
  assert.match(theme, /\.seat-left \.hud-info, \.seat-right \.hud-info \{ left: calc\(12 \* var\(--s\)\); top: calc\(100 \* var\(--s\)\); \}/);
  // 「剩X张」被中央提示底板盖住是符合预期的，不额外抬层级。
  assert.doesNotMatch(theme, /\.seat-top \{ z-index: 5/);
  assert.doesNotMatch(theme, /\.hud-remain \{[^}]*z-index: 9/);
});

test('头衔/分数缩小、队友标识贴左下角、我方剩X张放名称框右方底对齐', () => {
  const theme = read('css/figma-theme.css');
  // 名称 20px 保持；头衔 14px、分 icon 20px、分数数字 18px 缩小。
  assert.match(theme, /font-size: calc\(20 \* var\(--s\)\); font-weight: 700;\s*\n\s*text-shadow: 0 calc\(2 \* var\(--s\)\) calc\(3 \* var\(--s\)\) rgba\(0,0,0,\.85\);\s*\n\s*white-space: nowrap/);
  assert.match(theme, /\.hud-title \{[\s\S]*?font-size: calc\(11 \* var\(--s\)\)/);
  assert.match(theme, /\.hud-fen \{[\s\S]*?width: calc\(20 \* var\(--s\)\)/);
  assert.match(theme, /\.hud-points \{[\s\S]*?font-size: calc\(18 \* var\(--s\)\)/);
  // 队友与对手标识同一相对头像偏移（各自 art +14 / +63），都贴头像左下角。
  assert.match(theme, /\.seat-top \.hud-tag \{ left: calc\(22 \* var\(--s\)\); top: calc\(64 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-left \.hud-tag, \.seat-right \.hud-tag \{ left: calc\(20 \* var\(--s\)\); top: calc\(63 \* var\(--s\)\); \}/);
  // 我方剩X张：名称黑框右方、底边齐平。
  assert.match(theme, /\.bottom-row > \.player-badge \.hud-remain \{ left: calc\(206 \* var\(--s\)\); top: calc\(45 \* var\(--s\)\); \}/);
});

test('名称框低于手牌、房首缩小到头像右上、技能按参考布局放置', () => {
  const theme = read('css/figma-theme.css');
  const ui = read('js/ui.js');
  // 名称框层级低于手牌：黑框 z=1，手牌 z=4。
  assert.match(theme, /\.hud-info \{[\s\S]*?z-index: 1;/);
  assert.match(theme, /position: relative; z-index: 4; \/\* 名称框\(z=1\)在手牌下方 \*\//);
  // 房/首缩小到 18x19、字号 14，放在头像可见区右上方不越界。
  assert.match(theme, /\.hud-host, \.hud-first \{[\s\S]*?width: calc\(18 \* var\(--s\)\); height: calc\(19 \* var\(--s\)\)/);
  assert.match(theme, /\.hud-host \{ top: calc\(16 \* var\(--s\)\); \}/);
  assert.match(theme, /\.hud-first \{ top: calc\(37 \* var\(--s\)\); \}/);
  // 技能面板：132x78、两个 60 圆形横排、一个也居中；compact 也带「技能N」标签。
  assert.match(theme, /\.seat-skills, \.my-skills \{[\s\S]*?justify-content: center;[\s\S]*?width: calc\(132 \* var\(--s\)\)/);
  assert.match(theme, /\.seat-skills \.skill-icon, \.my-skills \.skill-icon \{[\s\S]*?width: calc\(60 \* var\(--s\)\)/);
  assert.match(theme, /\.seat-skills \.skill-icon \.lab, \.my-skills \.skill-icon \.lab \{[\s\S]*?display: block/);
  assert.match(ui, /const lab = compact \? `技能\$\{index \+ 1\}` : sk\.name/);
  // 队友技能改到头像左侧，其余三家在头像上方。
  assert.match(theme, /\.seat-top \.seat-skills \{ left: calc\(-130 \* var\(--s\)\); top: calc\(11 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-left \.seat-skills \{ left: calc\(6 \* var\(--s\)\); top: calc\(-84 \* var\(--s\)\); \}/);
  assert.match(theme, /\.seat-right \.seat-skills \{ right: calc\(6 \* var\(--s\)\); top: calc\(-84 \* var\(--s\)\); \}/);
  assert.match(theme, /\.my-skills \{[\s\S]*?flex-direction: row;/);
});

test('13 个技能各有透明圆形徽章，次数角标同风格且数字保持实时文字', () => {
  const ui = read('js/ui.js');
  const theme = read('css/figma-theme.css');
  const catalog = read('js/skills/catalog.js');
  // 文件名与 catalog 的 sk.id 严格一一对应，不烘焙任何文字进图。
  const ids = [...catalog.matchAll(/skill\('(G\d\d[a-z])'/g)].map(m => m[1].toLowerCase());
  assert.equal(ids.length, 13);
  const dir = 'assets/components/skills';
  const check = (name) => {
    const buf = fs.readFileSync(path.join(ROOT, dir, name));
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name + ' 不是 PNG');
    assert.equal(buf.readUInt32BE(16), 256, name + ' 宽');
    assert.equal(buf.readUInt32BE(20), 256, name + ' 高');
    assert.equal(buf[25], 6, name + ' 必须是 RGBA');
    // 输出由脚本以 filter=0 编码，直接检查首/末行的首尾像素 alpha=0（四角透明）。
    let p = 8, idat = [];
    while (p + 12 <= buf.length) {
      const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8);
      if (type === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len));
      p += 12 + len;
      if (type === 'IEND') break;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = 256 * 4 + 1;
    for (const [row, col] of [[0, 0], [0, 255], [255, 0], [255, 255]]) {
      assert.equal(raw[row * stride], 0, name + ' 行 filter 必须为 0');
      assert.equal(raw[row * stride + 1 + col * 4 + 3], 0, name + ` 角(${row},${col}) 不透明`);
    }
    return buf;
  };
  for (const id of ids) check(`sk-${id}.png`);
  check('sk-uses.png');
  // 圆形透明图通过 <img> 接入，按钮本体不画渐变底色/描边/投影。
  assert.match(ui, /export function skillArtUrl\(id\) \{[\s\S]*?sk-\$\{String\(id \|\| ''\)\.toLowerCase\(\)\}\.png/);
  assert.match(ui, /<img class="skill-art" src="\$\{escapeHtml\(skillArtUrl\(sk\.id\)\)\}"/);
  assert.doesNotMatch(ui, /btn\.style\.background = `radial-gradient/);
  assert.match(ui, /<span class="badge\$\{pointGroup \? ' point-badge' : ''\}">\$\{usesText\}<\/span>/);
  assert.match(ui, /art\.className = 'skill-desc-art';[\s\S]*?art\.src = skillArtUrl\(sk\.id\)/);
  assert.match(theme, /\.seat-skills \.skill-icon, \.my-skills \.skill-icon \{[\s\S]*?background: transparent;[\s\S]*?box-shadow: none;/);
  assert.match(theme, /\.skill-icon \.skill-art \{[\s\S]*?border-radius: 50%;/);
  assert.match(theme, /url\('\.\.\/assets\/components\/skills\/sk-uses\.png'\) center \/ 100% 100% no-repeat/);
  assert.match(styles, /\.skill-overview-art \{[\s\S]*?border-radius: 50%/);
});

test('技能查看弹窗与开局技能选择界面换成 Figma「界面/弹窗」素材和字体', () => {
  const theme = read('css/figma-theme.css');
  const styles = read('css/styles.css');
  const html = read('index.html');
  const dir = 'assets/components/popups';
  for (const f of ['popup-plate.png', 'popup-deco.png', 'popup-titlebar.png', 'popup-deco-left.png', 'popup-deco-right.png', 'popup-close.png', 'popup-fullbg.png']) {
    const b = fs.readFileSync(path.join(ROOT, dir, f));
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', f);
    assert.ok(b.length > 500, f + ' 素材过小');
  }
  // 弹窗三层底板 + 全屏背景 + 关闭图标都来自 Figma 干净节点
  assert.match(theme, /\.skill-modal-card, \.skill-pick-panel, \.skill-confirm-box \{[\s\S]*?popup-titlebar\.png[\s\S]*?popup-deco\.png[\s\S]*?popup-plate\.png/);
  assert.match(theme, /\.skill-pick-screen \{[\s\S]*?background: none;/);
  assert.match(theme, /#btn-skill-desc-close \{[\s\S]*?popup-close\.png/);
  assert.match(theme, /\.skill-modal-title::before, \.skill-pick-panel h2::before \{[\s\S]*?popup-deco-left\.png/);
  // Figma 稿字体名，标题/正文分开，未装字体时回退系统黑体
  assert.match(styles, /--font-popup-title: "FZZhengHeiS-EB-GB"/);
  assert.match(styles, /--font-popup-text: "FZLanTingHeiS-DB1-GBK"/);
  assert.match(theme, /\.skill-modal-title, \.skill-pick-panel h2 \{[\s\S]*?font-family: var\(--font-popup-title\)/);
  assert.match(theme, /\.skill-offer-card \{[\s\S]*?font-family: var\(--font-popup-text\)/);
  // 可配置文字仍是实时 DOM，没有把带烘焙文字的整组件接进来
  assert.match(html, /<div class="skill-modal-title" id="skill-desc-title"><\/div>/);
  assert.match(html, /<h2>选择技能组<\/h2>/);
  assert.doesNotMatch(theme, /popup-l1-notab\.png|popup-title\.png|p-btn1\.png/);
});

test('本轮七个规则/交互修复的关键实现都存在', () => {
  const ui = read('js/ui.js'), game = read('js/game.js'), rules = read('js/rules.js'), main = read('js/main.js');
  // 1. 连对只能是三连对；6. 级牌三带二按主牌强度比较
  assert.match(rules, /if \(n === 6\) \{[\s\S]*?tryConsecutivePairs/);
  assert.match(rules, /连对只能是三连对/);
  assert.match(rules, /type === COMBO\.SINGLE \|\| type === COMBO\.PAIR \|\| type === COMBO\.TRIPLE \|\| type === COMBO\.FULLHOUSE/);
  // 2. 进贡/还贡只让相关玩家选牌与操作
  assert.match(ui, /export function isMyTributeStep\(state\)/);
  assert.match(ui, /等待其他玩家进贡/);
  assert.match(ui, /if \(!isMyTributeStep\(state\)\) return false/);
  assert.match(main, /!isMyTributeStep\(state\)/);
  // 3. turnDeadline 广播给四家，当前回合那家 HUD 实时显示倒计时
  assert.match(game, /turnDeadline 必须广播给所有客户端/);
  assert.match(main, /renderTurnTimers\(state, seconds\)/);
  assert.match(ui, /export function renderTurnTimers\(state, seconds\)/);
  assert.match(read('index.html'), /class="hud-timer hidden"/);
  // 4. 接风给对家；7. 技能弃牌算名次
  assert.match(game, /const partner = \(lastPlayer \+ 2\) % 4/);
  assert.match(game, /接风出牌/);
  assert.match(game, /技能弃牌/);
  assert.match(game, /except when the actor just finished/);
  // 5. 点桌面空白取消选择
  assert.match(ui, /\$\('#screen-table'\)\?\.addEventListener\('click'/);
  assert.match(ui, /const clearAll = \(\) => \{/);
});

test('技能选择界面放大、约战广场三列房间卡片与图4工具栏就位', () => {
  const theme = read('css/figma-theme.css');
  const html = read('index.html');
  const ui = read('js/ui.js');
  // 宽扁浮层：1240×286，卡片 586×170，文字同步缩小
  assert.match(theme, /\.skill-pick-panel \{[\s\S]*?width: calc\(1240 \* var\(--s\)\)[\s\S]*?max-height: calc\(380 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-pick-panel h2 \{[\s\S]*?font-size: calc\(40 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-offer-card \{[\s\S]*?width: calc\(385 \* var\(--s\)\)[\s\S]*?min-height: calc\(170 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-offer-card \.gname \{ font-size: calc\(22 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-offer-card \.sk-line \{[\s\S]*?font-size: calc\(16 \* var\(--s\)\)/);
  // 图3：左侧模式页签含「技能」，卡片网格固定 3 列，标题栏/详情按钮
  assert.match(html, /<button class="lobby-tab active">技能<\/button>/);
  assert.match(html, /<button class="lobby-tab" disabled title="Demo 技能掼蛋">转蛋<\/button>/);
  assert.match(html, /私人房仅供娱乐,请勿做他用/);
  assert.match(theme, /\.room-grid \{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(theme, /\.room-card-detail \{/);
  assert.match(ui, /class="room-card-title"/);
  assert.match(ui, /class="room-card-detail"/);
  // 图2「位置不对」根因：卡片信息不再与桌布 #room-info 同名被绝对定位拉走
  assert.match(ui, /class="room-card-info"/);
  assert.doesNotMatch(ui, /card\.innerHTML = `[\s\S]*?<div class="room-info">/);
  assert.match(theme, /\.room-card-info \.host/);
  // 图4 工具栏保持原位，按钮换 Figma 胶囊素材
  assert.match(html, /id="btn-create"/);
  assert.match(html, /id="btn-join"/);
  assert.match(theme, /#btn-create, #btn-join \{[\s\S]*?btn-yellow\.png/);
  assert.match(theme, /#btn-join \{[\s\S]*?btn-blue\.png/);
  assert.match(theme, /\.room-join \{[\s\S]*?btn-yellow\.png/);
});

test('四家回合倒计时用小鸡计时器 UI 且位置落在参考稿标注区域', () => {
  const theme = read('css/figma-theme.css'), html = read('index.html'), ui = read('js/ui.js');
  assert.match(theme, /\.hud-timer \{[\s\S]*?timer-real\.png/);
  // 队友计时器移到队友名称框右侧（名称框 662,23,86,72），不再压中央提示
  assert.match(theme, /\.hud-timer\[data-timer-pos="top"\] \{ left: calc\(756 \* var\(--s\)\); top: calc\(19 \* var\(--s\)\); \}/);
  assert.match(theme, /\.hud-timer\[data-timer-pos="left"\] \{ left: calc\(127 \* var\(--s\)\); top: calc\(215 \* var\(--s\)\); \}/);
  assert.match(theme, /\.hud-timer\[data-timer-pos="right"\] \{ left: calc\(1086 \* var\(--s\)\); top: calc\(215 \* var\(--s\)\); \}/);
  for (const pos of ['top', 'left', 'right']) assert.match(html, new RegExp('data-timer-pos="' + pos + '"'));
  assert.match(ui, /const OFFSET = \{ bottom: 0, right: 1, top: 2, left: 3 \}/);
  assert.match(ui, /seat === active && seat !== state\.localSeat/);
});

test('先发牌再选技能，牌桌上方用宽扁浮层边看边选', () => {
  const game = read('js/game.js'), main = read('js/main.js'), theme = read('css/figma-theme.css'), ui = read('js/ui.js');
  // 发牌拆成独立步骤：startMatch 先发牌再进技能选择，finishSkillPickAndDeal 不再发牌
  assert.match(game, /export function dealHandForMatch\(state\)/);
  assert.match(game, /export function startMatch[\s\S]*?let s = dealHandForMatch\(state\);[\s\S]*?s = beginSkillPick\(s\)/);
  assert.match(game, /export function finishSkillPickAndDeal[\s\S]*?return beginHandPlay\(s, \{ withTribute \}\);\s*\}/);
  assert.match(html, /每人从3组中选1组 · 已发牌，四人都选完后开始对局/);
  // 牌桌常显 + 选择浮层，理牌按钮不失效
  assert.match(main, /renderTable\(state, ui\);[\s\S]{0,260}?syncArrangeButton\(\);[\s\S]{0,160}?renderSkillPick\(state, ui\);/);
  assert.match(ui, /export function renderSkillPick\(state, ui\) \{[\s\S]{0,120}?不再切全屏/);
  assert.doesNotMatch(ui, /export function renderSkillPick[\s\S]{0,120}?showScreen\('skill-pick'\)/);
  assert.match(theme, /\.skill-pick-screen \{[\s\S]*?pointer-events: none;/);
  assert.match(theme, /\.skill-pick-panel \{[\s\S]*?width: calc\(1240 \* var\(--s\)\)[\s\S]*?max-height: calc\(380 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-offer-card \{[\s\S]*?width: calc\(385 \* var\(--s\)\)[\s\S]*?min-height: calc\(170 \* var\(--s\)\)/);
  // 弹窗顶边贴页面最顶部；闹钟换成小鸡计时器并放到弹窗下方居中空白带
  assert.match(theme, /\.skill-pick-panel \{[\s\S]*?top: 0; left: 50%;/);
  assert.match(theme, /top: calc\(390 \* var\(--s\)\);[\s\S]{0,320}?timer-real\.png/);
  // 三选一、状态文案回到三张卡下方中间、选技能时隐藏出牌按钮
  assert.match(read('js/skills/catalog.js'), /shuffleIds\(picked, rng\)\.slice\(0, 3\)/);
  assert.match(theme, /width: calc\(385 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-pick-status \{[\s\S]*?text-align: center; white-space: nowrap;/);
  assert.doesNotMatch(theme, /\.skill-pick-status \{[\s\S]{0,160}?position: absolute/);
  // 标题(2..54) / 副标题(56..76) / 独立滚动内容区(80..) 互不重叠；长描述时面板自适应
  assert.match(theme, /padding: calc\(80 \* var\(--s\)\) calc\(24 \* var\(--s\)\) calc\(16 \* var\(--s\)\)/);
  assert.match(html, /<div class="skill-pick-scroll">/);
  assert.match(theme, /\.skill-pick-scroll \{[\s\S]*?overflow-y: auto/);
  assert.match(theme, /\.skill-offer-card \{[\s\S]*?height: auto;/);
  assert.match(uiSrc, /\$\('#btn-play'\)\.classList\.toggle\('hidden', state\.phase !== PHASE\.PLAY \|\| !isMine\)/);
  // 按住查看按钮、5 秒预览、预览顺延都已撤掉，计时回到 30 秒
  assert.doesNotMatch(html, /btn-hold-table/);
  assert.doesNotMatch(main, /setPeekTable|SKILL_PICK_INTRO_MS|PICK_PREVIEW_SECONDS/);
  assert.doesNotMatch(theme, /skill-pick-peek|intro-preview|peek-only/);
  assert.match(read('js/skills/engine.js'), /s\.skills\.pickDeadline = Date\.now\(\) \+ PICK_SECONDS \* 1000;/);
  assert.match(ui, /if \(state\.phase === PHASE\.SKILL_PICK\) \{ box\.classList\.remove\('show'\); return; \}/);
  // 选技能时点一键理/恢复会调 renderTable→showScreen('table')，浮层不能带 .screen
  // 而被一起隐藏；可见性由 refresh 按阶段统一纠正，离开 SKILL_PICK 自动收起。
  assert.match(html, /<section id="screen-skill-pick" class="skill-pick-screen hidden">/);
  assert.doesNotMatch(html, /id="screen-skill-pick" class="screen /);
  assert.match(main, /\$\('#screen-skill-pick'\)\?\.classList\.toggle\('hidden', state\.phase !== PHASE\.SKILL_PICK\)/);
  assert.match(main, /function refreshLobby\(\) \{[\s\S]{0,120}?\$\('#screen-skill-pick'\)\?\.classList\.add\('hidden'\)/);
});

test('大厅「详情」右方有玩法教学入口，icon + 实时文字与弹窗', () => {
  const theme = read('css/figma-theme.css'), main = read('js/main.js');
  assert.match(html, /<button class="lobby-tutorial" id="btn-tutorial"/);
  assert.match(html, /assets\/components\/icon-tutorial\.png/);
  assert.match(html, /<span>玩法教学<\/span>/);
  assert.match(html, /id="tutorial-panel" class="skill-modal hidden"/);
  assert.match(html, /id="btn-tutorial-close"/);
  assert.match(main, /\$\('#btn-tutorial'\)\?\.addEventListener\('click'/);
  assert.match(main, /\$\('#btn-tutorial-close'\)\?\.addEventListener\('click'/);
  assert.match(theme, /\.lobby-tutorial \{[\s\S]*?display: inline-flex/);
  assert.match(theme, /\.tutorial-card \{[\s\S]*?popup-plate\.png/);
  assert.match(theme, /\.tutorial-body \{[\s\S]*?overflow-y: auto/);
  // 教学 icon 为 Figma 598:5561 导出的透明 PNG
  const b = fs.readFileSync(path.join(ROOT, 'assets/components/icon-tutorial.png'));
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(b[25], 6, '必须是 RGBA');
});

test('底部同花顺花色标记是可点功能，按检测结果亮起或置灰', () => {
  const ui = read('js/ui.js'), main = read('js/main.js'), theme = read('css/figma-theme.css');
  assert.match(html, /id="sf-legend"/);
  for (const s of ['S', 'H', 'C', 'D']) assert.match(html, new RegExp('data-suit="' + s + '"'));
  assert.match(read('js/sf-legend.js'), /export function findStraightFlushGroups/);
  assert.match(ui, /export function renderSfLegend/);
  assert.match(ui, /renderSfLegend\(state, ui\);/);
  assert.match(ui, /btn\.classList\.toggle\('off', !count\)/);
  assert.match(main, /\$\('#sf-legend'\)\?\.addEventListener\('click'/);
  assert.match(main, /ui\.sfCycle\.index = \(ui\.sfCycle\.index \+ 1\) % groups\.length/);
  assert.match(theme, /\.sf-suit\.off \{[\s\S]*?filter: grayscale\(1\)/);
});

test('主提示框消息变化时淡入、2 秒后淡出，进贡阶段保持常驻', () => {
  const ui = read('js/ui.js'), theme = read('css/figma-theme.css');
  assert.match(ui, /function flashCenterPrompt\(state\)/);
  assert.match(ui, /flashCenterPrompt\(state\);/);
  // 同一条消息不重复重启淡入，淡入后 2000ms 移除 show 触发淡出
  assert.match(ui, /if \(text === centerPromptText\) return/);
  assert.match(ui, /centerPromptTimer = setTimeout\(\(\) => \{[\s\S]*?box\.classList\.remove\('show'\)[\s\S]*?\}, 2000\)/);
  assert.match(ui, /const tributePhase = state\.phase === PHASE\.TRIBUTE \|\| state\.phase === PHASE\.RETURN_TRIBUTE/);
  // 退出进贡阶段不能把常驻状态带出来
  assert.match(ui, /if \(centerPromptPinned\) \{ centerPromptPinned = false; centerPromptText = null; \}/);
  assert.match(theme, /opacity: 0;\s*visibility: hidden;\s*transition: opacity \.35s ease, visibility 0s linear \.35s;/);
  assert.match(theme, /\.center-prompt\.show \{\s*opacity: 1;\s*visibility: visible;\s*transition: opacity \.35s ease;\s*\}/);
});

test('技能查看与本局技能组弹窗：固定头部、独立滚动内容区、正文放大', () => {
  const theme = read('css/figma-theme.css');
  const html = read('index.html');
  assert.match(theme, /\.skill-modal-card \{[\s\S]*?width: calc\(980 \* var\(--s\)\)[\s\S]*?display: flex; flex-direction: column;[\s\S]*?overflow: hidden;/);
  assert.match(theme, /\.skill-modal-title \{[\s\S]*?flex: 0 0 auto;[\s\S]*?align-self: center;/);
  assert.match(theme, /\.skill-modal-scroll \{[\s\S]*?flex: 1 1 auto; min-height: 0;[\s\S]*?overflow-y: auto;[\s\S]*?scrollbar-width: none;/);
  assert.match(theme, /\.skill-modal-scroll::-webkit-scrollbar \{ display: none; \}/);
  assert.match(html, /<div class="skill-modal-scroll">/);
  assert.match(theme, /\.skill-modal-title \{[\s\S]*?font-size: calc\(42 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-modal-title::before \{ width: calc\(62 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-modal-body \{ font-size: calc\(22 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-modal-meta \{ font-size: calc\(19 \* var\(--s\)\)/);
  // 弹窗高度随条目数量自适应，不再固定 640 设计像素留一大片空白
  assert.match(theme, /\.skill-modal-card \{[\s\S]*?height: auto;[\s\S]*?min-height: calc\(240 \* var\(--s\)\)[\s\S]*?max-height: calc\(640 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-desc-group h3 \{[\s\S]*?font-size: calc\(26 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-desc-overview \.skill-desc-text \{ font-size: calc\(20 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-desc-art \{[\s\S]*?width: calc\(84 \* var\(--s\)\)/);
});

test('查看技能组：逐条「图标 + 描述 + 剩余次数」自适应排版', () => {
  const ui = read('js/ui.js');
  const theme = read('css/figma-theme.css');
  // 标题带名字与关系；每条技能单独成项，描述与次数都是实时 DOM 文本
  assert.match(ui, /function skillDescHeading[\s\S]*?seatName\(state, seat\)[\s\S]*?inst\?\.groupName/);
  assert.match(ui, /function buildSkillDescItem[\s\S]*?skillArtUrl\(sk\.id\)[\s\S]*?text\.textContent = sk\.text[\s\S]*?meta\.textContent = skillMeta\(state, seat, sk\)/);
  assert.match(ui, /body\.className = 'skill-modal-body skill-desc-list'/);
  assert.match(ui, /body\.appendChild\(buildSkillDescItem\(state, seat, sk, sk\.id === skillId\)\)/);
  assert.match(ui, /\$\('#skill-desc-meta'\)\.textContent = ''/);
  assert.match(theme, /\.skill-desc-item \{[\s\S]*?display: flex; align-items: center;[\s\S]*?gap: calc\(22 \* var\(--s\)\)/);
  // 被点的技能不再套色块，只用淡蓝细分割线分隔
  assert.match(theme, /\.skill-desc-item \{[\s\S]*?border-bottom: calc\(1 \* var\(--s\)\) solid rgba\(60,110,190,\.18\)/);
  assert.match(theme, /\.skill-desc-item\.current \{ background: none; \}/);
  assert.doesNotMatch(theme, /\.skill-desc-item\.current \{ background: rgba/);
  assert.match(theme, /\.skill-desc-text \{[\s\S]*?color: #20395f/);
  assert.match(theme, /\.skill-desc-meta \{[\s\S]*?color: #1d63b8/);
});

test('局内技能使用界面：描述/使用/按钮三区域自适应不重叠、按钮放大、取消用蓝色按钮', () => {
  const theme = read('css/figma-theme.css');
  const ui = read('js/ui.js');
  // 标题回到文档流，长标题换行时弹窗跟着增高，不再绝对定位压住卡牌区
  assert.match(theme, /\.skill-confirm-box \{[\s\S]*?max-height: 88vh;[\s\S]*?gap: calc\(16 \* var\(--s\)\)/);
  // 描述区是固定高度带（交互稿红框），自带底色/下边线，与下方使用区明确分开
  assert.match(theme, /\.skill-confirm-title \{[\s\S]*?flex: 0 0 calc\(78 \* var\(--s\)\);[\s\S]*?overflow: hidden;[\s\S]*?font-size: calc\(36 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-confirm-title\.long \{ font-size: calc\(30 \* var\(--s\)\); \}/);
  assert.match(theme, /\.skill-confirm-title\.xlong \{ font-size: calc\(25 \* var\(--s\)\)/);
  // 描述区用和技能查看弹窗标题区同款的 Figma 标题条，不再自绘 CSS 渐变
  assert.match(theme, /\.skill-confirm-title \{[\s\S]*?popup-titlebar\.png'\) center \/ 100% 100% no-repeat/);
  assert.doesNotMatch(theme, /\.skill-confirm-title \{[\s\S]{0,500}?linear-gradient/);
  assert.match(ui, /title\.classList\.toggle\('long', titleText\.length > 22/);
  assert.doesNotMatch(theme, /\.skill-confirm-title \{[\s\S]{0,220}?position: absolute/);
  // 使用区独立滚动、选中卡不位移、tiny 卡文字不溢出
  assert.match(theme, /\.skill-confirm-body \{[\s\S]*?max-height: calc\(300 \* var\(--s\)\)[\s\S]*?overflow-y: auto/);
  assert.match(theme, /\.skill-confirm-body \.card\.selected, \.skill-confirm-body \.card\.tiny\.selected \{ transform: none; \}/);
  assert.match(theme, /\.skill-confirm-body \.card\.tiny \.rank \{ font-size: calc\(11 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-confirm-seats \{[\s\S]*?gap: calc\(18 \* var\(--s\)\)/);
  assert.match(ui, /row\.className = 'skill-confirm-seats'/);
  assert.match(theme, /\.skill-confirm-body \.seat-chip \{[\s\S]*?min-width: calc\(140 \* var\(--s\)\); min-height: calc\(56 \* var\(--s\)\)[\s\S]*?font-size: calc\(24 \* var\(--s\)\)/);
  assert.match(theme, /\.skill-confirm-actions \{[\s\S]*?min-height: calc\(96 \* var\(--s\)\)/);
  assert.match(theme, /#btn-skill-cancel \{[\s\S]*?url\('\.\.\/assets\/btn-blue\.png'\)[\s\S]*?color: #fff/);
  assert.match(theme, /#btn-skill-ok \{[\s\S]*?url\('\.\.\/assets\/btn-yellow\.png'\)/);
});

test('技能选择标题贴弹窗最顶部，粗黑体描边艺术字已换回', () => {
  const theme = read('css/figma-theme.css');
  assert.match(theme, /\.skill-pick-panel h2 \{[\s\S]*?position: absolute;[\s\S]*?top: calc\(2 \* var\(--s\)\); left: 50%;[\s\S]*?font-size: calc\(40 \* var\(--s\)\)/);
  assert.doesNotMatch(theme, /-webkit-text-stroke/);
  assert.doesNotMatch(theme, /"DengXian"/);
});

test('大厅顶栏居中/详情柔和色、队伍计分、结算胜负图与动态得分', () => {
  const theme = read('css/figma-theme.css'), styles = read('css/styles.css');
  const game = read('js/game.js'), ui = read('js/ui.js'), html = read('index.html');
  assert.match(theme, /\.lobby-header-actions \{ align-items: center; align-self: stretch; \}/);
  assert.match(theme, /\.room-card-detail \{[\s\S]*?background: rgba\(255,255,255,\.32\); color: #1c3f8f/);
  // 只有头游一队得分：双上3 / 头三2 / 头末1，同队同分
  assert.match(game, /export const RANK_SCORE = \[3, 2, 1\]/);
  assert.match(game, /const gain = partnerIdx === 1 \? 3 : partnerIdx === 2 \? 2 : 1/);
  assert.match(game, /for \(let seat = 0; seat < 4; seat\+\+\) if \(teamOf\(seat\) === team\) points\[seat\] = gain/);
  // 结算：Figma「好友房小结算」分层合成板（菱形/小鸡/绸缎艺术字/星/干净六边形条）
  // + 实时 DOM 得分；不带名次信息、不带结算页解散按钮、不用自制 CSS 艺术字。
  const settleHtml = html.slice(html.indexOf('id="settle-overlay"'), html.indexOf('</section>', html.indexOf('id="settle-overlay"')));
  assert.match(settleHtml, /id="settle-hero"/);
  assert.match(settleHtml, /class="settle-plate" id="settle-plate" src=""/);
  assert.match(settleHtml, /class="settle-score" id="settle-hero-score"/);
  assert.match(settleHtml, /id="settle-wait"/);
  assert.match(settleHtml, /id="btn-rematch">继续/);
  assert.doesNotMatch(settleHtml, /id="settle-results"|class="settle-rows"|头游|二游|三游|末游/);
  assert.doesNotMatch(settleHtml, /id="btn-dissolve"|settle-hero-title|settle-hero-art/);
  assert.match(ui, /const won = s\.winnerTeam === teamOf\(state\.localSeat\)/);
  assert.match(ui, /hero\.classList\.toggle\('win', won\)/);
  assert.match(ui, /hero\.classList\.toggle\('lose', !won\)/);
  assert.match(ui, /plate\.src = `assets\/components\/settle\/settle-plate-\$\{won \? 'win' : 'lose'\}\.png`/);
  assert.match(ui, /score\.textContent = `\$\{who\}得\$\{s\.levelUp \|\| 0\}分`/);
  assert.match(styles, /\.settle-overlay \{[\s\S]*?table-bg-1334\.png/);
  assert.match(styles, /\.settle-hero\.lose \.settle-score \{ left: 156px; color: #2b6fd0; \}/);
  assert.match(theme, /\.settle-hero \{ width: calc\(770 \* var\(--s\)\); height: calc\(469\.5 \* var\(--s\)\); \}/);
  assert.match(theme, /\.settle-score \{[\s\S]*?font-size: calc\(34 \* var\(--s\)\)/);
  assert.doesNotMatch(styles + theme, /result-win\.png|result-lose\.png|settle-hero-title|settle-hero-art/);
  for (const f of ['settle-plate-win.png', 'settle-plate-lose.png', 'score-bar-win.png', 'score-bar-lose.png']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'assets/components/settle', f)), f);
  }
});

test('结算继续：四家全部准备才开下一把，点过继续的人按钮消失', () => {
  const game = read('js/game.js'), main = read('js/main.js');
  const server = read('server/server.js'), ui = read('js/ui.js');
  assert.match(game, /rematchReady: \[false, false, false, false\]/);
  assert.match(game, /export function markRematchReady\(state, seat\)/);
  assert.match(game, /export function allRematchReady\(state\)/);
  assert.match(game, /s\.rematchReady = \[false, false, false, false\]/);
  // 服务端：rematch 只登记准备，AI 自动准备，四家齐才 rematchSameRoom
  assert.match(server, /if \(msg\.type === 'rematch'\)[\s\S]*?markRematchReady\(room\.state, seat\)[\s\S]*?room\.state\.seats\[i\]\?\.isAI[\s\S]*?allRematchReady\(room\.state\)/);
  // 单机：点后先登记自己，AI 依次准备，全齐才开
  assert.match(main, /setState\(markRematchReady\(state, state\.localSeat\)\)/);
  assert.match(main, /if \(!allRematchReady\(state\)\) return;[\s\S]*?setState\(rematchSameRoom\(state\)\)/);
  // UI：自己 ready 后隐藏按钮并显示已准备人数
  assert.match(ui, /\$\('#btn-rematch'\)\?\.classList\.toggle\('hidden', mine\)/);
  assert.match(ui, /已准备，等待其他玩家继续…/);
});

test('积累点数的技能组右上角角标初始 0、随点数实时变化', () => {
  const ui = read('js/ui.js');
  assert.match(ui, /const pointGroup = inst\.groupId === 'G01' \|\| inst\.groupId === 'G02'/);
  assert.match(ui, /const points = state\.skills\?\.points\?\.\[seat\] \?\? 0/);
  assert.match(ui, /const usesText = pointGroup \? String\(points\)/);
  assert.match(ui, /class="badge\$\{pointGroup \? ' point-badge' : ''\}"/);
  assert.match(ui, /pointGroup \? ` · 当前点数\$\{points\}`/);
});

test('过A总结算：Figma 分层素材 + 头游/胜局统计 + 第1~4名排序 + 两个按钮', () => {
  const html = read('index.html'), ui = read('js/ui.js'), game = read('js/game.js');
  const main = read('js/main.js'), server = read('server/server.js'), net = read('js/network.js');
  const theme = read('css/figma-theme.css'), styles = read('css/styles.css');
  assert.match(html, /id="final-overlay" class="final-overlay hidden"/);
  assert.match(html, /id="btn-final-back"/);
  assert.match(html, /id="btn-final-again"/);
  assert.match(html, /id="final-cards"/);
  assert.match(html, /class="final-title" src="assets\/components\/final\/final-title\.png"/);
  assert.match(styles, /\.final-overlay \{[\s\S]*?final-bg\.png/);
  for (const f of ['final-bg.png','final-title.png','rank-card.png','rank-1.png','rank-2.png','rank-3.png','rank-4.png','btn-again.png','btn-back.png','icon-fen.png']) {
    assert.ok(fs.existsSync(path.join(ROOT,'assets/components/final',f)), f);
  }
  // 统计与排序都来自权威状态，文字全部实时 DOM
  assert.match(game, /headWins: \[0, 0, 0, 0\]/);
  assert.match(game, /handWins: \[0, 0, 0, 0\]/);
  assert.match(game, /s\.headWins\[head\] = \(s\.headWins\[head\] \|\| 0\) \+ 1/);
  assert.match(game, /s\.handWins\[seat\] = \(s\.handWins\[seat\] \|\| 0\) \+ 1/);
  assert.match(game, /export function finalRanking\(state\)/);
  assert.match(ui, /function renderFinalSettlement\(state\)/);
  assert.match(ui, /finalRanking\(state\)\.forEach/);
  assert.match(ui, /头游:\$\{state\.headWins\?\.\[seat\] \|\| 0\}/);
  assert.match(ui, /胜局:\$\{state\.handWins\?\.\[seat\] \|\| 0\}/);
  assert.match(ui, /rank-\$\{idx \+ 1\}\.png/);
  assert.match(ui, /const isFinal = state\.phase === PHASE\.SETTLE && !!state\.settlement\?\.matchOver/);
  assert.match(theme, /\.final-cards \{ gap: calc\(36 \* var\(--s\)\)/);
  // 「再来一局」整局从头开始；「返回」退出房间
  assert.match(main, /\$\('#btn-final-again'\)\.onclick/);
  assert.match(main, /setState\(rematchSameRoom\(state\)\)[\s\S]{0,300}?btn-final-back|btn-final-again'\)\.onclick = \(\) => \{[\s\S]*?net\.newMatch\(\)/);
  assert.match(main, /\$\('#btn-final-back'\)\.onclick[\s\S]*?net\.leaveRoom\(\)/);
  assert.match(net, /newMatch\(\) \{[\s\S]*?type: 'new_match'/);
  assert.match(server, /if \(msg\.type === 'new_match'\)[\s\S]*?rematchSameRoom\(room\.state\)/);
});
