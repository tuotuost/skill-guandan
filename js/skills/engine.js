/**
 * Skill Guandan runtime: pick phase, instances, triggers, effects.
 * Classic rules stay in game.js; this layer mutates hands / lead / prompts on top.
 */

import {
  createCard, sortHand, SUITS, RANKS, RANK_VALUE, cardLabel, isWild,
} from '../cards.js';
import { COMBO, analyzeCombo } from '../rules.js';
import { getGroup, dealSkillOffers } from './catalog.js';

const POINT_CAP = 5;
const STAMP_COST = { SJ: 2, BJ: 3, wild: 4 };
const PICK_SECONDS = 15;
const PROMPT_SECONDS = 12;

let _spawn = 900;

export function spawnCard(rank, suit) {
  return createCard(rank, suit, _spawn++);
}

export function spawnWild(levelRank) {
  return spawnCard(levelRank, 'H');
}

export function spawnRank(rank) {
  const suit = SUITS[Math.floor(Math.random() * 4)];
  return spawnCard(rank, suit);
}

/** Ranks that appear exactly twice in hand (natural non-joker cards). */
export function findExactPairRanks(hand) {
  const counts = {};
  for (const c of hand || []) {
    if (c.isJoker || c.suit === 'BJ' || c.suit === 'SJ') continue;
    if (!c.rank) continue;
    counts[c.rank] = (counts[c.rank] || 0) + 1;
  }
  return Object.keys(counts).filter((r) => counts[r] === 2);
}

/** Spawn one card of `rank`, preferring a suit not already held. */
export function spawnMatchingRank(hand, rank) {
  const held = new Set(
    (hand || []).filter((c) => c.rank === rank && !c.isJoker).map((c) => c.suit),
  );
  const free = SUITS.filter((s) => !held.has(s));
  const suit = (free.length ? free : SUITS)[Math.floor(Math.random() * (free.length || SUITS.length))];
  return spawnCard(rank, suit);
}

export function emptySkillsState() {
  return {
    offered: [[], [], [], []],
    chosen: [null, null, null, null],
    pickDeadline: null,
    instances: [null, null, null, null],
    points: [0, 0, 0, 0],
    seenTypes: [],
    consec: { type: null, count: 0 },
    banners: [],
    prompt: null,
    promptQueue: [],
    openingDone: [false, false, false, false],
  };
}

export function beginSkillPick(state, rng = Math.random) {
  const s = clone(state);
  s.skills = emptySkillsState();
  s.skills.offered = dealSkillOffers(rng);
  s.skills.chosen = [null, null, null, null];
  s.skills.pickDeadline = Date.now() + PICK_SECONDS * 1000;
  s.phase = 'skill_pick';
  s.message = '请选择技能组（15秒）';
  return s;
}

export function pickSkillGroup(state, seat, groupId) {
  const s = clone(state);
  if (s.phase !== 'skill_pick') return { state: s, error: '非选组阶段' };
  if (s.skills.chosen[seat]) return { state: s, error: '已选择' };
  const offer = s.skills.offered[seat] || [];
  if (!offer.includes(groupId)) return { state: s, error: '不在可选列表' };
  s.skills.chosen[seat] = groupId;
  s.message = `${seatLabel(s, seat)} 已选技能组`;
  return { state: s, error: null };
}

/** AI / timeout: pick first offered group. */
export function autoPickSkill(state, seat) {
  const offer = state.skills?.offered?.[seat];
  if (!offer?.length || state.skills.chosen[seat]) {
    return { state, error: null };
  }
  // Prefer groups with active or refill for slightly interesting play
  const prefer = ['G05', 'G01', 'G02', 'G08', 'G04', 'G06', 'G07'];
  const id = prefer.find((g) => offer.includes(g)) || offer[0];
  return pickSkillGroup(state, seat, id);
}

export function autoPickAllPending(state) {
  let s = state;
  for (let i = 0; i < 4; i++) {
    if (!s.skills?.chosen?.[i]) {
      const r = autoPickSkill(s, i);
      s = r.state;
    }
  }
  return s;
}

export function allSkillsPicked(state) {
  return state.skills?.chosen?.every(Boolean);
}

export function materializeInstances(state) {
  const s = clone(state);
  for (let seat = 0; seat < 4; seat++) {
    const gid = s.skills.chosen[seat];
    const group = getGroup(gid);
    if (!group) {
      s.skills.instances[seat] = null;
      continue;
    }
    s.skills.instances[seat] = {
      groupId: group.id,
      groupName: group.name,
      skills: group.skills.map((sk) => ({
        id: sk.id,
        name: sk.name,
        text: sk.text,
        type: sk.type,
        key: sk.key,
        icon: sk.icon,
        hue: sk.hue,
        usesLeft: sk.uses == null ? null : sk.uses,
        maxUses: sk.uses,
      })),
    };
  }
  s.skills.points = [0, 0, 0, 0];
  s.skills.seenTypes = [];
  s.skills.consec = { type: null, count: 0 };
  s.skills.banners = [];
  s.skills.prompt = null;
  s.skills.promptQueue = [];
  s.skills.openingDone = [false, false, false, false];
  return s;
}

function seatLabel(state, seat) {
  return state.seats[seat]?.name || `座位${seat + 1}`;
}

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

function findSkill(inst, key) {
  if (!inst) return null;
  return inst.skills.find((sk) => sk.key === key && (sk.usesLeft == null || sk.usesLeft > 0)) || null;
}

function findSkillById(inst, skillId) {
  if (!inst) return null;
  return inst.skills.find((sk) => sk.id === skillId) || null;
}

function consumeUse(sk) {
  if (sk.usesLeft == null) return;
  sk.usesLeft = Math.max(0, sk.usesLeft - 1);
}

function addBanner(s, text) {
  s.skills.banners = [...(s.skills.banners || []).slice(-8), {
    id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    text,
    at: Date.now(),
  }];
  s.message = text.replace(/【/g, '【').slice(0, 80);
}

function giveCard(s, seat, card, reason) {
  s.hands[seat] = sortHand([...s.hands[seat], card], s.bankLevel);
  return card;
}

function takeFromHand(s, seat, cardIds) {
  const set = new Set(cardIds);
  const taken = s.hands[seat].filter((c) => set.has(c.id));
  s.hands[seat] = s.hands[seat].filter((c) => !set.has(c.id));
  return taken;
}

function enqueuePrompt(s, prompt) {
  const p = {
    ...prompt,
    deadline: Date.now() + (prompt.seconds || PROMPT_SECONDS) * 1000,
  };
  if (!s.skills.prompt) s.skills.prompt = p;
  else s.skills.promptQueue.push(p);
}

function nextPrompt(s) {
  if (s.skills.promptQueue?.length) {
    s.skills.prompt = s.skills.promptQueue.shift();
  } else {
    s.skills.prompt = null;
  }
}

function addPoints(s, seat, sk, n = 1) {
  const before = s.skills.points[seat] || 0;
  if (before >= POINT_CAP) return 0;
  const gain = Math.min(n, POINT_CAP - before);
  s.skills.points[seat] = before + gain;
  if (sk && sk.usesLeft != null) consumeUse(sk);
  addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '蓄力'}】获得 ${gain} 点`);
  return gain;
}

function tryThresholdRedeem(s, seat) {
  const inst = s.skills.instances[seat];
  if (!inst) return;
  const has = inst.skills.some((sk) =>
    sk.key === 'threshold_redeem' || sk.key === 'pass_point_redeem');
  if (!has) return;
  const pts = s.skills.points[seat] || 0;
  // Redeem once per threshold crossing tracked via flags on instance
  inst._redeemed3 ||= false;
  inst._redeemed5 ||= false;
  if (pts >= 3 && !inst._redeemed3) {
    inst._redeemed3 = true;
    const card = spawnRank('A');
    giveCard(s, seat, card);
    addBanner(s, `${seatLabel(s, seat)} 使用【印记】获得 ${cardLabel(card)}`);
  }
  if (pts >= 5 && !inst._redeemed5) {
    inst._redeemed5 = true;
    const card = spawnWild(s.bankLevel);
    giveCard(s, seat, card);
    addBanner(s, `${seatLabel(s, seat)} 使用【印记】获得 逢人配`);
  }
}

/**
 * After a successful play — run passive triggers. May set prompt.
 * @returns {{ state, deferred: boolean }} deferred=true if a prompt blocks AI/next
 */
export function afterPlaySkills(state, actorSeat, combo, playedCards) {
  let s = clone(state);
  if (!s.skills?.instances) return { state: s, deferred: false };

  const type = combo?.type;
  const isBomb = type === COMBO.BOMB || type === COMBO.STRAIGHT_FLUSH || type === COMBO.JOKER_BOMB;
  const isStraight = type === COMBO.STRAIGHT;
  const isFullhouse = type === COMBO.FULLHOUSE;

  // consecutive same type (G09)
  if (type) {
    if (s.skills.consec.type === type) s.skills.consec.count += 1;
    else s.skills.consec = { type, count: 1 };
  }

  // new combo type points
  if (type && !s.skills.seenTypes.includes(type)) {
    s.skills.seenTypes.push(type);
    for (let seat = 0; seat < 4; seat++) {
      const inst = s.skills.instances[seat];
      const sk = findSkill(inst, 'newtype_point');
      if (sk) {
        addPoints(s, seat, sk, 1);
        tryThresholdRedeem(s, seat);
      }
    }
  }

  // own straight → wild
  if (isStraight) {
    const inst = s.skills.instances[actorSeat];
    const sk = findSkill(inst, 'own_straight_wild');
    if (sk) {
      const card = spawnWild(s.bankLevel);
      giveCard(s, actorSeat, card);
      consumeUse(sk);
      addBanner(s, `${seatLabel(s, actorSeat)} 使用【${sk.name}】获得 逢人配`);
    }
  }

  // others' straight → steal prompt
  if (isStraight) {
    for (let seat = 0; seat < 4; seat++) {
      if (seat === actorSeat) continue;
      const inst = s.skills.instances[seat];
      const sk = findSkill(inst, 'steal_from_straight');
      if (!sk) continue;
      enqueuePrompt(s, {
        kind: 'steal_from_straight',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】请选择要获得的一张牌`,
        cardIds: playedCards.map((c) => c.id),
        cards: playedCards,
        cancelable: true,
        seconds: PROMPT_SECONDS,
      });
    }
  }

  // fullhouse → rush: extend a random pair in hand to three-of-a-kind
  if (isFullhouse) {
    for (let seat = 0; seat < 4; seat++) {
      const inst = s.skills.instances[seat];
      const sk = findSkill(inst, 'rush_refill');
      if (!sk) continue;
      const pairRanks = findExactPairRanks(s.hands[seat] || []);
      if (!pairRanks.length) continue; // no pair → no trigger, no consume
      const rank = pairRanks[Math.floor(Math.random() * pairRanks.length)];
      const card = spawnMatchingRank(s.hands[seat], rank);
      giveCard(s, seat, card);
      consumeUse(sk);
      addBanner(s, `${seatLabel(s, seat)} 使用【${sk.name}】获得 ${cardLabel(card)}（${rank} 对→三张）`);
    }
  }

  // bomb → discard prompt + loot JQK
  if (isBomb) {
    for (let seat = 0; seat < 4; seat++) {
      const inst = s.skills.instances[seat];
      const loot = findSkill(inst, 'bomb_loot_jqk');
      if (loot) {
        const r = ['J', 'Q', 'K'][Math.floor(Math.random() * 3)];
        const card = spawnRank(r);
        giveCard(s, seat, card);
        consumeUse(loot);
        addBanner(s, `${seatLabel(s, seat)} 使用【${loot.name}】获得 ${cardLabel(card)}`);
      }
      const disc = findSkill(inst, 'bomb_discard');
      if (disc && (s.hands[seat]?.length || 0) > 0) {
        enqueuePrompt(s, {
          kind: 'bomb_discard',
          seat,
          skillId: disc.id,
          skillName: disc.name,
          title: `【${disc.name}】请选择弃掉的一张牌`,
          cancelable: true,
          seconds: PROMPT_SECONDS,
        });
      }
    }
  }

  // G09 wind upgrade after 3 consecutive same type
  if (s.skills.consec.count >= 3 && s.skills.consec.type) {
    for (let seat = 0; seat < 4; seat++) {
      const inst = s.skills.instances[seat];
      const sk = findSkill(inst, 'wind_upgrade');
      if (!sk) continue;
      const hand = s.hands[seat] || [];
      if (hand.length < 2) continue;
      const sorted = sortHand(hand, s.bankLevel);
      const victims = sorted.slice(0, 2);
      const labels = [];
      for (const old of victims) {
        if (old.isJoker) continue;
        const idx = RANK_VALUE[old.rank];
        if (idx == null || idx >= RANKS.length - 1) continue;
        const nextRank = RANKS[idx + 1];
        s.hands[seat] = s.hands[seat].filter((c) => c.id !== old.id);
        const neu = spawnCard(nextRank, old.suit);
        giveCard(s, seat, neu);
        labels.push(`${cardLabel(old)}→${cardLabel(neu)}`);
      }
      if (labels.length) {
        addBanner(s, `${seatLabel(s, seat)} 使用【${sk.name}】${labels.join('、')}`);
        // reset streak so it can fire again later
        s.skills.consec.count = 0;
      }
    }
  }

  return { state: s, deferred: !!s.skills.prompt };
}

/** After a successful pass. */
export function afterPassSkills(state, seat) {
  let s = clone(state);
  if (!s.skills?.instances) return { state: s, deferred: false };
  const inst = s.skills.instances[seat];
  const skPass = findSkill(inst, 'pass_point') || findSkill(inst, 'pass_point_redeem');
  if (skPass) {
    addPoints(s, seat, skPass, 1);
    tryThresholdRedeem(s, seat);
  }
  // G01a uses pass_point with uses=5; G16/G18 use pass_point_redeem
  return { state: s, deferred: !!s.skills.prompt };
}

/** After cards dealt / play about to start — queue opening gift. */
export function afterDealSkills(state) {
  let s = clone(state);
  if (!s.skills?.instances) return s;
  for (let seat = 0; seat < 4; seat++) {
    const inst = s.skills.instances[seat];
    const sk = findSkill(inst, 'opening_gift');
    if (!sk || s.skills.openingDone[seat]) continue;
    enqueuePrompt(s, {
      kind: 'opening_gift',
      seat,
      skillId: sk.id,
      skillName: sk.name,
      title: `【${sk.name}】可选最多 2 张送给一人（可跳过）`,
      cancelable: true,
      seconds: 15,
    });
  }
  return s;
}

export function skillEligible(state, seat, skillId) {
  if (state.phase !== 'play') return { ok: false, reason: '非出牌阶段' };
  const inst = state.skills?.instances?.[seat];
  const sk = findSkillById(inst, skillId);
  if (!sk) return { ok: false, reason: '无此技能' };
  if (sk.usesLeft != null && sk.usesLeft <= 0) return { ok: false, reason: '次数用尽' };
  if (sk.type === 'active' && state.currentSeat !== seat) {
    return { ok: false, reason: '未轮到你' };
  }

  switch (sk.key) {
    case 'stamp_buy': {
      const pts = state.skills.points[seat] || 0;
      if (pts < 2) return { ok: false, reason: '点数不足（至少 2）' };
      return { ok: true };
    }
    case 'seize_pass': {
      if (!state.lastCombo || state.lastComboSeat === seat) {
        return { ok: false, reason: '需在跟牌时使用' };
      }
      const cards = state.played[state.lastComboSeat] || [];
      if (!cards.length) return { ok: false, reason: '无可截牌' };
      return { ok: true };
    }
    case 'force_a2345': {
      if (!state.lastCombo || state.lastComboSeat == null) {
        return { ok: false, reason: '场上无刚出牌' };
      }
      const hand = state.hands[seat] || [];
      const hi = hand.filter((c) => !c.isJoker && (RANK_VALUE[c.rank] ?? -1) >= RANK_VALUE.Q);
      if (hi.length < 3) return { ok: false, reason: '需要 3 张≥Q 的牌' };
      return { ok: true };
    }
    case 'cede_lead': {
      const free = !state.lastCombo || state.lastComboSeat === seat;
      if (!free && state.leadSeat !== seat) {
        // must have lead / free play right
      }
      if (state.currentSeat !== seat) return { ok: false, reason: '未轮到' };
      if (state.lastCombo && state.lastComboSeat !== seat) {
        return { ok: false, reason: '需有牌权（自由出牌）' };
      }
      if ((state.hands[seat] || []).length < 2) return { ok: false, reason: '牌不足' };
      return { ok: true };
    }
    case 'opening_gift':
      return { ok: true };
    default:
      if (sk.type === 'active') return { ok: true };
      return { ok: false, reason: '被动技请等待触发' };
  }
}

/**
 * Confirm / resolve skill prompt or active activation.
 * payload varies by kind.
 */
export function resolveSkillAction(state, seat, action) {
  let s = clone(state);
  const { kind } = action;

  // Active skills started by player (not from prompt queue)
  if (kind === 'activate') {
    const skillId = action.skillId;
    const check = skillEligible(s, seat, skillId);
    if (!check.ok) return { state: s, error: check.reason };
    const inst = s.skills.instances[seat];
    const sk = findSkillById(inst, skillId);

    if (sk.key === 'stamp_buy') {
      enqueuePrompt(s, {
        kind: 'stamp_buy',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】选择生成：小王(2)/大王(3)/配(4)`,
        options: [
          { id: 'SJ', label: '小王', cost: STAMP_COST.SJ },
          { id: 'BJ', label: '大王', cost: STAMP_COST.BJ },
          { id: 'wild', label: '逢人配', cost: STAMP_COST.wild },
        ],
        cancelable: true,
        seconds: PROMPT_SECONDS,
      });
      return { state: s, error: null };
    }

    if (sk.key === 'seize_pass') {
      const from = s.lastComboSeat;
      const cards = s.played[from] || [];
      enqueuePrompt(s, {
        kind: 'seize_pass',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】选择最多 2 张截取`,
        cards,
        cardIds: cards.map((c) => c.id),
        max: 2,
        cancelable: true,
        seconds: PROMPT_SECONDS,
      });
      return { state: s, error: null };
    }

    if (sk.key === 'force_a2345') {
      enqueuePrompt(s, {
        kind: 'force_a2345',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】选择弃掉的 3 张≥Q`,
        cancelable: true,
        seconds: PROMPT_SECONDS,
      });
      return { state: s, error: null };
    }

    if (sk.key === 'cede_lead') {
      enqueuePrompt(s, {
        kind: 'cede_lead',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】弃两张最大并指定接权玩家`,
        cancelable: true,
        seconds: PROMPT_SECONDS,
      });
      return { state: s, error: null };
    }

    if (sk.key === 'opening_gift') {
      enqueuePrompt(s, {
        kind: 'opening_gift',
        seat,
        skillId: sk.id,
        skillName: sk.name,
        title: `【${sk.name}】可选最多 2 张送给一人`,
        cancelable: true,
        seconds: 15,
      });
      return { state: s, error: null };
    }

    return { state: s, error: '无法发动' };
  }

  // Resolving current prompt
  const prompt = s.skills.prompt;
  if (!prompt || prompt.seat !== seat) {
    return { state: s, error: '无待处理技能' };
  }
  if (action.kind === 'cancel' || action.cancel) {
    // still consume for some? design: cancelable passives don't consume
    nextPrompt(s);
    return { state: s, error: null };
  }

  const inst = s.skills.instances[seat];
  const sk = findSkillById(inst, prompt.skillId);

  if (prompt.kind === 'stamp_buy') {
    const opt = action.option || action.choice;
    const cost = STAMP_COST[opt];
    if (!cost) return { state: s, error: '选项无效' };
    if ((s.skills.points[seat] || 0) < cost) return { state: s, error: '点数不足' };
    s.skills.points[seat] -= cost;
    let card;
    if (opt === 'SJ') card = spawnCard('SJ', 'SJ');
    else if (opt === 'BJ') card = spawnCard('BJ', 'BJ');
    else card = spawnWild(s.bankLevel);
    giveCard(s, seat, card);
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '印牌'}】获得 ${cardLabel(card)}`);
    nextPrompt(s);
    return { state: s, error: null };
  }

  if (prompt.kind === 'steal_from_straight') {
    const cardId = action.cardId || (action.cardIds || [])[0];
    const fromSeat = s.lastComboSeat;
    const pool = s.played[fromSeat] || [];
    const card = pool.find((c) => c.id === cardId);
    if (!card) return { state: s, error: '请选择一张牌' };
    s.played[fromSeat] = pool.filter((c) => c.id !== cardId);
    // Also patch lastCombo.cards if present
    if (s.lastCombo?.cards) {
      s.lastCombo.cards = s.lastCombo.cards.filter((c) => c.id !== cardId);
    }
    giveCard(s, seat, card);
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '牵羊'}】获得 ${cardLabel(card)}`);
    nextPrompt(s);
    return { state: s, error: null };
  }

  if (prompt.kind === 'bomb_discard') {
    const cardId = action.cardId || (action.cardIds || [])[0];
    const card = (s.hands[seat] || []).find((c) => c.id === cardId);
    if (!card) return { state: s, error: '请选择弃牌' };
    takeFromHand(s, seat, [cardId]);
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '炸影'}】失去 ${cardLabel(card)}`);
    nextPrompt(s);
    return { state: s, error: null };
  }

  if (prompt.kind === 'seize_pass') {
    const ids = (action.cardIds || []).slice(0, 2);
    const from = s.lastComboSeat;
    const pool = s.played[from] || [];
    const taken = [];
    for (const id of ids) {
      const c = pool.find((x) => x.id === id);
      if (c) taken.push(c);
    }
    if (!taken.length) return { state: s, error: '请选择牌' };
    const takeIds = new Set(taken.map((c) => c.id));
    s.played[from] = pool.filter((c) => !takeIds.has(c.id));
    for (const c of taken) giveCard(s, seat, c);
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '夺权'}】获得 ${taken.map(cardLabel).join('、')}`);
    nextPrompt(s);
    // Force pass for this seat
    return { state: s, error: null, forcePass: true };
  }

  if (prompt.kind === 'force_a2345') {
    const ids = action.cardIds || [];
    if (ids.length !== 3) return { state: s, error: '须弃 3 张' };
    const hand = s.hands[seat] || [];
    const cards = ids.map((id) => hand.find((c) => c.id === id));
    if (cards.some((c) => !c)) return { state: s, error: '手牌不匹配' };
    if (cards.some((c) => c.isJoker || (RANK_VALUE[c.rank] ?? -1) < RANK_VALUE.Q)) {
      return { state: s, error: '须为点数≥Q' };
    }
    takeFromHand(s, seat, ids);
    const fake = [
      spawnCard('A', 'S'),
      spawnCard('2', 'H'),
      spawnCard('3', 'C'),
      spawnCard('4', 'D'),
      spawnCard('5', 'S'),
    ];
    const from = s.lastComboSeat;
    s.played = [[], [], [], []];
    s.played[from] = fake;
    const combo = analyzeCombo(fake, s.bankLevel);
    s.lastCombo = combo;
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '改型'}】将牌型改为 A2345 顺`);
    nextPrompt(s);
    return { state: s, error: null };
  }

  if (prompt.kind === 'cede_lead') {
    const target = action.targetSeat;
    if (target == null || target === seat || target < 0 || target > 3) {
      return { state: s, error: '请指定接权玩家' };
    }
    if (s.finished[target]) return { state: s, error: '对方已出完' };
    const hand = sortHand(s.hands[seat] || [], s.bankLevel).slice().reverse();
    if (hand.length < 2) return { state: s, error: '牌不足' };
    const drop = hand.slice(0, 2);
    takeFromHand(s, seat, drop.map((c) => c.id));
    s.lastCombo = null;
    s.lastComboSeat = null;
    s.passCount = 0;
    s.leadSeat = target;
    s.currentSeat = target;
    s.played = [[], [], [], []];
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '让权'}】将牌权交给 ${seatLabel(s, target)}`);
    s.skills.openingDone[seat] = true;
    nextPrompt(s);
    return { state: s, error: null };
  }

  if (prompt.kind === 'opening_gift') {
    const ids = (action.cardIds || []).slice(0, 2);
    const target = action.targetSeat;
    s.skills.openingDone[seat] = true;
    if (!ids.length || target == null) {
      // skip
      if (sk) consumeUse(sk);
      nextPrompt(s);
      return { state: s, error: null };
    }
    if (target === seat) return { state: s, error: '不能送给自己' };
    const taken = takeFromHand(s, seat, ids);
    if (taken.length !== ids.length) return { state: s, error: '手牌不匹配' };
    for (const c of taken) giveCard(s, target, c);
    if (sk) consumeUse(sk);
    addBanner(s, `${seatLabel(s, seat)} 使用【${sk?.name || '馈赠'}】送给 ${seatLabel(s, target)} ${taken.map(cardLabel).join('、')}`);
    nextPrompt(s);
    return { state: s, error: null };
  }

  return { state: s, error: '未知技能动作' };
}

/** Simple AI: auto-resolve or cancel prompts; rarely use actives. */
export function runAISkills(state) {
  let s = clone(state);
  if (!s.skills) return s;

  // Skill pick
  if (s.phase === 'skill_pick') {
    for (let i = 0; i < 4; i++) {
      if (!s.skills.chosen[i] && s.seats[i]?.isAI) {
        s = autoPickSkill(s, i).state;
      }
    }
    return s;
  }

  // Prompt for AI seat
  const prompt = s.skills.prompt;
  if (prompt && s.seats[prompt.seat]?.isAI) {
    const r = aiResolvePrompt(s, prompt);
    s = r.state;
    if (r.forcePass) {
      // caller should pass — mark
      s._skillForcePassSeat = prompt.seat;
    }
    return s;
  }

  // Active skills on AI turn (simple)
  if (s.phase === 'play' && s.seats[s.currentSeat]?.isAI && !s.skills.prompt) {
    const seat = s.currentSeat;
    const inst = s.skills.instances[seat];
    if (!inst) return s;
    for (const sk of inst.skills) {
      if (sk.type !== 'active') continue;
      if (sk.usesLeft != null && sk.usesLeft <= 0) continue;
      const el = skillEligible(s, seat, sk.id);
      if (!el.ok) continue;
      // stamp_buy if points >= 4
      if (sk.key === 'stamp_buy' && (s.skills.points[seat] || 0) >= 4) {
        let r = resolveSkillAction(s, seat, { kind: 'activate', skillId: sk.id });
        s = r.state;
        if (s.skills.prompt?.kind === 'stamp_buy') {
          r = resolveSkillAction(s, seat, { kind: 'confirm', option: 'wild' });
          s = r.state;
        }
        return s;
      }
      // seize once if following and last has ≥1
      if (sk.key === 'seize_pass' && Math.random() < 0.35) {
        let r = resolveSkillAction(s, seat, { kind: 'activate', skillId: sk.id });
        s = r.state;
        if (s.skills.prompt?.kind === 'seize_pass') {
          const cards = s.skills.prompt.cards || [];
          const pick = cards.slice(0, Math.min(2, cards.length)).map((c) => c.id);
          r = resolveSkillAction(s, seat, { kind: 'confirm', cardIds: pick });
          s = r.state;
          if (r.forcePass) s._skillForcePassSeat = seat;
        }
        return s;
      }
    }
  }

  return s;
}

function aiResolvePrompt(s, prompt) {
  const seat = prompt.seat;
  if (prompt.kind === 'steal_from_straight') {
    const cards = prompt.cards || [];
    // take highest
    const sorted = cards.slice().sort((a, b) => (RANK_VALUE[b.rank] || 0) - (RANK_VALUE[a.rank] || 0));
    const card = sorted[0];
    if (!card) return resolveSkillAction(s, seat, { kind: 'cancel' });
    return resolveSkillAction(s, seat, { kind: 'confirm', cardId: card.id });
  }
  if (prompt.kind === 'bomb_discard') {
    const hand = sortHand(s.hands[seat] || [], s.bankLevel);
    const card = hand[0];
    if (!card) return resolveSkillAction(s, seat, { kind: 'cancel' });
    // AI often cancels to keep cards
    if (Math.random() < 0.4) return resolveSkillAction(s, seat, { kind: 'cancel' });
    return resolveSkillAction(s, seat, { kind: 'confirm', cardId: card.id });
  }
  if (prompt.kind === 'opening_gift') {
    // skip
    return resolveSkillAction(s, seat, { kind: 'cancel' });
  }
  if (prompt.kind === 'stamp_buy') {
    const pts = s.skills.points[seat] || 0;
    const opt = pts >= 4 ? 'wild' : pts >= 3 ? 'BJ' : pts >= 2 ? 'SJ' : null;
    if (!opt) return resolveSkillAction(s, seat, { kind: 'cancel' });
    return resolveSkillAction(s, seat, { kind: 'confirm', option: opt });
  }
  if (prompt.kind === 'seize_pass') {
    const cards = (prompt.cards || []).slice(0, 2);
    if (!cards.length) return resolveSkillAction(s, seat, { kind: 'cancel' });
    return resolveSkillAction(s, seat, { kind: 'confirm', cardIds: cards.map((c) => c.id) });
  }
  if (prompt.kind === 'force_a2345' || prompt.kind === 'cede_lead') {
    return resolveSkillAction(s, seat, { kind: 'cancel' });
  }
  return resolveSkillAction(s, seat, { kind: 'cancel' });
}

export function clearSkillPointsOnSettle(state) {
  const s = clone(state);
  if (s.skills) {
    s.skills.points = [0, 0, 0, 0];
    s.skills.prompt = null;
    s.skills.promptQueue = [];
    s.skills.banners = [];
  }
  return s;
}

export { PICK_SECONDS, PROMPT_SECONDS, STAMP_COST, POINT_CAP };
