/**
 * Guandan game state machine (local + host authority for multiplayer).
 */

import {
  createDeck, shuffle, deal, isWild, isLevelCard, sortHand, RANKS,
  isLegalTributeCard, isLegalReturnTributeCard,
} from './cards.js';
import {
  analyzeCombo, canBeat, settleHand, advanceLevel, comboLabel, COMBO,
} from './rules.js';
import { aiChoosePlay, aiChooseTribute, aiChooseReturnTribute } from './ai.js';
import { defaultArrange } from './arrange.js';
import {beginPlayTurn} from './skills/turn-limit.js';
import {
  beginSkillPick, materializeInstances, afterDealSkills, afterPlaySkills,
  afterPassSkills, runAISkills, clearSkillPointsOnSettle, emptySkillsState,
  allSkillsPicked, autoPickAllPending, resolveSkillAction, recordCardEffect,
} from './skills/engine.js';

export const PHASE = {
  LOBBY: 'lobby',
  SKILL_PICK: 'skill_pick',
  DEALING: 'dealing',
  TRIBUTE: 'tribute',
  RETURN_TRIBUTE: 'return_tribute',
  PLAY: 'play',
  SETTLE: 'settle',
};

const NAMES = ['玩家', '东家', '对家', '西家'];

export function createInitialState(opts = {}) {
  return {
    roomId: opts.roomId || null,
    phase: PHASE.LOBBY,
    seats: [null, null, null, null], // { id, name, isAI, isHost }
    localSeat: 0,
    level: { us: '2', them: '2' }, // team0 (seats 0,2) vs team1 (1,3) — mapped to local view
    bankLevel: '2', // current playing level = winner's level
    playingTeam: 0, // whose level is being played
    goal: 'A',
    hands: [[], [], [], []],
    arranged: [null, null, null, null],
    currentSeat: 0,
    turnSerial: 0,
    leadSeat: 0,
    firstLead: 0, // 本局首出座位（整局不变，供「首」标识使用）
    scoresBySeat: [0, 0, 0, 0], // 每人的累计分数，默认 0
    headWins: [0, 0, 0, 0], // 每人拿到头游的局数（总结算「头游:N」）
    handWins: [0, 0, 0, 0], // 每人所在队伍获胜的局数（总结算「胜局:N」）
    pendingScores: null, // 上一局结算出的分数，下一局开始前累加
    lastCombo: null,
    lastComboSeat: null,
    passCount: 0,
    played: [[], [], [], []], // cards on the felt per seat, cleared when that seat's turn returns
    finishOrder: [],
    finished: [false, false, false, false],
    settlement: null,
    // 结算页四家「继续」准备状态：四家全部准备好才开下一把，避免一人点了就开。
    rematchReady: [false, false, false, false],
    tributeState: null,
    history: [],
    scores: { us: 0, them: 0 }, // hand wins count optional
    message: '',
    turnDeadline: null,
    skills: emptySkillsState(),
  };
}

export function teamOf(seat) {
  return seat % 2;
}

export function addPlayer(state, seat, player) {
  const s = cloneState(state);
  s.seats[seat] = { ...player, seat };
  return s;
}

export function addAI(state, seat) {
  return addPlayer(state, seat, {
    id: `ai-${seat}-${Date.now()}`,
    name: `人机${seat + 1}`,
    isAI: true,
    isHost: false,
  });
}

export function fillAI(state) {
  let s = state;
  for (let i = 0; i < 4; i++) {
    if (!s.seats[i]) s = addAI(s, i);
  }
  return s;
}

/** 发牌并重置本局牌桌状态，但不决定阶段。
 *  发牌在「选技能」之前完成，选完技能直接开打，不再重发（按住看到的手牌就是最终手牌）。 */
export function dealHandForMatch(state) {
  let s = cloneState(state);
  // 上一局按掼蛋名次挣到的分数，在下一局发牌前加到每个人的累计分数上。
  if (s.pendingScores) {
    s.scoresBySeat = (s.scoresBySeat || [0, 0, 0, 0]).map((v, i) => (v || 0) + (s.pendingScores[i] || 0));
    s.pendingScores = null;
  }
  s.firstLead = s.tributeState?.firstLead ?? 0;
  const deck = shuffle(createDeck());
  s.hands = deal(deck).map((h) => sortHand(h, s.bankLevel));
  // Default: unsorted layout — player chooses 一键理 / 自主理
  s.arranged = s.hands.map((h) => defaultArrange(h, s.bankLevel));
  s.played = [[], [], [], []];
  s.finishOrder = [];
  s.finished = [false, false, false, false];
  s.lastCombo = null;
  s.lastComboSeat = null;
  s.passCount = 0;
  s.settlement = null;
  s.rematchReady = [false, false, false, false];
  s.message = '';
  s.history = [];
  s.turnSerial = 0;
  if (s.skills) s.skills.activeUsedTurn = [null, null, null, null];
  return s;
}

/** 实例化已选技能，然后进入出牌（或进贡）阶段；手牌保持发牌时的那一副。 */
function beginHandPlay(state, { withTribute = false } = {}) {
  let s = cloneState(state);
  // Points reset each hand; keep chosen group / rematerialize uses
  if (s.skills?.chosen?.every(Boolean)) {
    s = materializeInstances(s);
  }

  if (withTribute && s.tributeState?.pending?.length) {
    s.phase = PHASE.TRIBUTE;
    s.message = '进贡阶段';
  } else {
    s.phase = PHASE.PLAY;
    // First hand: seat 0 leads; after tribute, head of last hand or random
    beginPlayTurn(s, s.tributeState?.firstLead ?? 0);
    s.leadSeat = s.currentSeat;
    s.tributeState = null;
    s.message = `${seatName(s, s.currentSeat)} 出牌`;
    s = afterDealSkills(s);
  }
  return s;
}

/** 开局：先发牌 → 再选技能 → 四家选完才开始对局。 */
export function startMatch(state, {withTribute = false} = {}) {
  let s = dealHandForMatch(state);
  s = beginSkillPick(s);
  s.skills.withTribute = withTribute;
  return s;
}

/** 四家都选完技能：补选自动选择、实例化技能，然后进入出牌/进贡（不再发牌）。 */
export function finishSkillPickAndDeal(state, { withTribute = state.skills?.withTribute || false } = {}) {
  let s = cloneState(state);
  if (!allSkillsPicked(s)) s = autoPickAllPending(s);
  return beginHandPlay(s, { withTribute });
}

/** 兼容旧调用/回归用例：发牌并直接开打（不经过技能选择）。 */
export function startHand(state, { withTribute = false } = {}) {
  return beginHandPlay(dealHandForMatch(state), { withTribute });
}

export function seatName(state, seat) {
  return state.seats[seat]?.name || NAMES[seat];
}

/** Local view: team "us" = localSeat's team */
export function levelView(state) {
  const myTeam = teamOf(state.localSeat);
  return {
    us: myTeam === 0 ? state.level.us : state.level.them,
    them: myTeam === 0 ? state.level.them : state.level.us,
    bank: state.bankLevel,
  };
}

export function playCards(state, seat, cards) {
  let s = cloneState(state);
  if (s.phase !== PHASE.PLAY) return { state: s, error: '非出牌阶段' };
  if (seat !== s.currentSeat) return { state: s, error: '未轮到该玩家' };
  if (s.finished[seat]) return { state: s, error: '已出完' };
  if (s.skills?.prompt) return { state: s, error: '请先处理技能' };

  const hand = s.hands[seat];
  const ids = new Set(cards.map((c) => c.id));
  const selected = hand.filter((c) => ids.has(c.id));
  if (selected.length !== cards.length) return { state: s, error: '手牌不匹配' };

  const combo = analyzeCombo(selected, s.bankLevel);
  if (!combo) return { state: s, error: '不是合法牌型' };

  const mustBeat = s.lastCombo && s.lastComboSeat !== seat;
  // After everyone passes, lastCombo cleared — free lead
  if (mustBeat && !canBeat(s.lastCombo, combo, s.bankLevel)) {
    return { state: s, error: '压不住上家' };
  }
  if (!mustBeat && s.lastCombo && s.lastComboSeat === null) {
    // free
  }

  // Remove from hand
  s.hands[seat] = hand.filter((c) => !ids.has(c.id));
  s.arranged[seat] = defaultArrange(s.hands[seat], s.bankLevel);
  // Keep the rest of the round's cards on the felt; only this seat's area is replaced.
  s.played[seat] = selected;
  s.lastCombo = combo;
  s.lastComboSeat = seat;
  s.passCount = 0;
  s.leadSeat = seat;
  s.history.push({ seat, action: 'play', combo: { ...combo, cards: selected }, label: comboLabel(combo) });

  recordCardEffect(s, {kind: 'play', seat, cards: selected, label: '出牌：' + comboLabel(combo)});

  // Skill layer (passives / prompts) — before finish check so spawned cards can save you
  const skillRes = afterPlaySkills(s, seat, combo, selected);
  s = skillRes.state;
  for (let i = 0; i < 4; i++) {
    s.arranged[i] = defaultArrange(s.hands[i], s.bankLevel);
  }

  if (s.hands[seat].length === 0) {
    s.finished[seat] = true;
    s.finishOrder.push(seat);
    s.message = `${seatName(s, seat)} ${finishTitle(s.finishOrder.length)}`;
    // Partner may continue; if 2 of a team finished and... actually wait until 3 finished (4th is last)
    if (s.finishOrder.length >= 3) {
      const remaining = [0, 1, 2, 3].find((i) => !s.finished[i]);
      if (remaining != null) s.finishOrder.push(remaining);
      return { state: finishHand(s), error: null };
    }
  }

  // If a skill prompt is pending, hold turn advance until resolved —
  // except when the actor just finished: never park the turn on a finished player.
  if (s.skills?.prompt) {
    if (!s.finished[seat]) s.skills.pendingTurn = seat;
    return { state: s, error: null };
  }

  s = advanceTurn(s);
  return { state: s, error: null };
}

export function pass(state, seat) {
  let s = cloneState(state);
  if (s.phase !== PHASE.PLAY) return { state: s, error: '非出牌阶段' };
  if (seat !== s.currentSeat) return { state: s, error: '未轮到' };
  if (s.finished[seat]) return { state: s, error: '已出完' };
  if (s.skills?.prompt) return { state: s, error: '请先处理技能' };
  if (!s.lastCombo || s.lastComboSeat === seat) return { state: s, error: '首家出牌不能过' };

  s.played[seat] = [];
  s.passCount += 1;
  s.history.push({ seat, action: 'pass' });
  s.message = `${seatName(s, seat)} 不出`;

  const skillRes = afterPassSkills(s, seat);
  s = skillRes.state;

  // If all other active players passed, clear and leader continues
  const active = [0, 1, 2, 3].filter((i) => !s.finished[i]);
  const others = active.filter((i) => i !== s.lastComboSeat);
  if (s.passCount >= others.length) {
    const lastPlayer = s.lastComboSeat ?? s.leadSeat;
    s.lastCombo = null;
    s.lastComboSeat = null;
    s.passCount = 0;
    // The round's cards stay visible; beginPlayTurn clears only the new leader's own area.
    // 接风：最后一手牌的人已出完，其余三家都要不起 → 牌权交给他的对家（队友）；
    // 队友也出完时退化为下一个未出完的玩家。
    let leader = lastPlayer;
    if (s.finished[lastPlayer]) {
      const partner = (lastPlayer + 2) % 4;
      leader = !s.finished[partner] ? partner : nextActive(s, lastPlayer);
      s.message = `${seatName(s, leader)} 接风出牌`;
    } else {
      s.message = `${seatName(s, leader)} 继续出牌`;
    }
    s.leadSeat = leader;
    beginPlayTurn(s, leader);
    return { state: s, error: null };
  }

  if (s.skills?.prompt) {
    return { state: s, error: null };
  }

  s = advanceTurn(s);
  return { state: s, error: null };
}

function advanceTurn(s) {
  beginPlayTurn(s, nextActive(s, s.currentSeat));
  s.message = `${seatName(s, s.currentSeat)} 出牌`;
  return s;
}

function nextActive(s, from) {
  for (let k = 1; k <= 4; k++) {
    const i = (from + k) % 4;
    if (!s.finished[i]) return i;
  }
  return from;
}

function finishTitle(n) {
  return ['', '头游', '二游', '三游', '末游'][n] || '';
}

/** 掼蛋升级/积分：只有头游一方得分，双上(头游+二游)=3分、头游+三游=2分、
 *  头游+末游=1分；同队两人得分相同，输方 0 分。下一把开始前累加到 scoresBySeat。 */
export const RANK_SCORE = [3, 2, 1]; // 搭档名次（二游/三游/末游）对应的队伍得分
export function rankScores(finishOrder) {
  const points = [0, 0, 0, 0];
  const head = finishOrder?.[0];
  if (head == null) return points;
  const team = teamOf(head);
  const partnerIdx = (finishOrder || []).findIndex((seat, i) => i > 0 && seat != null && teamOf(seat) === team);
  const gain = partnerIdx === 1 ? 3 : partnerIdx === 2 ? 2 : 1;
  for (let seat = 0; seat < 4; seat++) if (teamOf(seat) === team) points[seat] = gain;
  return points;
}

function finishHand(s) {
  s.phase = PHASE.SETTLE;
  s = clearSkillPointsOnSettle(s);
  const settlement = settleHand(s.finishOrder, teamOf);
  s.settlement = settlement;
  s.pendingScores = rankScores(settlement.finishOrder);

  const winTeam = settlement.winnerTeam;
  // 总结算统计：本局头游次数与胜局数，四家各自累计。
  s.headWins = s.headWins || [0, 0, 0, 0];
  s.handWins = s.handWins || [0, 0, 0, 0];
  const head = settlement.finishOrder?.[0];
  if (head != null) s.headWins[head] = (s.headWins[head] || 0) + 1;
  for (let seat = 0; seat < 4; seat++) {
    if (teamOf(seat) === winTeam) s.handWins[seat] = (s.handWins[seat] || 0) + 1;
  }
  if (winTeam === 0) {
    s.level.us = advanceLevel(s.level.us, settlement.levelUp);
    s.scores.us += 1;
  } else {
    s.level.them = advanceLevel(s.level.them, settlement.levelUp);
    s.scores.them += 1;
  }

  // Next bank level = winner's current level
  s.playingTeam = winTeam;
  s.bankLevel = winTeam === 0 ? s.level.us : s.level.them;

  // Prepare tribute for next hand
  s.tributeState = {
    pending: settlement.tributes,
    steps: settlement.tributes.map((t) => ({ ...t, card: null })),
    returned: [],
    firstLead: settlement.finishOrder[0],
  };

  const lv = winTeam === 0 ? s.level.us : s.level.them;
  const kind = settlement.doubleDown ? '双下' : settlement.singleDown ? '单下' : '过级';
  s.message = `结算：${kind} +${settlement.levelUp} → 打${lv}`;

  // Check win goal
  if (lv === 'A' && settlement.levelUp >= 1) {
    // Passing A: classic requires winning while already on A
    // Simplification: if they reached A and won again, or levelUp pushed past — mark match over when already A and win
  }
  const prevLevel = winTeam === 0
    ? RANKS[Math.max(0, RANKS.indexOf(s.level.us) - settlement.levelUp)]
    : RANKS[Math.max(0, RANKS.indexOf(s.level.them) - settlement.levelUp)];
  // Actually we already advanced. Detect: if before advance was A
  // Recompute: before = advance reverse
  let beforeIdx = RANKS.indexOf(lv) - settlement.levelUp;
  if (beforeIdx >= 0 && RANKS[beforeIdx] === 'A') {
    s.settlement.matchOver = true;
    s.settlement.winnerLabel = winTeam === 0 ? '我方' : '对方';
  } else if (lv === 'A' && beforeIdx < RANKS.indexOf('A')) {
    // just reached A — continue playing on A
    s.settlement.matchOver = false;
  }

  return s;
}

export function submitTribute(state, fromSeat, cardId) {
  let s = cloneState(state);
  if (s.phase !== PHASE.TRIBUTE) return { state: s, error: '非进贡阶段' };
  const step = s.tributeState.steps.find((t) => t.from === fromSeat && !t.card);
  if (!step) return { state: s, error: '无需进贡' };
  const card = s.hands[fromSeat].find((c) => c.id === cardId);
  if (!card) return { state: s, error: '无此牌' };
  if (!isLegalTributeCard(card, s.hands[fromSeat], s.bankLevel)) {
    return { state: s, error: '进贡须出最大的牌' };
  }

  s.hands[fromSeat] = s.hands[fromSeat].filter((c) => c.id !== cardId);
  s.hands[step.to] = sortHand([...s.hands[step.to], card], s.bankLevel);
  step.card = card;
  s.arranged[fromSeat] = defaultArrange(s.hands[fromSeat], s.bankLevel);
  s.arranged[step.to] = defaultArrange(s.hands[step.to], s.bankLevel);

  if (s.tributeState.steps.every((t) => t.card)) {
    s.phase = PHASE.RETURN_TRIBUTE;
    s.message = '还贡阶段';
    s.tributeState.returnSteps = s.tributeState.steps.map((t) => ({
      from: t.to,
      to: t.from,
      card: null,
    }));
  }
  return { state: s, error: null };
}

export function submitReturnTribute(state, fromSeat, cardId) {
  let s = cloneState(state);
  if (s.phase !== PHASE.RETURN_TRIBUTE) return { state: s, error: '非还贡' };
  const step = s.tributeState.returnSteps.find((t) => t.from === fromSeat && !t.card);
  if (!step) return { state: s, error: '无需还贡' };
  const card = s.hands[fromSeat].find((c) => c.id === cardId);
  if (!card) return { state: s, error: '无此牌' };
  if (!isLegalReturnTributeCard(card)) {
    return { state: s, error: '还贡只能还3–10点的牌' };
  }

  s.hands[fromSeat] = s.hands[fromSeat].filter((c) => c.id !== cardId);
  s.hands[step.to] = sortHand([...s.hands[step.to], card], s.bankLevel);
  step.card = card;
  s.arranged[fromSeat] = defaultArrange(s.hands[fromSeat], s.bankLevel);
  s.arranged[step.to] = defaultArrange(s.hands[step.to], s.bankLevel);

  if (s.tributeState.returnSteps.every((t) => t.card)) {
    s.phase = PHASE.PLAY;
    beginPlayTurn(s, s.tributeState.firstLead);
    s.leadSeat = s.currentSeat;
    s.lastCombo = null;
    s.message = `${seatName(s, s.currentSeat)} 出牌`;
    s = afterDealSkills(s);
  }
  return { state: s, error: null };
}

export function runAITurn(state) {
  let s = cloneState(state);
  if (s.phase === PHASE.SKILL_PICK) return runAISkills(s);
  if (s.phase !== PHASE.PLAY) return s;
  if (s.skills?.prompt) {
    if (!s.seats[s.skills.prompt.seat]?.isAI) return s;
    s = runAISkills(s);
    if (s._skillForcePassSeat != null) {
      const seat = s._skillForcePassSeat; delete s._skillForcePassSeat;
      s = pass(s, seat).state;
    }
    return resumeAfterSkillPrompt(s);
  }
  const seat = s.currentSeat;
  if (!s.seats[seat]?.isAI) return s;
  s = runAISkills(s);
  if (s._skillForcePassSeat != null) {
    const from = s._skillForcePassSeat; delete s._skillForcePassSeat;
    return resumeAfterSkillPrompt(pass(s, from).state);
  }
  s = resumeAfterSkillPrompt(s);
  if (s.phase !== PHASE.PLAY || s.skills?.prompt || s.currentSeat !== seat) return s;
  const prev = s.lastCombo && s.lastComboSeat !== seat ? s.lastCombo : null;
  const choice = aiChoosePlay(s.hands[seat], prev, s.bankLevel, {seat, lastComboSeat: s.lastComboSeat});
  const result = choice.action === 'pass' ? pass(s, seat) : playCards(s, seat, choice.cards);
  if (result.error) throw new Error('AI illegal action: ' + result.error);
  return result.state;
}

export function runAITribute(state) {
  let s = cloneState(state);
  if (s.phase === PHASE.TRIBUTE) {
    for (const step of s.tributeState.steps) {
      if (step.card) continue;
      if (!s.seats[step.from]?.isAI) continue;
      const card = aiChooseTribute(s.hands[step.from], s.bankLevel);
      const r = submitTribute(s, step.from, card.id);
      s = r.state;
    }
  }
  if (s.phase === PHASE.RETURN_TRIBUTE) {
    for (const step of s.tributeState.returnSteps) {
      if (step.card) continue;
      if (!s.seats[step.from]?.isAI) continue;
      const card = aiChooseReturnTribute(s.hands[step.from], s.bankLevel);
      const r = submitReturnTribute(s, step.from, card.id);
      s = r.state;
    }
  }
  return s;
}

/** 总结算名次：按累计分数降序，平分时依次比胜局、头游次数，最后按座位稳定排序。 */
export function finalRanking(state) {
  // 最后一局的得分还在 pendingScores 里，下一把发牌时才累加，这里要一并算上。
  const score = i => (state.scoresBySeat?.[i] || 0) + (state.pendingScores?.[i] || 0);
  const wins = i => state.handWins?.[i] || 0;
  const heads = i => state.headWins?.[i] || 0;
  return [0, 1, 2, 3].sort((a, b) =>
    score(b) - score(a) || wins(b) - wins(a) || heads(b) - heads(a) || a - b);
}

/** 结算页某一家点了「继续」：只登记准备状态，不立刻开下一把。 */
export function markRematchReady(state, seat) {
  let s = cloneState(state);
  if (s.phase !== PHASE.SETTLE || seat == null || seat < 0 || seat > 3) return s;
  s.rematchReady = Array.isArray(s.rematchReady) ? s.rematchReady.slice() : [false, false, false, false];
  while (s.rematchReady.length < 4) s.rematchReady.push(false);
  s.rematchReady[seat] = true;
  return s;
}

/** 四家都准备好才允许开下一把；AI 座位可在调用方补齐。 */
export function allRematchReady(state) {
  return Array.isArray(state.rematchReady) && state.rematchReady.length === 4
    && state.rematchReady.every(Boolean);
}

export function rematchSameRoom(state) {
  let s = cloneState(state);
  if (s.settlement?.matchOver) {
    s.level = {us: '2', them: '2'}; s.bankLevel = '2'; s.playingTeam = 0;
    s.scores = {us: 0, them: 0}; s.scoresBySeat = [0, 0, 0, 0]; s.pendingScores = null; s.tributeState = null;
    s.headWins = [0, 0, 0, 0]; s.handWins = [0, 0, 0, 0];
    return startMatch(s);
  }
  return startMatch(s, {withTribute: !!s.tributeState?.pending?.length});
}

/** Complete every skill action through the same lifecycle in local and online games. */
export function applySkillAction(state, seat, action) {
  const result = resolveSkillAction(state, seat, action);
  if (result.error) return result;
  let s = result.state;
  if (result.forcePass) {
    const p = pass(s, seat);
    // pass 失败时保留技能已生效的状态，交给 resume 推进回合，避免整体回滚掉弃牌结果。
    if (!p.error) s = p.state;
  }
  return {state: resumeAfterSkillPrompt(s), error: null};
}

export function resumeAfterSkillPrompt(state) {
  let s = cloneState(state);
  if (s.phase !== PHASE.PLAY) return s;
  s.arranged = s.hands.map(hand => defaultArrange(hand, s.bankLevel));
  // 使用技能弃牌 / 赠牌把最后几张牌弃光，一样算该玩家出完（拿到名次），
  // 即使这件事发生在别人的回合。不能依赖 seats[seat] 是否有对象，也不能重复记名次。
  let newlyFinished = 0;
  for (let seat = 0; seat < 4; seat++) {
    if (!s.finished[seat] && (s.hands[seat] || []).length === 0 && !s.finishOrder.includes(seat)) {
      s.finished[seat] = true;
      s.finishOrder.push(seat);
      newlyFinished += 1;
    }
  }
  const finishMsg = newlyFinished && s.finishOrder.length < 3
    ? `${seatName(s, s.finishOrder[s.finishOrder.length - 1])} ${finishTitle(s.finishOrder.length)}（技能弃牌）`
    : null;
  const advanceKeepingFinishMsg = () => {
    s = advanceTurn(s);
    if (finishMsg) s.message = finishMsg;
    return s;
  };
  if (s.finishOrder.length >= 3) {
    const remaining = [0,1,2,3].find(seat => !s.finished[seat]);
    if (remaining != null) s.finishOrder.push(remaining);
    return finishHand(s);
  }
  if (finishMsg) s.message = finishMsg;
  if (s.skills?.prompt) return s;
  const pending = s.skills?.pendingTurn;
  if (pending != null) {
    s.skills.pendingTurn = null;
    // 已出完的人不接回回合，直接从他往下找下一个未出完的玩家。
    s.currentSeat = pending;
    return advanceKeepingFinishMsg();
  }
  if (s.finished[s.currentSeat]) return advanceKeepingFinishMsg();
  return s;
}

export function dissolveToLobby(state) {
  const s = createInitialState({ roomId: null });
  return s;
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

export function publicState(state, viewerSeat) {
  // Hide other hands
  const s = cloneState(state);
  s.localSeat = viewerSeat;
  s.hands = s.hands.map((h, i) => (i === viewerSeat ? h : h.map(() => ({ id: 'hidden', hidden: true }))));
  s.arranged = s.arranged.map((g, i) => (i === viewerSeat ? g : null));
  // turnDeadline 必须广播给所有客户端：四家 HUD 要在当前回合玩家思考时实时显示倒计时。
  // Skill offers: only show own offers in pick phase; instances are public
  if (s.skills?.offered) {
    s.skills.offered = s.skills.offered.map((o, i) => (i === viewerSeat ? o : o.map(() => '???')));
  }
  // Every card shown on the felt is public: effect demos keep their real faces for all seats.
  // Hands above stay masked; an effect's cards only drive the flight, never hidden information.
  // Only the prompt owner may see private cost-card choices.
  const hidePrompt = p => {
    if (p && p.seat !== viewerSeat && ['force_a2345', 'cede_lead'].includes(p.kind)) {
      p.cards = [];
      p.cardIds = [];
    }
  };
  hidePrompt(s.skills?.prompt);
  for (const p of s.skills?.promptQueue || []) hidePrompt(p);
  return s;
}

export {
  comboLabel, analyzeCombo, canBeat, defaultArrange, isWild, isLevelCard,
  beginSkillPick, materializeInstances, allSkillsPicked, autoPickAllPending,
};
