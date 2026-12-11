/**
 * DOM rendering for lobby, room, table, settlement.
 */

import {
  SUIT_SYMBOL, SUIT_COLOR, displayRank, isWild, isLevelCard,
  isLegalTributeCard, isLegalReturnTributeCard,
} from './cards.js';
import { levelView, seatName, teamOf, PHASE, finalRanking } from './game.js';
import { findStraightFlushGroups, SF_SUITS } from './sf-legend.js';
import { getGroup } from './skills/catalog.js';
import { skillEligible } from './skills/engine.js';
import {activeUsedThisTurn} from './skills/turn-limit.js';

export function $(sel, root = document) { return root.querySelector(sel); }
export function $all(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function showScreen(name) {
  $all('.screen').forEach((el) => el.classList.add('hidden'));
  const el = $(`#screen-${name}`);
  if (el) el.classList.remove('hidden');
}

export function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2000);
}

/** Real card art from assets/cards (基础牌面): 13 ranks x 4 suits + 2 jokers. */
export function cardFaceUrl(card) {
  if (card.suit === 'BJ') return 'assets/cards/BJ.png';
  if (card.suit === 'SJ') return 'assets/cards/SJ.png';
  return `assets/cards/${card.rank}-${card.suit}.png`;
}

export function renderCard(card, {
  tiny = false, selectable = false, selected = false, disabled = false, levelRank = '2',
} = {}) {
  const el = document.createElement('div');
  el.className = 'card';
  if (tiny) el.classList.add('tiny');
  if (selected) el.classList.add('selected');
  if (disabled) el.classList.add('disabled');
  if (card.hidden) {
    el.classList.add('back');
    return el;
  }
  if (card.suit === 'BJ' || card.suit === 'SJ') {
    el.classList.add('joker', 'red');
    el.innerHTML = `<div class="rank">${card.suit === 'BJ' ? '大' : '小'}</div><div class="suit">王</div>`;
  } else {
    const color = SUIT_COLOR[card.suit];
    el.classList.add(color);
    if (isWild(card, levelRank)) el.classList.add('wild');
    el.innerHTML = `<div class="rank">${displayRank(card)}</div><div class="suit">${SUIT_SYMBOL[card.suit]}</div>`;
    if (isLevelCard(card, levelRank)) {
      // Figma 1008:41655「级牌角标」: clean green corner plate + live 级 text.
      // Wild level cards get the orange 逢人配 group badge instead of a 配 pill.
      el.innerHTML += `<span class="level-mark">级</span>`;
    }
  }
  el.dataset.id = card.id;
  if (selectable && !disabled) el.dataset.selectable = '1';
  if (disabled) el.dataset.disabled = '1';
  // The CSS-drawn face above stays in the DOM as a fallback: if the art is
  // missing, dropping `photo` brings the original rank/suit back instantly.
  el.classList.add('photo');
  const face = document.createElement('img');
  face.className = 'card-face';
  face.src = cardFaceUrl(card);
  face.alt = card.suit === 'BJ' ? '大王' : card.suit === 'SJ' ? '小王'
    : `${SUIT_SYMBOL[card.suit]}${displayRank(card)}`;
  face.draggable = false;
  face.onerror = () => el.classList.remove('photo');
  el.appendChild(face);
  return el;
}

export function renderLobby(rooms, { connected }) {
  const grid = $('#room-grid');
  grid.innerHTML = '';
  if (!rooms.length) {
    grid.innerHTML = `<div style="opacity:0.7;padding:24px">暂无房间，创建一个开始吧</div>`;
  }
  for (const r of rooms) {
    const card = document.createElement('div');
    card.className = 'room-card';
    card.innerHTML = `
      <div class="room-card-head">
        <span class="room-card-title">房间 技能 · 过${escapeHtml(r.goal || 'A')}</span>
        <button class="room-card-detail" type="button" title="详情">详情</button>
        <span class="room-card-count">${r.count}/4</span>
      </div>
      <div class="room-card-body">
        <div class="room-avatar"><img src="assets/components/avatar-common.png" alt="" /></div>
        <div class="room-card-info">
          <div class="host">${escapeHtml(r.hostName || '房主')}</div>
          <div class="rid">房间号: ${escapeHtml(r.id)}</div>
        </div>
        <button class="btn btn-primary room-join" data-join="${escapeHtml(r.id)}">加入</button>
      </div>`;
    grid.appendChild(card);
  }
  const dot = $('#net-status');
  if (dot) {
    dot.classList.toggle('off', !connected);
    dot.title = connected ? '已连接服务器' : '单机模式 / 未连接';
  }
}

export function renderRoomWait(state) {
  showScreen('room');
  $('#room-id-display').textContent = `房间号 ${state.roomId}`;
  const row = $('#seat-row');
  row.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const p = state.seats[i];
    const slot = document.createElement('div');
    slot.className = 'seat-slot' + (p ? ' filled' : '') + (p?.isAI ? ' ai' : '');
    slot.innerHTML = p
      ? `<div class="av">${p.isAI ? 'AI' : escapeHtml(p.name[0] || '?')}</div><div>${escapeHtml(p.name)}</div><div style="font-size:0.7rem;opacity:0.7">${i === 0 ? '房主位' : `座位${i + 1}`}</div>`
      : `<div class="av">+</div><div>空位</div>`;
    row.appendChild(slot);
  }
  const filled = state.seats.filter(Boolean).length;
  // 只有房主能开始对局：非房主的「开始对局」置灰，并给出原因提示。
  const iAmHost = !!state.seats[state.localSeat]?.isHost;
  const startBtn = $('#btn-start');
  startBtn.disabled = filled < 4 || !iAmHost;
  startBtn.title = iAmHost ? (filled < 4 ? '需补满四位玩家' : '开始对局') : '仅房主可开始对局';
  startBtn.classList.toggle('not-host', !iAmHost);
  $('#btn-add-ai').disabled = filled >= 4;
}

export function renderSkillPick(state, ui) {
  // 不再切全屏：牌桌常显，本函数只刷新浮层面板内容（见 main.js refresh 的 SKILL_PICK 分支）
  const row = $('#skill-offer-row');
  row.innerHTML = '';
  const seat = state.localSeat;
  const offered = state.skills?.offered?.[seat] || [];
  const chosen = state.skills?.chosen?.[seat];
  for (const gid of offered) {
    const group = getGroup(gid);
    if (!group) continue;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'skill-offer-card' + (chosen === gid ? ' selected' : '');
    card.dataset.groupId = gid;
    card.disabled = !!chosen;
    let lines = group.skills.map((sk) =>
      `<div class="sk-line">${escapeHtml(sk.text)}</div>`).join('');
    card.innerHTML = `<div class="gname">${escapeHtml(group.name)}</div>${lines}`;
    row.appendChild(card);
  }
  const left = ui.skillPickSecondsLeft;
  const timer = $('#skill-pick-timer');
  if (timer && left != null) timer.textContent = String(left);
  const status = $('#skill-pick-status');
  if (status) {
    const done = (state.skills?.chosen || []).filter(Boolean).length;
    status.textContent = chosen
      ? `已选择，等待其他人…（${done}/4）`
      : `请点击一组技能（${done}/4 已选）`;
  }
}

/** 底部「同花顺」花色标记：手牌能组成该花色的同花顺就亮起，否则置灰。
 *  候选组合存进 ui.sfGroups，点击由 main.js 按「提示」的方式循环切换。 */
export function renderSfLegend(state, ui) {
  const host = $('#sf-legend');
  if (!host) return;
  const hand = state.hands?.[state.localSeat] || [];
  const groups = findStraightFlushGroups(hand, state.bankLevel);
  ui.sfGroups = groups;
  // 同花顺被拆掉/打出后，循环游标失效，下次点亮的另一花色从第一组开始
  if (ui.sfCycle && !groups[ui.sfCycle.suit]?.length) ui.sfCycle = null;
  for (const btn of $all('.sf-suit', host)) {
    const suit = btn.dataset.suit;
    const count = groups[suit]?.length || 0;
    btn.classList.toggle('off', !count);
    btn.disabled = !count;
    btn.title = count
      ? `${SUIT_SYMBOL[suit]} 同花顺 ${count} 组 · 点击选中（再次点击切换下一组）`
      : `${SUIT_SYMBOL[suit]} 暂无同花顺`;
    btn.setAttribute('aria-label', btn.title);
  }
}

/** 主提示框不再常驻遮挡视野：消息变化时淡入，2 秒后淡出。
 *  进贡/还贡阶段的选牌提示是必要的功能信息，这期间保持常驻。 */
let centerPromptText = null;
let centerPromptTimer = null;
let centerPromptPinned = false;
function flashCenterPrompt(state) {
  const box = $('.center-prompt');
  const msg = $('#center-msg');
  if (!box || !msg) return;
  const text = state.message || '';
  msg.textContent = text;
  // 选技能阶段按住查看牌局时，不要把「从2组中选择1组技能」弹到牌桌上
  if (state.phase === PHASE.SKILL_PICK) { box.classList.remove('show'); return; }
  const tributePhase = state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE;
  if (tributePhase) {
    // 进贡提示常驻，避免玩家看不到「只能选最大的牌」等规则。
    if (centerPromptTimer) { clearTimeout(centerPromptTimer); centerPromptTimer = null; }
    centerPromptText = text;
    centerPromptPinned = true;
    box.classList.add('show');
    return;
  }
  // 刚退出进贡阶段：强制让下一条消息重新走一遍淡入/淡出，别把常驻状态带出来。
  if (centerPromptPinned) { centerPromptPinned = false; centerPromptText = null; }
  if (text === centerPromptText) return; // 同一条消息不重复重启淡入
  centerPromptText = text;
  if (centerPromptTimer) { clearTimeout(centerPromptTimer); centerPromptTimer = null; }
  box.classList.remove('show');
  if (!text) return;
  void box.offsetWidth; // 强制重排，让淡入过渡能重新触发
  box.classList.add('show');
  centerPromptTimer = setTimeout(() => {
    box.classList.remove('show');
    centerPromptTimer = null;
  }, 2000);
}

export function renderTable(state, ui) {
  showScreen('table');
  const lv = levelView(state);
  $('#score-us').textContent = displayLevel(lv.us);
  $('#score-them').textContent = displayLevel(lv.them);
  // 顶栏「目标」是实时 DOM：过A（state.goal），不再读烘焙了「过6」的整图。
  const goalVal = $('#tb-goal-val');
  if (goalVal) goalVal.textContent = `过${state.goal || 'A'}`;

  const felt = $('#felt');
  $all('.seat', felt).forEach((el) => {
    const pos = el.dataset.pos;
    const absSeat = (state.localSeat + { bottom: 0, right: 1, top: 2, left: 3 }[pos]) % 4;
    renderSeat(el, state, absSeat, pos, ui);
  });

  renderMySkills(state, ui);
  renderSkillBanner(state, ui);
  renderSkillConfirm(state, ui);

  // Only the online host can kick everyone out mid-game (bug recovery / restart).
  const dissolveRoomBtn = $('#btn-dissolve-room');
  if (dissolveRoomBtn) {
    dissolveRoomBtn.classList.toggle('hidden', !(ui.online && state.seats[state.localSeat]?.isHost));
  }

  flashCenterPrompt(state);
  // 「1011:13941」 room info is live DOM text, not baked into the background art.
  const roomNum = $('#room-info-num');
  if (roomNum) roomNum.textContent = state.roomId || '------';

  const isMine = state.phase === PHASE.PLAY && state.currentSeat === state.localSeat;
  const blocked = !!state.skills?.prompt;
  const canPass = isMine && !!state.lastCombo && state.lastComboSeat !== state.localSeat && !blocked;
  $('#btn-play').disabled = !isMine || blocked;
  $('#btn-pass').disabled = !canPass;
  $('#btn-hint').disabled = !isMine || blocked;
  // 选技能阶段牌桌只是背景，不能露出「出牌」按钮；进贡阶段的进贡/还贡按钮在下方另行覆盖。
  $('#btn-play').classList.toggle('hidden', state.phase !== PHASE.PLAY || !isMine);
  $('#btn-pass').classList.toggle('hidden', !isMine);
  $('#btn-hint').classList.toggle('hidden', !isMine);

  const timer = $('#turn-timer');
  if (timer) {
    // 只有自己的回合才显示倒计时；别人回合连数字都清空，避免残留他人的倒计时。
    const showTimer = isMine && ui.turnSecondsLeft != null && !blocked;
    timer.classList.toggle('hidden', !showTimer);
    const num = $('#turn-timer-num');
    if (num) num.textContent = showTimer ? String(ui.turnSecondsLeft) : '';
    timer.classList.toggle('urgent', showTimer && ui.turnSecondsLeft <= 5);
  }
  renderTurnTimers(state, ui.turnSecondsLeft);
  renderSfLegend(state, ui);
  // 结算时淡化牌墙/工具栏/提示层，让中央胜负图与文案不被手牌压住
  $('#screen-table')?.classList.toggle('settling', state.phase === PHASE.SETTLE);

  const tributeHint = $('#tribute-hint');
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    // 只有「需要进贡 / 需要还贡」的玩家才显示进贡按钮与选牌提示；
    // 其他人只看到等待文案，不会误以为自己也在进还贡。
    const mine = isMyTributeStep(state);
    tributeHint.classList.remove('hidden');
    tributeHint.textContent = !mine
      ? (state.phase === PHASE.TRIBUTE ? '等待其他玩家进贡…' : '等待其他玩家还贡…')
      : (state.phase === PHASE.TRIBUTE ? '进贡：只能选最大的牌' : '还贡：只能还3–10点的牌');
    $('#btn-play').textContent = state.phase === PHASE.TRIBUTE ? '进贡' : '还贡';
    $('#btn-play').disabled = !mine;
    $('#btn-play').classList.toggle('hidden', !mine);
    $('#btn-pass').classList.add('hidden');
    $('#btn-hint').classList.add('hidden');
    timer?.classList.add('hidden');
  } else {
    tributeHint.classList.add('hidden');
    $('#btn-play').textContent = '出牌';
  }

  // 过A后走总结算页（Figma 2011:18300），普通结算走小结算胜负页。
  const isFinal = state.phase === PHASE.SETTLE && !!state.settlement?.matchOver;
  $('#final-overlay')?.classList.toggle('hidden', !isFinal);
  if (isFinal) renderFinalSettlement(state);
  const settle = $('#settle-overlay');
  if (state.phase === PHASE.SETTLE && state.settlement && !isFinal) {
    settle.classList.remove('hidden');
    renderSettlement(state);
  } else {
    settle.classList.add('hidden');
  }
}

function displayLevel(r) {
  return r === '10' ? '10' : r;
}

/** Everything put on the felt is public and visible at once; no animation holds it back. */
export function visiblePlayedCards(state, seat) {
  return state.played[seat] || [];
}

/** 四家回合倒计时：轮到谁就在参考稿标注的区域显示同款小鸡计时器。
 *  自己的回合用操作条里的中央计时器，三家 HUD 计时器全部隐藏。 */
export function renderTurnTimers(state, seconds) {
  const active = state.phase === PHASE.PLAY && !state.skills?.prompt && seconds != null
    ? state.currentSeat : -1;
  const OFFSET = { bottom: 0, right: 1, top: 2, left: 3 };
  for (const el of $all('.hud-timer')) {
    const seat = (state.localSeat + OFFSET[el.dataset.timerPos]) % 4;
    const show = seat === active && seat !== state.localSeat;
    el.classList.toggle('hidden', !show);
    el.classList.toggle('urgent', show && seconds <= 5);
    const num = el.querySelector('.hud-timer-num');
    if (num) num.textContent = show ? String(seconds) : '';
  }
}

function renderSeat(el, state, seat, pos, ui) {
  const p = state.seats[seat];
  const myTeam = teamOf(state.localSeat);
  const isOpp = teamOf(seat) !== myTeam;
  const badge = el.querySelector('.player-badge');
  badge.className = 'player-badge' + (isOpp ? ' opponent' : '') + (p?.disconnected ? ' offline' : '');
  badge.dataset.seat = String(seat); // 回合倒计时按绝对座位号定位
  // All HUD text is live DOM: no baked-in name / score / 剩7张 / 房 / 首 in the art.
  const name = seatName(state, seat);
  badge.querySelector('.hud-name').textContent = name;
  badge.querySelector('.hud-name').title = name;
  badge.querySelector('.hud-tag').textContent = seat === state.localSeat ? '自己' : isOpp ? '对手' : '队友';
  badge.querySelector('.hud-points').textContent = String(state.scoresBySeat?.[seat] ?? 0);
  // 房 only for the host, 首 only for the player who leads this hand.
  badge.querySelector('.hud-host').classList.toggle('hidden', !p?.isHost);
  badge.querySelector('.hud-first').classList.toggle('hidden', seat !== (state.firstLead ?? 0));
  // 剩X张 only when this player holds <= 10 cards; X is the live hand count.
  const count = state.hands[seat]?.length ?? 0;
  const remain = badge.querySelector('.hud-remain');
  remain.classList.toggle('hidden', count > 10 || count === 0);
  badge.querySelector('.hud-remain-num').textContent = String(count);

  const played = el.querySelector('.played-area');
  played.innerHTML = '';
  const cards = visiblePlayedCards(state, seat);
  if (state.phase === PHASE.PLAY && state.currentSeat !== seat && cards.length === 0) {
    const last = [...state.history].reverse().find((h) => h.seat === seat);
    if (last?.action === 'pass' && state.lastCombo) {
      const flag = document.createElement('div');
      flag.className = 'pass-flag';
      flag.textContent = '不出';
      played.appendChild(flag);
    }
  }
  for (const c of cards) {
    played.appendChild(renderCard(c, { tiny: true, levelRank: state.bankLevel }));
  }

  // Opponent/teammate skill icons (compact)
  const skillsHost = el.querySelector('.seat-skills');
  if (skillsHost && pos !== 'bottom') {
    renderSkillIcons(skillsHost, state, seat, ui, { compact: true });
  }

  if (pos === 'bottom') {
    renderHand(el.querySelector('.hand-groups'), state, ui);
  }
}

function renderMySkills(state, ui) {
  const host = $('#my-skills');
  if (!host) return;
  renderSkillIcons(host, state, state.localSeat, ui, { compact: false });
}

/** 生成的圆形透明技能徽章：文件名与 catalog 的 sk.id 一一对应（G01a → sk-g01a.png）。 */
export function skillArtUrl(id) {
  return `assets/components/skills/sk-${String(id || '').toLowerCase()}.png`;
}

export function renderSkillIcons(host, state, seat, ui, { compact }) {
  host.innerHTML = '';
  const inst = state.skills?.instances?.[seat];
  if (!inst?.skills?.length) return;
  // 积累点数的技能组（G01/G02）右上角显示当前点数：初始 0，每获得 1 点实时 +1；
  // 其它技能组仍显示剩余次数。点数消耗（stamp_buy）后角标同样跟着减少。
  const pointGroup = inst.groupId === 'G01' || inst.groupId === 'G02';
  const points = state.skills?.points?.[seat] ?? 0;
  inst.skills.forEach((sk, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skill-icon';
    const dead = sk.usesLeft != null && sk.usesLeft <= 0;
    if (dead) btn.classList.add('disabled');
    const usesText = pointGroup ? String(points) : (sk.usesLeft == null ? '∞' : String(sk.usesLeft));
    // 参考布局：每个技能是圆形图标 + 下方「技能N」标签；compact 也显示标签，
    // 一个技能时容器仍居中，不会贴边。图标是透明圆形 PNG，次数仍是实时文字。
    const lab = compact ? `技能${index + 1}` : sk.name;
    btn.innerHTML = `<img class="skill-art" src="${escapeHtml(skillArtUrl(sk.id))}" alt="" draggable="false"><span class="badge${pointGroup ? ' point-badge' : ''}">${usesText}</span><span class="lab">${escapeHtml(lab)}</span>`;
    btn.dataset.skillId = sk.id;
    btn.dataset.seat = String(seat);
    btn.dataset.inspectOnly = seat !== state.localSeat ? '1' : '0';
    const used = sk.type === 'active' && state.currentSeat === seat && activeUsedThisTurn(state, seat);
    btn.title = (inst.groupName || sk.name) + ' · 点击查看完整技能组' + (pointGroup ? ` · 当前点数${points}` : '') + (sk.type === 'active' ? ' · 每回合限1次' : '') + (used ? ' · 本回合已使用' : '');
    btn.setAttribute('aria-label', seatName(state, seat) + '的' + (inst.groupName || sk.name) + '：' + sk.text);
    if (used) btn.classList.add('turn-used');

    if (!dead && seat === state.localSeat && sk.type === 'active') {
      const elig = skillEligible(state, seat, sk.id);
      if (elig.ok) btn.classList.add('ready');
    }
    host.appendChild(btn);
  });
}

/** Skill broadcast stays visible this long for every seat. */
export const SKILL_BANNER_MS = 3000;

function renderSkillBanner(state, ui) {
  const el = $('#skill-banner');
  if (!el) return;
  const banners = state.skills?.banners || [];
  const last = banners[banners.length - 1];
  if (!last) {
    el.classList.add('hidden');
    return;
  }
  // New banner (any player's skill) — start a fresh 3s window for this client
  if (ui.lastBannerId !== last.id) {
    ui.lastBannerId = last.id;
    ui.bannerShownAt = Date.now();
    if (ui.bannerHideTimer) clearTimeout(ui.bannerHideTimer);
    ui.bannerHideTimer = setTimeout(() => {
      const ban = $('#skill-banner');
      if (ban && ui.lastBannerId === last.id) ban.classList.add('hidden');
    }, SKILL_BANNER_MS);
  }
  const elapsed = Date.now() - (ui.bannerShownAt || 0);
  if (elapsed >= SKILL_BANNER_MS) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  // Highlight 【skill】 — shared state so every seat sees the same broadcast
  el.innerHTML = escapeHtml(last.text).replace(
    /【([^】]+)】/g,
    '<span class="sk">【$1】</span>',
  );
}

function skillMeta(state, seat, sk) {
  const uses = sk.usesLeft == null ? '不限' : `${sk.usesLeft}/${sk.maxUses ?? sk.usesLeft}`;
  const turn = sk.type === 'active' ? ' · 每回合限1次' + (state.currentSeat === seat && activeUsedThisTurn(state, seat) ? ' · 本回合已使用' : '') : '';
  return `${sk.type === 'active' ? '主动' : '被动'} · 剩余 ${uses}${turn}`;
}
/** 弹窗标题统一为「名字（关系） · 技能组N」，与查看技能组的设计稿一致。 */
function skillDescHeading(state, seat, inst) {
  const relation = seat === state.localSeat ? '自己' : teamOf(seat) === teamOf(state.localSeat) ? '队友' : '对手';
  return `${seatName(state, seat)}（${relation}） · ${inst?.groupName || '尚未选择'}`;
}

/** 一条技能 = 圆形透明图标 + 原始描述 + 蓝色「主动/被动 · 剩余 x/y」。
 *  条目高度随文字换行自适应，弹窗本身也按条目数量伸缩，不再固定一大片空白。 */
function buildSkillDescItem(state, seat, sk, current) {
  const item = document.createElement('div');
  item.className = 'skill-desc-item' + (current ? ' current' : '');
  const art = document.createElement('img');
  art.className = 'skill-desc-art';
  art.src = skillArtUrl(sk.id);
  art.alt = '';
  const info = document.createElement('div');
  info.className = 'skill-desc-info';
  const text = document.createElement('p');
  text.className = 'skill-desc-text';
  text.textContent = sk.text;
  const meta = document.createElement('p');
  meta.className = 'skill-desc-meta';
  meta.textContent = skillMeta(state, seat, sk);
  info.appendChild(text);
  info.appendChild(meta);
  item.appendChild(art);
  item.appendChild(info);
  return item;
}

/** Every seat exposes its chosen group; looking never dispatches a skill action. */
export function showSkillDesc(state, seat, skillId) {
  const inst = state.skills?.instances?.[seat];
  if (!inst?.skills?.some(sk => sk.id === skillId)) return;
  const panel = $('#skill-desc-panel');
  $('#skill-desc-title').textContent = skillDescHeading(state, seat, inst);
  const body = $('#skill-desc-body');
  body.innerHTML = '';
  body.className = 'skill-modal-body skill-desc-list';
  for (const sk of inst.skills) body.appendChild(buildSkillDescItem(state, seat, sk, sk.id === skillId));
  // 次数已随每条技能显示，不再把四家的次数挤成一行说明。
  $('#skill-desc-meta').textContent = '';
  panel.classList.remove('hidden');
}
/** Always-visible entry also works on small screens where left/right seats are hidden. */
export function showAllSkillGroups(state) {
  $('#skill-desc-title').textContent = '本局技能组';
  const body = $('#skill-desc-body');
  body.innerHTML = '';
  body.className = 'skill-modal-body skill-desc-list skill-desc-overview';
  for (let seat = 0; seat < 4; seat++) {
    const inst = state.skills?.instances?.[seat];
    const section = document.createElement('section');
    section.className = 'skill-desc-group';
    const title = document.createElement('h3');
    title.textContent = skillDescHeading(state, seat, inst);
    section.appendChild(title);
    for (const sk of inst?.skills || []) section.appendChild(buildSkillDescItem(state, seat, sk, false));
    body.appendChild(section);
  }
  $('#skill-desc-meta').textContent = '仅查看，不会发动技能；主动技能每回合限1次，原有每局次数上限不变。';
  $('#skill-desc-panel').classList.remove('hidden');
}

export function hideSkillDesc() {
  $('#skill-desc-panel')?.classList.add('hidden');
}

function renderSkillConfirm(state, ui) {
  const panel = $('#skill-confirm-panel');
  const prompt = state.skills?.prompt;
  if (!prompt || prompt.seat !== state.localSeat) {
    panel?.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  $('#btn-skill-cancel').classList.toggle('hidden', prompt.cancelable === false);
  const title = $('#skill-confirm-title');
  const titleText = prompt.title || `【${prompt.skillName || '技能'}】`;
  title.textContent = titleText;
  // 描述区是固定高度带：长描述自动缩字号，保证不会溢出红框压到使用区。
  title.classList.toggle('long', titleText.length > 22 && titleText.length <= 32);
  title.classList.toggle('xlong', titleText.length > 32);
  const body = $('#skill-confirm-body');
  body.innerHTML = '';

  const draft = ui.skillDraft || {};

  if (prompt.kind === 'stamp_buy') {
    for (const opt of prompt.options || []) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'opt-chip' + (draft.option === opt.id ? ' selected' : '');
      chip.textContent = `${opt.label}（${opt.cost}点）`;
      chip.dataset.option = opt.id;
      body.appendChild(chip);
    }
  } else if (prompt.kind === 'steal_from_straight' || prompt.kind === 'seize_pass') {
    const cards = prompt.cards || [];
    const selected = new Set(draft.cardIds || (draft.cardId ? [draft.cardId] : []));
    for (const c of cards) {
      const el = renderCard(c, {
        selectable: true,
        selected: selected.has(c.id),
        levelRank: state.bankLevel,
      });
      el.dataset.promptCard = c.id;
      body.appendChild(el);
    }
  } else if (prompt.kind === 'bomb_discard' || prompt.kind === 'force_a2345' || prompt.kind === 'opening_gift' || prompt.kind === 'cede_lead') {
    const hand = ['force_a2345', 'cede_lead'].includes(prompt.kind) ? (prompt.cards || []) : (state.hands[state.localSeat] || []);
    const selected = new Set(draft.cardIds || (draft.cardId ? [draft.cardId] : []));
    for (const c of hand) {
      const el = renderCard(c, {
        selectable: prompt.kind !== 'cede_lead',
        selected: prompt.kind === 'cede_lead' || selected.has(c.id),
        levelRank: state.bankLevel,
        tiny: true,
      });
      if (prompt.kind !== 'cede_lead') el.dataset.promptCard = c.id;
      body.appendChild(el);
    }
    if (prompt.kind === 'opening_gift' || prompt.kind === 'cede_lead') {
      const row = document.createElement('div');
      row.className = 'skill-confirm-seats';
      for (let i = 0; i < 4; i++) {
        if (i === state.localSeat) continue;
        if (state.finished?.[i]) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'seat-chip' + (draft.targetSeat === i ? ' selected' : '');
        chip.textContent = seatName(state, i);
        chip.dataset.targetSeat = String(i);
        row.appendChild(chip);
      }
      body.appendChild(row);
    }
  }

  const t = $('#skill-confirm-timer');
  if (t && ui.skillPromptSecondsLeft != null) {
    t.textContent = String(ui.skillPromptSecondsLeft);
  }
}

/** 当前玩家是否是本阶段仍需进贡/还贡的人；其他人一律不可选牌。 */
export function isMyTributeStep(state) {
  const steps = state.phase === PHASE.TRIBUTE ? state.tributeState?.steps
    : state.phase === PHASE.RETURN_TRIBUTE ? state.tributeState?.returnSteps : null;
  return !!steps?.some((t) => t.from === state.localSeat && !t.card);
}

function cardSelectable(card, state) {
  const hand = state.hands[state.localSeat] || [];
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    if (!isMyTributeStep(state)) return false;
  }
  if (state.phase === PHASE.TRIBUTE) {
    return isLegalTributeCard(card, hand, state.bankLevel);
  }
  if (state.phase === PHASE.RETURN_TRIBUTE) {
    return isLegalReturnTributeCard(card);
  }
  return true;
}

export function renderHand(container, state, ui) {
  container.innerHTML = '';
  const groups = ui.groups || state.arranged[state.localSeat] || [];
  const selected = ui.selected || new Set();
  const levelRank = state.bankLevel;
  const mode = ui.arrangeMode || 'none';

  container.classList.toggle('mode-smart', mode === 'smart' || mode === 'manual');
  container.classList.toggle('mode-auto', mode === 'auto');
  container.classList.toggle('mode-manual', mode === 'manual');
  container.classList.toggle('mode-none', mode === 'none');

  // Drop illegal selections during tribute phases
  if (state.phase === PHASE.TRIBUTE || state.phase === PHASE.RETURN_TRIBUTE) {
    for (const id of [...selected]) {
      const card = (state.hands[state.localSeat] || []).find((c) => c.id === id);
      if (!card || !cardSelectable(card, state)) selected.delete(id);
    }
  }

  // Leftmost group is at the bottom of the stack, every group to its right one
  // layer higher: the overlapping right card must cover the left card's edge.
  let layer = 0;
  for (const group of groups) {
    const g = {...group, cards: group.cards.filter(c => !ui.pendingGainIds?.has(c.id) || ui.selected?.has(c.id))};
    if (!g.cards.length) continue;
    const wrap = document.createElement('div');
    wrap.style.zIndex = String(++layer);
    // Only the unlabeled singles stream is horizontal; pairs/combos stack vertically
    const isStream = g.kind === 'singles' || (g.kind === 'single' && !g.label) || (g.cards.length === 1 && !g.label);
    wrap.className = 'hand-group' + (isStream ? ' row' : ' stack-col');
    if (g.kind === 'bomb') wrap.classList.add('kind-bomb');
    if (g.kind === 'consec' || g.kind === 'plate' || g.kind === 'straight' || g.kind === 'sf' || g.kind === 'fullhouse') {
      wrap.classList.add('kind-combo');
    }
    const stack = document.createElement('div');
    stack.className = 'stack';
    let cardLayer = 0;
    for (const c of g.cards) {
      const ok = cardSelectable(c, state);
      const element = renderCard(c, {
        selectable: ok,
        selected: selected.has(c.id),
        disabled: !ok,
        levelRank,
      });
      if ((ui.recentGainIds?.get(c.id) || 0) > Date.now()) element.classList.add('just-gained');
      // Same left-low / right-high (and top-low / bottom-high) layering inside a group.
      element.style.zIndex = String(++cardLayer);
      stack.appendChild(element);
    }
    wrap.appendChild(stack);
    if (g.label && !['王', '级牌'].includes(g.label)) {
      // 「牌型标识」(315:3360) / 「逢人配」(315:3359) is a vertical badge
      // overlaid on the group's LAST card, not a label below the stack. No
      // extra row under the cards, so the wall no longer has to be raised.
      // 单独的「王」组、以及级牌组按设计稿不需要任何牌型标识
      //（含逢人配的级牌组仍显示橙色「逢人配」标识）。
      const last = stack.lastElementChild;
      const mark = document.createElement('div');
      // 级牌组里含逢人配时（arrange.js 会给出「逢人配」或「级/配」标签），
      // 用 315:3359 的橙色竖牌 + 实时文字「逢人配」。
      const wild = g.label === '逢人配' || g.label === '级/配';
      mark.className = 'combo-mark' + (wild ? ' wild' : '');
      mark.textContent = wild ? '逢人配' : g.label;
      last.appendChild(mark);
    }
    container.appendChild(wrap);
  }
}

/** 过A总结算：按累计分数（含最后一局 pendingScores）→ 胜局 → 头游次数排序，
 *  四张卡依次显示第1~4名、名字、+分数、头游数、胜局数，文字全实时 DOM。 */
function renderFinalSettlement(state) {
  const host = $('#final-cards');
  if (!host) return;
  host.innerHTML = '';
  finalRanking(state).forEach((seat, idx) => {
    const score = (state.scoresBySeat?.[seat] || 0) + (state.pendingScores?.[seat] || 0);
    const card = document.createElement('div');
    card.className = 'final-card';
    card.innerHTML = `
      <img class="card-plate" src="assets/components/final/rank-card.png" alt="" />
      <img class="rank-art" src="assets/components/final/rank-${idx + 1}.png" alt="" />
      <div class="final-avatar" style="background-image:url('assets/avatar-${seat + 1}.png')"></div>
      <div class="final-name">${escapeHtml(seatName(state, seat))}</div>
      <div class="final-score"><img src="assets/components/final/icon-fen.png" alt="" /><span>+${score}</span></div>
      <div class="final-stat stat-head">头游:${state.headWins?.[seat] || 0}</div>
      <div class="final-stat stat-wins">胜局:${state.handWins?.[seat] || 0}</div>`;
    host.appendChild(card);
  });
}

function renderSettlement(state) {
  const s = state.settlement;
  // Figma「好友房小结算-胜利/失败」(2011:18625 / 2011:19104) 的分层合成板：
  // 金/蓝菱形、小鸡、绸缎艺术字、四星、橙光晕与干净六边形条都是拆出的 Figma 图层；
  // 示例得分已用 Figma 干净条盖掉，只有「我方/对方得X分」是实时 DOM 文字。
  const won = s.winnerTeam === teamOf(state.localSeat);
  const hero = $('#settle-hero');
  if (hero) {
    hero.classList.toggle('win', won);
    hero.classList.toggle('lose', !won);
  }
  const plate = $('#settle-plate');
  if (plate) plate.src = `assets/components/settle/settle-plate-${won ? 'win' : 'lose'}.png`;
  const who = won ? '我方' : '对方';
  const score = $('#settle-hero-score');
  if (score) score.textContent = `${who}得${s.levelUp || 0}分`;

  // 四家「继续」准备：自己点过就藏掉按钮，显示已准备人数；
  // 只有服务端确认四家全 ready 才会离开 SETTLE，按钮不会提前重开。
  const ready = Array.isArray(state.rematchReady) ? state.rematchReady : [];
  const mine = !!ready[state.localSeat];
  const count = ready.filter(Boolean).length;
  $('#btn-rematch')?.classList.toggle('hidden', mine);
  const wait = $('#settle-wait');
  if (wait) {
    wait.textContent = mine
      ? `已准备，等待其他玩家继续…（${count}/4）`
      : `等待玩家继续…（${count}/4）`;
  }
}

/**
 * Selection gestures.
 *
 * Mouse/pen: press-and-drag multi-select (unchanged desktop behaviour).
 * Touch (phones): a tap toggles one card; a horizontal swipe scrolls the hand
 * natively (touch-action: pan-x); a mostly-vertical drag multi-selects cards.
 * This split keeps both "scroll a 27-card hand" and "select several cards"
 * usable on a narrow screen.
 */
export function bindHandSelection(ui, onChange) {
  const area = $('#hand-groups');
  let dragging = false;
  let dragMode = null; // 'add' | 'remove'
  let suppressClick = false;
  let pendingTouch = false;
  let startCard = null;
  let startX = 0;
  let startY = 0;
  let startPointerId = null;
  const touched = new Set();

  const cardFromPoint = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest?.('.card[data-selectable]') || null;
  };

  const applyCard = (card) => {
    if (!card || card.dataset.disabled === '1') return;
    const id = card.dataset.id;
    if (!id || touched.has(id)) return;
    touched.add(id);
    if (dragMode === 'add') {
      ui.selected.add(id);
      card.classList.add('selected');
    } else if (dragMode === 'remove') {
      ui.selected.delete(id);
      card.classList.remove('selected');
    }
    onChange?.();
  };

  const beginDrag = (card, pointerId) => {
    dragging = true;
    suppressClick = true;
    touched.clear();
    dragMode = ui.selected.has(card.dataset.id) ? 'remove' : 'add';
    area.setPointerCapture?.(pointerId);
    applyCard(card);
  };

  const endDrag = () => {
    dragging = false;
    pendingTouch = false;
    startCard = null;
    startPointerId = null;
    dragMode = null;
    touched.clear();
  };

  area.onpointerdown = (e) => {
    const card = e.target.closest('.card[data-selectable]');
    if (!card) return;
    if (e.pointerType === 'touch') {
      // Do not preventDefault: the browser must keep pan-x scrolling available.
      pendingTouch = true;
      startCard = card;
      startX = e.clientX;
      startY = e.clientY;
      startPointerId = e.pointerId;
      return;
    }
    e.preventDefault();
    beginDrag(card, e.pointerId);
  };

  area.onpointermove = (e) => {
    if (pendingTouch) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      // Horizontal intent belongs to the native scroll; leave the cards alone.
      if (Math.abs(dx) > 8 && Math.abs(dx) >= Math.abs(dy)) {
        pendingTouch = false;
        suppressClick = true;
        return;
      }
      // Vertical intent becomes drag multi-select (pan-x does not consume it).
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) && startCard) {
        const card = startCard;
        const pointerId = startPointerId;
        pendingTouch = false;
        beginDrag(card, pointerId);
      }
    }
    if (!dragging) return;
    applyCard(cardFromPoint(e.clientX, e.clientY));
  };

  area.onpointerup = endDrag;
  area.onpointercancel = endDrag;
  area.onpointerleave = (e) => {
    if (dragging && e.buttons === 0) endDrag();
  };
  area.oncontextmenu = (e) => e.preventDefault();

  // Suppress the click that follows a drag or a swipe (avoids a double toggle).
  area.onclick = (e) => {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const card = e.target.closest('.card[data-selectable]');
    if (!card) return;
    const id = card.dataset.id;
    if (ui.selected.has(id)) ui.selected.delete(id);
    else ui.selected.add(id);
    card.classList.toggle('selected');
    onChange?.();
  };

  // 点桌面空白处取消全部已选的牌（不干扰按钮、弹窗、头像、手牌等交互区域）。
  const clearAll = () => {
    if (!ui.selected?.size) return;
    ui.selected.clear();
    for (const el of area.querySelectorAll('.card.selected')) el.classList.remove('selected');
    onChange?.();
  };
  $('#screen-table')?.addEventListener('click', (e) => {
    if (e.target.closest('.card, button, input, select, label, .skill-modal, .skill-confirm-overlay, .settle-overlay, .tool-bar, .action-bar, .table-topbar, .player-badge, .prompt-stack, .center-prompt')) return;
    clearAll();
  });
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function getSelectedCards(state, ui) {
  const hand = state.hands[state.localSeat] || [];
  return hand.filter((c) => ui.selected.has(c.id));
}
