/** Skill effects shared by the authoritative server and local games. */
import {createCard, sortHand, SUITS, RANK_VALUE, cardLabel, isWild, tributeStrength} from '../cards.js';
import {COMBO, analyzeCombo} from '../rules.js';
import {aiChoosePlay, _test as aiHelpers} from '../ai.js';
import {getGroup, dealSkillOffers} from './catalog.js';
import {PICK_SECONDS, PICK_PREVIEW_SECONDS, PROMPT_SECONDS} from '../timing.js';
import {beginPlayTurn, activeUsedThisTurn, markActiveUsed} from './turn-limit.js';

const POINT_CAP = 5;
const STAMP_COST = {SJ: 2, BJ: 3, wild: 4};
let spawnId = 900;
const clone = state => JSON.parse(JSON.stringify(state));
const seatLabel = (s, seat) => s.seats[seat]?.name || '座位' + (seat + 1);
export const spawnCard = (rank, suit) => createCard(rank, suit, spawnId++);
export const spawnWild = levelRank => spawnCard(levelRank, 'H');
export const spawnRank = rank => spawnCard(rank, SUITS[Math.floor(Math.random() * SUITS.length)]);
export function findExactPairRanks(hand, levelRank) {
  const counts = {};
  for (const c of hand || []) {
    if (c.isJoker || (levelRank && isWild(c, levelRank))) continue;
    counts[c.rank] = (counts[c.rank] || 0) + 1;
  }
  return Object.keys(counts).filter(rank => counts[rank] === 2);
}
export function spawnMatchingRank(hand, rank) {
  const held = new Set(hand.filter(c => c.rank === rank).map(c => c.suit));
  const free = SUITS.filter(suit => !held.has(suit));
  const pool = free.length ? free : SUITS;
  return spawnCard(rank, pool[Math.floor(Math.random() * pool.length)]);
}
export function emptySkillsState() {
  return {offered: [[],[],[],[]], chosen: [null,null,null,null], pickDeadline: null,
    instances: [null,null,null,null], points: [0,0,0,0], seenTypes: [], banners: [],
    prompt: null, promptQueue: [], openingDone: [false,false,false,false], pendingTurn: null, effects: [], effectSerial: 0, activeUsedTurn: [null,null,null,null]};
}
export function beginSkillPick(state, rng = Math.random) {
  const s = clone(state);
  s.skills = emptySkillsState();
  s.skills.offered = dealSkillOffers(rng);
  // 预览阶段不占玩家的 30 秒选技能时间：截止时刻整体顺延一个预览时长。
  s.skills.pickDeadline = Date.now() + (PICK_SECONDS + PICK_PREVIEW_SECONDS) * 1000;
  s.phase = 'skill_pick';
  s.message = '从2组中选择1组技能（' + PICK_SECONDS + '秒）';
  return s;
}
export function pickSkillGroup(state, seat, groupId) {
  const fail = error => ({state, error});
  if (state.phase !== 'skill_pick') return fail('非选组阶段');
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) return fail('座位无效');
  if (state.skills.chosen[seat]) return fail('已选择');
  if (!state.skills.offered[seat]?.includes(groupId)) return fail('不在可选列表');
  const s = clone(state);
  s.skills.chosen[seat] = groupId;
  s.message = seatLabel(s, seat) + ' 已选技能组';
  return {state: s, error: null};
}
export function autoPickSkill(state, seat) {
  const offer = state.skills?.offered?.[seat];
  if (!offer?.length || state.skills.chosen[seat]) return {state, error: null};
  const prefer = ['G07','G09','G03','G04','G05','G02','G01','G08','G06'];
  return pickSkillGroup(state, seat, prefer.find(id => offer.includes(id)) || offer[0]);
}
export function autoPickAllPending(state) {
  let s = state;
  for (let seat = 0; seat < 4; seat++) if (!s.skills?.chosen?.[seat]) s = autoPickSkill(s, seat).state;
  return s;
}
export const allSkillsPicked = state => !!state.skills?.chosen?.every(Boolean);
export function materializeInstances(state) {
  const s = clone(state);
  const {offered, chosen, pickDeadline} = s.skills;
  s.skills = {...emptySkillsState(), offered, chosen, pickDeadline};
  s.skills.instances = chosen.map(id => {
    const g = getGroup(id);
    return g ? {groupId: g.id, groupName: g.name, skills: g.skills.map(sk => ({...sk,
      usesLeft: sk.uses, maxUses: sk.uses}))} : null;
  });
  return s;
}
const alive = (s, seat) => !!s.seats[seat] && !s.finished[seat];
const findSkill = (inst, key) => inst?.skills.find(sk => sk.key === key && (sk.usesLeft == null || sk.usesLeft > 0));
const byId = (inst, id) => inst?.skills.find(sk => sk.id === id);
function consume(sk, state, seat) {
  if (sk.usesLeft != null) sk.usesLeft = Math.max(0, sk.usesLeft - 1);
  if (sk.type === 'active') markActiveUsed(state, seat);
}
function banner(s, seat, sk, effect) {
  const text = seatLabel(s, seat) + ' 使用【' + sk.name + '】' + effect;
  s.skills.banners = [...s.skills.banners.slice(-19), {id: 'b-' + Date.now() + '-' + Math.random(), text, at: Date.now()}];
  s.message = text;
}
/** Authoritative visual events: applied immediately to the hand, then demonstrated by the UI. */
export function recordCardEffect(s, effect) {
  if (!s.skills || !effect.cards?.length) return;
  s.skills.effectSerial = (s.skills.effectSerial || 0) + 1;
  const event = {...effect, cards: effect.cards.map(c => ({...c})),
    id: 'fx-' + s.roomId + '-' + s.skills.pickDeadline + '-' + s.skills.effectSerial + '-' + Date.now(),
    sequence: s.skills.effectSerial, at: Date.now()};
  s.skills.effects = [...(s.skills.effects || []).slice(-31), event];
}
function give(s, seat, card) {s.hands[seat] = sortHand([...s.hands[seat], card], s.bankLevel);}
function take(s, seat, ids) {
  const set = new Set(ids);
  const cards = s.hands[seat].filter(c => set.has(c.id));
  s.hands[seat] = s.hands[seat].filter(c => !set.has(c.id));
  return cards;
}
function enqueue(s, prompt) {
  const p = {...prompt, deadline: Date.now() + (prompt.seconds || PROMPT_SECONDS) * 1000};
  if (s.skills.prompt) s.skills.promptQueue.push(p); else s.skills.prompt = p;
}
function nextPrompt(s) {
  s.skills.prompt = s.skills.promptQueue.shift() || null;
  if (s.skills.prompt) s.skills.prompt.deadline = Date.now() + (s.skills.prompt.seconds || PROMPT_SECONDS) * 1000;
}
function addPoints(s, seat, sk) {
  const pts = s.skills.points[seat];
  if (pts >= POINT_CAP) return;
  s.skills.points[seat] = pts + 1;
  consume(sk, s, seat);
  banner(s, seat, sk, '获得1点点数');
  const redeem = findSkill(s.skills.instances[seat], 'threshold_redeem');
  if (!redeem) return;
  const inst = s.skills.instances[seat];
  if (pts + 1 >= 3 && !inst.redeemed3) {
    inst.redeemed3 = true;
    const pair = [spawnRank('A'), spawnRank('A')];
    for (const card of pair) give(s, seat, card);
    recordCardEffect(s, {kind: 'gain', seat, cards: pair, label: '获得对【A】', skillName: redeem.name});
    banner(s, seat, redeem, '获得对【A】');
  }
  if (pts + 1 >= 5 && !inst.redeemed5) {
    inst.redeemed5 = true;
    const card = spawnWild(s.bankLevel);
    give(s, seat, card);
    recordCardEffect(s, {kind: 'gain', seat, cards: [card], label: '获得【逢人配】', skillName: redeem.name});
    banner(s, seat, redeem, '获得一张【逢人配】级牌');
  }
}
export function afterPlaySkills(state, actorSeat, combo, playedCards) {
  const s = clone(state);
  if (!s.skills?.instances) return {state: s, deferred: false};
  const type = combo?.type;
  if (type && !s.skills.seenTypes.includes(type)) {
    s.skills.seenTypes.push(type);
    for (let seat = 0; seat < 4; seat++) {
      const sk = findSkill(s.skills.instances[seat], 'newtype_point');
      if (sk && alive(s, seat)) addPoints(s, seat, sk);
    }
  }
  if (type === COMBO.STRAIGHT) {
    const own = findSkill(s.skills.instances[actorSeat], 'own_straight_wild');
    if (own && alive(s, actorSeat)) {
      const card = spawnWild(s.bankLevel);
      give(s, actorSeat, card); consume(own, s, actorSeat);
      recordCardEffect(s, {kind: 'gain', seat: actorSeat, cards: [card], label: '获得【逢人配】', skillName: own.name});
      banner(s, actorSeat, own, '获得一张【逢人配】级牌');
    }
    for (let seat = 0; seat < 4; seat++) {
      const sk = findSkill(s.skills.instances[seat], 'steal_from_straight');
      if (seat === actorSeat || !sk || !alive(s, seat)) continue;
      enqueue(s, {kind: sk.key, seat, fromSeat: actorSeat, skillId: sk.id, skillName: sk.name,
        title: sk.name + '：选择顺子中的1张牌（可跳过）', cards: playedCards,
        cardIds: playedCards.map(c => c.id), max: 1, cancelable: true});
    }
  }
  if (type === COMBO.TRIPLE || type === COMBO.FULLHOUSE) {
    for (let seat = 0; seat < 4; seat++) {
      const sk = findSkill(s.skills.instances[seat], 'rush_refill');
      if (!sk || !alive(s, seat)) continue;
      const ranks = findExactPairRanks(s.hands[seat], s.bankLevel);
      if (!ranks.length) continue;
      const rank = ranks[Math.floor(Math.random() * ranks.length)];
      const card = spawnMatchingRank(s.hands[seat], rank);
      give(s, seat, card); consume(sk, s, seat);
      recordCardEffect(s, {kind: 'gain', seat, cards: [card], label: '对子补充至三张', skillName: sk.name});
      banner(s, seat, sk, '获得1张牌（对子补充至三张）');
    }
  }
  if ([COMBO.BOMB,COMBO.STRAIGHT_FLUSH,COMBO.JOKER_BOMB].includes(type)) {
    for (let seat = 0; seat < 4; seat++) {
      const sk = findSkill(s.skills.instances[seat], 'bomb_discard');
      if (!sk || !alive(s, seat) || !s.hands[seat].length) continue;
      enqueue(s, {kind: sk.key, seat, skillId: sk.id, skillName: sk.name,
        title: sk.name + '：选择弃置1张手牌', cancelable: false});
    }
  }
  return {state: s, deferred: !!s.skills.prompt};
}
export function afterPassSkills(state, seat) {
  const s = clone(state);
  const sk = findSkill(s.skills?.instances?.[seat], 'pass_point');
  if (sk && alive(s, seat)) addPoints(s, seat, sk);
  return {state: s, deferred: !!s.skills?.prompt};
}
export function afterDealSkills(state) {
  const s = clone(state);
  for (let seat = 0; seat < 4; seat++) {
    const sk = findSkill(s.skills?.instances?.[seat], 'opening_gift');
    if (!sk || !alive(s, seat) || s.skills.openingDone[seat]) continue;
    enqueue(s, {kind: sk.key, seat, skillId: sk.id, skillName: sk.name, seconds: PROMPT_SECONDS,
      title: sk.name + '：选择最多两张手牌交给一名玩家（可跳过）', max: 2, cancelable: true});
  }
  return s;
}
export const highQCards = hand => hand.filter(c => c.isJoker || (RANK_VALUE[c.rank] ?? -1) >= RANK_VALUE.Q);
const validTarget = (s, seat, target) => Number.isInteger(target) && target >= 0 && target < 4 && target !== seat && alive(s, target);
export function skillEligible(state, seat, skillId) {
  const no = reason => ({ok: false, reason});
  if (state.phase !== 'play') return no('非出牌阶段');
  if (!alive(state, seat)) return no('已出完或座位无效');
  const sk = byId(state.skills?.instances?.[seat], skillId);
  if (!sk) return no('无此技能');
  if (sk.type !== 'active') return no('被动技请等待触发');
  if (state.skills.prompt) return no('请先处理待确认技能');
  if (sk.usesLeft != null && sk.usesLeft <= 0) return no('次数用尽');
  if (state.currentSeat !== seat) return no('未轮到你');
  if (activeUsedThisTurn(state, seat)) return no('本回合已使用主动技能，每回合限1次');
  switch (sk.key) {
    case 'stamp_buy': if (state.skills.points[seat] < 2) return no('点数不足（至少2）'); break;
    case 'random_jqk': break;
    case 'seize_pass':
    case 'force_a2345':
      if (!state.lastCombo || state.lastComboSeat == null || state.lastComboSeat === seat) return no('需在压牌时使用');
      if (sk.key === 'seize_pass' && !state.played[state.lastComboSeat]?.length) return no('无可选牌');
      if (sk.key === 'force_a2345' && highQCards(state.hands[seat]).length < 3) return no('需要3张大于等于Q的牌');
      break;
    case 'cede_lead':
      if (state.lastCombo && state.lastComboSeat !== seat) return no('需拥有牌权（自由出牌）');
      if (state.hands[seat].length < 2) return no('需要至少2张手牌');
      if (![0,1,2,3].some(target => validTarget(state, seat, target))) return no('无可接权玩家');
      break;
    default: return no('未知主动技');
  }
  return {ok: true};
}
export function resolveSkillAction(state, seat, action = {}) {
  const fail = error => ({state, error});
  const s = clone(state);
  if (!s.skills || s.phase !== 'play') return fail('非出牌阶段');
  if (action.kind === 'activate') {
    const check = skillEligible(s, seat, action.skillId);
    if (!check.ok) return fail(check.reason);
    const sk = byId(s.skills.instances[seat], action.skillId);
    if (sk.key === 'random_jqk') {
      const card = spawnRank(['J','Q','K'][Math.floor(Math.random() * 3)]);
      give(s, seat, card); consume(sk, s, seat);
      recordCardEffect(s, {kind: 'gain', seat, cards: [card], label: '获得J/Q/K手牌', skillName: sk.name});
      banner(s, seat, sk, '随机获得1张J/Q/K手牌');
      return {state: s, error: null};
    }
    const p = {kind: sk.key, seat, skillId: sk.id, skillName: sk.name, cancelable: true, activeTurn: s.turnSerial ?? 0};
    if (sk.key === 'stamp_buy') {
      p.title = sk.name + '：选择获得的牌';
      p.options = [{id: 'SJ', label: '小王', cost: 2}, {id: 'BJ', label: '大王', cost: 3}, {id: 'wild', label: '逢人配', cost: 4}];
    } else if (sk.key === 'seize_pass') {
      p.fromSeat = s.lastComboSeat; p.cards = s.played[p.fromSeat];
      p.cardIds = p.cards.map(c => c.id); p.max = 2;
      p.title = sk.name + '：选择至多2张牌，然后跳过压牌';
    } else if (sk.key === 'force_a2345') {
      p.fromSeat = s.lastComboSeat; p.cards = highQCards(s.hands[seat]); p.max = 3;
      p.title = sk.name + '：选择弃置3张大于等于Q的牌';
    } else if (sk.key === 'cede_lead') {
      p.cards = sortHand(s.hands[seat], s.bankLevel).slice(-2);
      p.title = sk.name + '：自动弃置最大的2张牌，选择接权玩家';
    }
    enqueue(s, p);
    return {state: s, error: null};
  }
  const p = s.skills.prompt;
  if (!p || p.seat !== seat) return fail('无待处理技能');
  const sk = byId(s.skills.instances[seat], p.skillId);
  if (!sk || (sk.usesLeft != null && sk.usesLeft <= 0)) return fail('技能次数已用尽');
  if (action.kind === 'cancel' || action.cancel) {
    // A mandatory discard times out to a legal automatic choice, never a skipped effect.
    if (p.cancelable === false) return resolveSkillAction(state, seat, aiPromptAction(state, p));
    if (p.kind === 'opening_gift') {s.skills.openingDone[seat] = true; consume(sk, s, seat);}
    nextPrompt(s);
    return {state: s, error: null};
  }
  if (action.kind !== 'confirm') return fail('无效技能动作');
  if (sk.type === 'active' && (s.currentSeat !== seat || p.activeTurn !== (s.turnSerial ?? 0) || activeUsedThisTurn(s, seat))) return fail('主动技能确认已失效或本回合已使用');
  const ids = action.cardIds || (action.cardId ? [action.cardId] : []);
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) return fail('不能重复选择同一张牌');
  if (p.kind === 'stamp_buy') {
    const opt = action.option;
    const cost = STAMP_COST[opt];
    if (!cost || s.skills.points[seat] < cost) return fail('点数不足或选项无效');
    s.skills.points[seat] -= cost;
    const card = opt === 'wild' ? spawnWild(s.bankLevel) : spawnCard(opt, opt);
    give(s, seat, card); consume(sk, s, seat);
    recordCardEffect(s, {kind: 'gain', seat, cards: [card], label: '获得' + cardLabel(card), skillName: sk.name});
    banner(s, seat, sk, '获得 ' + cardLabel(card));
  } else if (p.kind === 'bomb_discard') {
    if (ids.length !== 1) return fail('请选择弃置1张手牌');
    const card = s.hands[seat].find(c => c.id === ids[0]);
    if (!card) return fail('手牌不匹配');
    take(s, seat, ids); consume(sk, s, seat);
    recordCardEffect(s, {kind: 'discard', seat, cards: [card], label: '弃置1张手牌', skillName: sk.name});
    banner(s, seat, sk, '弃置 ' + cardLabel(card));
  } else if (p.kind === 'steal_from_straight' || p.kind === 'seize_pass') {
    const max = p.kind === 'steal_from_straight' ? 1 : 2;
    if (ids.length > max || (p.kind === 'steal_from_straight' && ids.length !== 1)) return fail('所选牌数量不符合技能规则');
    if (s.lastComboSeat !== p.fromSeat || !s.lastCombo) return fail('上一手牌已失效');
    const pool = s.played[p.fromSeat] || [];
    const cards = ids.map(id => pool.find(c => c.id === id && p.cardIds.includes(id)));
    if (cards.some(c => !c)) return fail('所选牌不在上一手牌中');
    s.played[p.fromSeat] = pool.filter(c => !ids.includes(c.id));
    // Keep the combo type/size/rank as the comparison snapshot, even when cards are acquired.
    if (s.lastCombo.cards) s.lastCombo.cards = s.lastCombo.cards.filter(c => !ids.includes(c.id));
    for (const card of cards) give(s, seat, card);
    recordCardEffect(s, {kind: 'gain', seat, fromSeat: p.fromSeat, cards, label: '获得' + cards.length + '张牌', skillName: sk.name});
    consume(sk, s, seat); banner(s, seat, sk, '获得 ' + cards.map(cardLabel).join('、'));
    nextPrompt(s);
    return {state: s, error: null, forcePass: p.kind === 'seize_pass'};
  } else if (p.kind === 'force_a2345') {
    if (ids.length !== 3) return fail('须弃置3张牌');
    const pool = highQCards(s.hands[seat]);
    if (ids.some(id => !pool.some(c => c.id === id))) return fail('须选择3张大于等于Q的手牌');
    if (s.lastComboSeat !== p.fromSeat || !s.lastCombo) return fail('上一手牌已失效');
    const discarded = take(s, seat, ids);
    recordCardEffect(s, {kind: 'discard', seat, cards: discarded, label: '弃置3张Q以上手牌', skillName: sk.name});
    const fake = ['A','2','3','4','5'].map((rank, i) => spawnCard(rank, ['S','C','D','S','C'][i]));
    s.played[p.fromSeat] = fake; // Replace only the transformed play; the rest of the round stays visible.
    s.lastCombo = analyzeCombo(fake, s.bankLevel);
    s.passCount = 0;
    consume(sk, s, seat); banner(s, seat, sk, '将上一手牌变成【A2345】顺子');
  } else if (p.kind === 'cede_lead') {
    if (!validTarget(s, seat, action.targetSeat)) return fail('请选择其他未出完的玩家');
    const cards = sortHand(s.hands[seat], s.bankLevel).slice(-2);
    if (cards.length !== 2 || (s.lastCombo && s.lastComboSeat !== seat)) return fail('牌权或手牌已失效');
    take(s, seat, cards.map(c => c.id));
    recordCardEffect(s, {kind: 'discard', seat, cards, label: '弃置最大的2张牌', skillName: sk.name});
    s.lastCombo = null; s.lastComboSeat = null; s.passCount = 0;
    consume(sk, s, seat); // Spend the departing player's turn, not the recipient's.
    beginPlayTurn(s, action.targetSeat); s.leadSeat = action.targetSeat;
    s.skills.pendingTurn = null;
    banner(s, seat, sk, '弃置 ' + cards.map(cardLabel).join('、') + '，将牌权交给 ' + seatLabel(s, action.targetSeat));
  } else if (p.kind === 'opening_gift') {
    if (ids.length > 2) return fail('最多交出2张牌');
    if (ids.length && !validTarget(s, seat, action.targetSeat)) return fail('请选择其他玩家');
    if (ids.some(id => !s.hands[seat].some(c => c.id === id))) return fail('手牌不匹配');
    const cards = take(s, seat, ids);
    for (const card of cards) give(s, action.targetSeat, card);
    recordCardEffect(s, {kind: 'transfer', seat, targetSeat: action.targetSeat, cards, label: '交出' + cards.length + '张手牌', skillName: sk.name});
    consume(sk, s, seat); s.skills.openingDone[seat] = true;
    if (cards.length) banner(s, seat, sk, '将' + cards.length + '张手牌交给 ' + seatLabel(s, action.targetSeat));
  } else return fail('未知技能动作');
  nextPrompt(s);
  return {state: s, error: null};
}

/** Deterministic skill-aware decisions: no random cancellation or unimplemented actives. */
function cardUtility(s, seat, card) {
  if (isWild(card, s.bankLevel)) return 100;
  if (card.isJoker) return card.suit === 'BJ' ? 85 : 80;
  const count = s.hands[seat].filter(c => c.rank === card.rank && !isWild(c, s.bankLevel)).length;
  return count * 15 + tributeStrength(card, s.bankLevel) / 100;
}
function unwantedCards(s, seat) {
  const hand = s.hands[seat];
  return hand.slice().sort((a, b) => cardUtility(s, seat, a) - cardUtility(s, seat, b));
}
function aiPromptAction(s, p) {
  const seat = p.seat;
  if (p.kind === 'bomb_discard') {
    const card = unwantedCards(s, seat)[0];
    return card ? {kind: 'confirm', cardId: card.id} : {kind: 'cancel'};
  }
  if (p.kind === 'steal_from_straight' || p.kind === 'seize_pass') {
    const cards = (s.played[p.fromSeat] || []).filter(c => p.cardIds.includes(c.id))
      .sort((a, b) => cardUtility(s, seat, b) - cardUtility(s, seat, a));
    const count = p.kind === 'seize_pass' ? Math.min(2, cards.length) : 1;
    return cards.length ? {kind: 'confirm', cardIds: cards.slice(0, count).map(c => c.id)} : {kind: 'cancel'};
  }
  if (p.kind === 'opening_gift') {
    const opponents = [0,1,2,3].filter(i => validTarget(s, seat, i) && i % 2 !== seat % 2)
      .sort((a,b) => s.hands[b].length - s.hands[a].length);
    const targetSeat = opponents[0] ?? [0,1,2,3].find(i => validTarget(s, seat, i));
    if (targetSeat == null) return {kind: 'cancel'};
    return {kind: 'confirm', targetSeat, cardIds: unwantedCards(s, seat).slice(0, 2).map(c => c.id)};
  }
  if (p.kind === 'stamp_buy') {
    const pts = s.skills.points[seat];
    return {kind: 'confirm', option: pts >= 4 ? 'wild' : pts >= 3 ? 'BJ' : 'SJ'};
  }
  if (p.kind === 'force_a2345') {
    const cards = highQCards(s.hands[seat]).sort((a,b) => tributeStrength(a, s.bankLevel) - tributeStrength(b, s.bankLevel));
    return {kind: 'confirm', cardIds: cards.slice(0, 3).map(c => c.id)};
  }
  if (p.kind === 'cede_lead') {
    const partner = (seat + 2) % 4;
    const targetSeat = validTarget(s, seat, partner) ? partner : [0,1,2,3].find(i => validTarget(s, seat, i));
    return targetSeat == null ? {kind: 'cancel'} : {kind: 'confirm', targetSeat};
  }
  return {kind: 'cancel'};
}
function shouldUse(s, seat, sk) {
  const prev = s.lastComboSeat === seat ? null : s.lastCombo;
  if (sk.key === 'stamp_buy' || sk.key === 'random_jqk') return true;
  const choice = aiChoosePlay(s.hands[seat], prev, s.bankLevel, {seat, lastComboSeat: s.lastComboSeat});
  if (sk.key === 'cede_lead') {
    // Avoid throwing away a hand that can already be played out normally.
    const canFinish = aiHelpers.findLeadingPlays(s.hands[seat], s.bankLevel).some(p => p.cards.length === s.hands[seat].length);
    return !canFinish || s.hands[seat].length === 2;
  }
  if (choice.action === 'play' && choice.cards.length === s.hands[seat].length) return false;
  if (sk.key === 'seize_pass') {
    return choice.action === 'pass' || s.played[s.lastComboSeat].some(c => cardUtility(s, seat, c) >= 30);
  }
  if (sk.key === 'force_a2345') {
    if (s.lastComboSeat % 2 === seat % 2) return false;
    const costs = highQCards(s.hands[seat]).slice().sort((a,b) => tributeStrength(a,s.bankLevel)-tributeStrength(b,s.bankLevel)).slice(0,3);
    const rest = s.hands[seat].filter(c => !costs.some(x => x.id === c.id));
    if (!rest.length) return true;
    const lowStraight = {type: COMBO.STRAIGHT, rank: '5', size: 5, power: 0, meta: {low: 'A'}};
    const follow = aiChoosePlay(rest, lowStraight, s.bankLevel, {seat, lastComboSeat: s.lastComboSeat});
    return follow.action === 'play' || choice.action === 'pass';
  }
  return false;
}
export function runAISkills(state) {
  let s = clone(state);
  if (!s.skills) return s;
  if (s.phase === 'skill_pick') {
    for (let seat = 0; seat < 4; seat++) if (s.seats[seat]?.isAI && !s.skills.chosen[seat]) s = autoPickSkill(s, seat).state;
    return s;
  }
  if (s.skills.prompt) {
    if (!s.seats[s.skills.prompt.seat]?.isAI) return s;
    const seat = s.skills.prompt.seat;
    let r = resolveSkillAction(s, seat, aiPromptAction(s, s.skills.prompt));
    // A stale optional prompt must never deadlock the game.
    if (r.error) r = resolveSkillAction(s, seat, {kind: 'cancel'});
    if (r.forcePass) r.state._skillForcePassSeat = seat;
    return r.state;
  }
  const seat = s.currentSeat;
  if (s.phase !== 'play' || !s.seats[seat]?.isAI || !alive(s, seat)) return s;
  for (const sk of s.skills.instances[seat]?.skills || []) {
    if (!skillEligible(s, seat, sk.id).ok || !shouldUse(s, seat, sk)) continue;
    let r = resolveSkillAction(s, seat, {kind: 'activate', skillId: sk.id});
    if (r.error) continue;
    s = r.state;
    if (s.skills.prompt) {
      r = resolveSkillAction(s, seat, aiPromptAction(s, s.skills.prompt));
      if (r.error) r = resolveSkillAction(s, seat, {kind: 'cancel'});
      s = r.state;
      if (r.forcePass) s._skillForcePassSeat = seat;
    }
    return s;
  }
  return s;
}
export function clearSkillPointsOnSettle(state) {
  const s = clone(state);
  if (s.skills) {s.skills.points = [0,0,0,0]; s.skills.prompt = null; s.skills.promptQueue = []; s.skills.pendingTurn = null;}
  return s;
}
export {PICK_SECONDS, PICK_PREVIEW_SECONDS, PROMPT_SECONDS, STAMP_COST, POINT_CAP};
