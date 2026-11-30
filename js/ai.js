/**
 * Guandan AI policy (shared by AI turns, hint, and timeout auto-play).
 *
 * Goals:
 * 1) Lead/follow with small cards and shaped combos first; keep bombs/highs.
 * 2) Prefer clearing structure over wasting bombs early.
 * 3) Never beat a teammate unless the play empties the hand (finish).
 * 4) If partner is winning the trick and you cannot finish usefully, pass.
 */

import { analyzeCombo, findBeatingPlays, COMBO } from './rules.js';
import {
  isWild, RANK_VALUE, RANKS,
  legalTributeCards, legalReturnTributeCards, tributeStrength,
} from './cards.js';

/**
 * @param {object[]} hand
 * @param {object|null} prevCombo
 * @param {string} levelRank
 * @param {{ seat?: number, lastComboSeat?: number|null }} [ctx]
 */
export function aiChoosePlay(hand, prevCombo, levelRank, ctx = {}) {
  if (!hand.length) return { action: 'pass' };

  if (!prevCombo) {
    return chooseLead(hand, levelRank);
  }

  const partnerWinning = isTeammateSeat(ctx.seat, ctx.lastComboSeat);
  if (partnerWinning) {
    // Only overtrump partner when the play finishes the hand.
    const finishers = findBeatingPlays(hand, prevCombo, levelRank, 40)
      .filter((p) => p.cards.length === hand.length);
    if (!finishers.length) return { action: 'pass' };
    const choice = pickBestFollow(finishers, hand.length);
    return { action: 'play', combo: choice, cards: choice.cards };
  }

  const beaters = findBeatingPlays(hand, prevCombo, levelRank, 40);
  if (!beaters.length) return { action: 'pass' };

  const finishers = beaters.filter((p) => p.cards.length === hand.length);
  if (finishers.length) {
    const choice = pickBestFollow(finishers, hand.length);
    return { action: 'play', combo: choice, cards: choice.cards };
  }

  const nonBomb = beaters.filter((p) => p.power === 0);
  if (nonBomb.length) {
    const choice = pickBestFollow(nonBomb, hand.length);
    return { action: 'play', combo: choice, cards: choice.cards };
  }

  // Only bombs left: save them early unless late / answering a bomb / finishing.
  const late = hand.length <= 8;
  const answeringBomb = (prevCombo.power || 0) > 0;
  if (!late && !answeringBomb) {
    return { action: 'pass' };
  }

  const choice = pickBestFollow(beaters, hand.length);
  return { action: 'play', combo: choice, cards: choice.cards };
}

function chooseLead(hand, levelRank) {
  const plays = findLeadingPlays(hand, levelRank);
  if (!plays.length) {
    const combo = analyzeCombo([hand[0]], levelRank);
    return { action: 'play', combo, cards: [hand[0]] };
  }
  plays.sort((a, b) => leadScore(a, hand.length) - leadScore(b, hand.length));
  const choice = plays[0];
  return { action: 'play', combo: choice, cards: choice.cards };
}

function isTeammateSeat(seat, other) {
  if (seat == null || other == null || seat === other) return false;
  return (seat % 2) === (other % 2);
}

function rankVal(r) {
  if (r === 'BJ') return 100;
  if (r === 'SJ') return 90;
  return RANK_VALUE[r] ?? 0;
}

/** Lower score = more preferred when following. */
function followScore(combo, handLen) {
  let score = 0;
  if (combo.power > 0) {
    score += 1000 + combo.power;
    if (combo.cards.length === handLen) score -= 900;
  } else {
    score += rankVal(combo.rank) * 3;
    score += combo.size; // among same-type beaters, prefer smaller discard
  }
  if (combo.cards.length === handLen) score -= 500;
  return score;
}

function pickBestFollow(plays, handLen) {
  return plays.slice().sort((a, b) => followScore(a, handLen) - followScore(b, handLen))[0];
}

/**
 * Lower score = better lead.
 * Prefer shaped mid-size clears and small ranks; heavily avoid bombs/highs early.
 */
function leadScore(combo, handLen) {
  let score = 0;
  const finishes = combo.cards.length === handLen;

  if (combo.power > 0) {
    if (finishes) score += 20;
    else if (handLen <= 6) score += 400;
    else score += 8000 + combo.power;
  }

  const shape = {
    [COMBO.PLATE]: -120,
    [COMBO.CONSEC_PAIRS]: -110,
    [COMBO.FULLHOUSE]: -100,
    [COMBO.STRAIGHT]: -90,
    [COMBO.TRIPLE]: -35,
    [COMBO.PAIR]: -15,
    [COMBO.SINGLE]: 0,
  };
  score += shape[combo.type] ?? 0;

  // Prefer clearing more structure cards when non-bomb.
  if (combo.power === 0 && combo.size >= 5) score -= combo.size * 2;

  score += rankVal(combo.rank) * 2;

  // Keep high singles / jokers for late game.
  if (combo.type === COMBO.SINGLE) {
    if (combo.rank === 'BJ' || combo.rank === 'SJ') score += handLen > 6 ? 80 : 10;
    else if (rankVal(combo.rank) >= RANK_VALUE.A) score += handLen > 8 ? 35 : 5;
    else if (rankVal(combo.rank) >= RANK_VALUE.K) score += handLen > 10 ? 15 : 0;
  }

  if (finishes && combo.power === 0) score -= 200;
  return score;
}

function findLeadingPlays(hand, levelRank) {
  const results = [];
  const seen = new Set();

  const add = (cards) => {
    if (!cards?.length) return;
    const combo = analyzeCombo(cards, levelRank);
    if (!combo) return;
    const key = combo.cards.map((c) => c.id).sort().join(',');
    if (seen.has(key)) return;
    seen.add(key);
    results.push(combo);
  };

  const byRank = {};
  const wilds = [];
  for (const c of hand) {
    if (isWild(c, levelRank)) wilds.push(c);
    else if (c.isJoker || c.suit === 'BJ' || c.suit === 'SJ') {
      (byRank[c.suit] ||= []).push(c);
    } else {
      (byRank[c.rank] ||= []).push(c);
    }
  }

  for (const cards of Object.values(byRank)) {
    if (cards.length >= 1) add([cards[0]]);
    if (cards.length >= 2) add(cards.slice(0, 2));
    if (cards.length >= 3) add(cards.slice(0, 3));
    if (cards.length >= 4) add(cards.slice(0, cards.length));
  }

  // Full house 三带二
  const triples = Object.entries(byRank).filter(([, c]) => c.length >= 3);
  const pairs = Object.entries(byRank).filter(([, c]) => c.length >= 2);
  for (const [tr, tc] of triples) {
    for (const [pr, pc] of pairs) {
      if (tr === pr) continue;
      add([...tc.slice(0, 3), ...pc.slice(0, 2)]);
    }
  }

  // Straight 顺子 (5) — prefer natural cards; use at most 1 wild filler
  for (let start = 0; start <= RANKS.length - 5; start++) {
    const window = RANKS.slice(start, start + 5);
    const cards = [];
    let needWild = 0;
    let ok = true;
    for (const r of window) {
      const pool = byRank[r];
      if (pool?.length) cards.push(pool[0]);
      else needWild += 1;
    }
    if (needWild > 1 || needWild > wilds.length) ok = false;
    if (ok) {
      const subset = [...cards, ...wilds.slice(0, needWild)];
      if (subset.length === 5) add(subset);
    }
  }
  // A-2-3-4-5
  {
    const window = ['A', '2', '3', '4', '5'];
    const cards = [];
    let needWild = 0;
    for (const r of window) {
      const pool = byRank[r];
      if (pool?.length) cards.push(pool[0]);
      else needWild += 1;
    }
    if (needWild <= 1 && needWild <= wilds.length) {
      const subset = [...cards, ...wilds.slice(0, needWild)];
      if (subset.length === 5) add(subset);
    }
  }

  // Consecutive pairs 连对 (3 pairs)
  for (let start = 0; start <= RANKS.length - 3; start++) {
    const window = RANKS.slice(start, start + 3);
    const cards = [];
    let needWild = 0;
    let ok = true;
    for (const r of window) {
      const pool = byRank[r] || [];
      if (pool.length >= 2) cards.push(pool[0], pool[1]);
      else if (pool.length === 1 && wilds.length > needWild) {
        cards.push(pool[0]);
        needWild += 1;
      } else if (pool.length === 0 && wilds.length >= needWild + 2) {
        needWild += 2;
      } else {
        ok = false;
        break;
      }
    }
    if (ok && needWild <= wilds.length) {
      add([...cards, ...wilds.slice(0, needWild)]);
    }
  }

  // Plate 钢板 (two consecutive triples)
  for (let start = 0; start <= RANKS.length - 2; start++) {
    const a = RANKS[start];
    const b = RANKS[start + 1];
    const cards = [];
    let needWild = 0;
    let ok = true;
    for (const r of [a, b]) {
      const pool = byRank[r] || [];
      const take = Math.min(3, pool.length);
      cards.push(...pool.slice(0, take));
      needWild += 3 - take;
    }
    if (needWild > wilds.length) ok = false;
    if (ok) add([...cards, ...wilds.slice(0, needWild)]);
  }

  return results;
}

/** Tribute: must give one of the highest legal cards. */
export function aiChooseTribute(hand, levelRank) {
  const legal = legalTributeCards(hand, levelRank);
  const pool = legal.length ? legal : hand;
  return pool.slice().sort((a, b) => tributeStrength(b, levelRank) - tributeStrength(a, levelRank))[0];
}

/** Return tribute: lowest among legal 3–10 cards. */
export function aiChooseReturnTribute(hand, levelRank) {
  const legal = legalReturnTributeCards(hand);
  const pool = legal.length ? legal : hand;
  return pool.slice().sort((a, b) => {
    const va = RANK_VALUE[a.rank] ?? 99;
    const vb = RANK_VALUE[b.rank] ?? 99;
    return va - vb || tributeStrength(a, levelRank) - tributeStrength(b, levelRank);
  })[0];
}

// Test helpers (used by smoke script)
export const _test = {
  isTeammateSeat,
  leadScore,
  followScore,
  findLeadingPlays,
};
