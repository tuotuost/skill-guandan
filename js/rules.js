/**
 * Guandan combination detection & comparison.
 *
 * Types (ascending bomb power):
 *   single, pair, triple, fullhouse, straight, consecutive_pairs, plate,
 *   bomb4..bombN, straight_flush, bomb6+, joker_bomb
 */

import {
  RANKS, RANK_VALUE, isWild, isLevelCard, SUITS,
} from './cards.js';

export const COMBO = {
  SINGLE: 'single',
  PAIR: 'pair',
  TRIPLE: 'triple',
  FULLHOUSE: 'fullhouse',
  STRAIGHT: 'straight',
  CONSEC_PAIRS: 'consecutive_pairs',
  PLATE: 'plate',
  BOMB: 'bomb',
  STRAIGHT_FLUSH: 'straight_flush',
  JOKER_BOMB: 'joker_bomb',
};

const NATURAL = RANKS; // 2..A

function isJoker(c) {
  return c.isJoker || c.suit === 'BJ' || c.suit === 'SJ';
}

/** Effective non-wild rank for grouping; wilds returned as null. */
function baseRank(card, levelRank) {
  if (isJoker(card)) return card.suit; // 'BJ' | 'SJ'
  if (isWild(card, levelRank)) return null;
  return card.rank;
}

/**
 * Try to interpret selected cards as a legal combo at current level.
 * Returns { type, rank, size, power, cards, meta } or null.
 */
export function analyzeCombo(cards, levelRank) {
  if (!cards || cards.length === 0) return null;
  const n = cards.length;
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const nonWild = cards.filter((c) => !isWild(c, levelRank));
  const jokers = cards.filter(isJoker);
  const nonJokerNonWild = nonWild.filter((c) => !isJoker(c));

  // 天王炸: 4 jokers
  if (n === 4 && jokers.length === 4) {
    return { type: COMBO.JOKER_BOMB, rank: 'BJ', size: 4, power: 1000, cards, meta: {} };
  }

  // Single
  if (n === 1) {
    const c = cards[0];
    return {
      type: COMBO.SINGLE,
      rank: isJoker(c) ? c.suit : c.rank,
      size: 1,
      power: 0,
      cards,
      meta: { isLevel: isLevelCard(c, levelRank) && !isWild(c, levelRank) },
    };
  }

  // Pair
  if (n === 2) {
    const pair = trySameRank(cards, levelRank, 2);
    if (pair) {
      return {
        type: COMBO.PAIR,
        rank: pair.rank,
        size: 2,
        power: 0,
        cards,
        meta: { isLevel: pair.rank === levelRank },
      };
    }
    return null;
  }

  // Triple
  if (n === 3) {
    const t = trySameRank(cards, levelRank, 3);
    if (t) {
      return {
        type: COMBO.TRIPLE,
        rank: t.rank,
        size: 3,
        power: 0,
        cards,
        meta: { isLevel: t.rank === levelRank },
      };
    }
    return null;
  }

  // Bombs: 4+ same rank (wilds can fill)
  if (n >= 4) {
    const bomb = tryBomb(cards, levelRank);
    if (bomb) {
      return {
        type: COMBO.BOMB,
        rank: bomb.rank,
        size: bomb.size,
        power: bombPowerFixed(bomb.size, false),
        cards,
        meta: {},
      };
    }
  }

  // Straight flush (5 cards, same suit consecutive) — before plain straight
  if (n === 5) {
    const sf = tryStraightFlush(cards, levelRank);
    if (sf) {
      return {
        type: COMBO.STRAIGHT_FLUSH,
        rank: sf.high,
        size: 5,
        power: bombPowerFixed(5, true),
        cards,
        meta: { suit: sf.suit, low: sf.low },
      };
    }
  }

  // Full house 三带二
  if (n === 5) {
    const fh = tryFullHouse(cards, levelRank);
    if (fh) {
      return {
        type: COMBO.FULLHOUSE,
        rank: fh.triple,
        size: 5,
        power: 0,
        cards,
        meta: { pair: fh.pair },
      };
    }
  }

  // Straight (5)
  if (n === 5) {
    const st = tryStraight(cards, levelRank, false);
    if (st) {
      return {
        type: COMBO.STRAIGHT,
        rank: st.high,
        size: 5,
        power: 0,
        cards,
        meta: { low: st.low },
      };
    }
  }

  // Consecutive pairs 连对/木板: exactly 3 consecutive pairs (6 cards).
  // 四连对、五连对… 在掼蛋里不是合法牌型，不能让 8/10 张牌混进来。
  if (n === 6) {
    const cp = tryConsecutivePairs(cards, levelRank);
    if (cp) {
      return {
        type: COMBO.CONSEC_PAIRS,
        rank: cp.high,
        size: n,
        power: 0,
        cards,
        meta: { pairs: cp.count, low: cp.low },
      };
    }
  }

  // Plate 钢板: two consecutive triples (6 cards)
  if (n === 6) {
    const pl = tryPlate(cards, levelRank);
    if (pl) {
      return {
        type: COMBO.PLATE,
        rank: pl.high,
        size: 6,
        power: 0,
        cards,
        meta: { low: pl.low },
      };
    }
  }

  return null;
}

function trySameRank(cards, levelRank, need) {
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank));
  if (others.some(isJoker)) {
    // jokers only pair with same joker type for pair of jokers
    if (others.every((c) => c.suit === 'BJ') && others.length + wilds.length === need && wilds.length === 0) {
      return { rank: 'BJ' };
    }
    if (others.every((c) => c.suit === 'SJ') && others.length + wilds.length === need && wilds.length === 0) {
      return { rank: 'SJ' };
    }
    // mixed jokers cannot form normal pair/triple with wilds for non-bomb
    if (need <= 3) return null;
  }
  if (others.length === 0) {
    // all wilds — treat as level rank
    if (wilds.length === need) return { rank: levelRank };
    return null;
  }
  const ranks = new Set(others.map((c) => c.rank));
  if (ranks.size !== 1) return null;
  const rank = others[0].rank;
  if (others.length + wilds.length !== need) return null;
  return { rank };
}

function tryBomb(cards, levelRank) {
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank) && !isJoker(c));
  const jokers = cards.filter(isJoker);
  if (jokers.length) return null; // jokers only in 天王炸
  if (others.length === 0) {
    if (wilds.length >= 4) return { rank: levelRank, size: wilds.length };
    return null;
  }
  const ranks = new Set(others.map((c) => c.rank));
  if (ranks.size !== 1) return null;
  const size = others.length + wilds.length;
  if (size < 4) return null;
  return { rank: others[0].rank, size };
}

/** Bomb power ladder: 4 < 5 < SF < 6 < 7 < 8 < ... < joker */
function bombPowerFixed(size, isSF) {
  if (isSF) return 30;
  if (size === 4) return 10;
  if (size === 5) return 20;
  return 30 + (size - 5) * 10; // 6→40, 7→50...
}

// Patch analyzeCombo to use fixed power — redefine after
function recomputeBombPower(combo) {
  if (combo.type === COMBO.JOKER_BOMB) return 1000;
  if (combo.type === COMBO.STRAIGHT_FLUSH) return 30;
  if (combo.type === COMBO.BOMB) return bombPowerFixed(combo.size, false);
  return combo.power;
}

function straightRankSeq() {
  // Natural sequential: A can be low before 2, or high after K
  return NATURAL; // 2,3,...,A
}

function tryAssignStraight(cards, levelRank, requireFlush) {
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank));
  if (others.some(isJoker)) return null;
  if (others.some((c) => isLevelCard(c, levelRank) && !isWild(c, levelRank))) {
    // non-wild level cards are OK as their natural rank in straights
  }

  let suit = null;
  if (requireFlush) {
    const suits = new Set(others.map((c) => c.suit));
    if (suits.size > 1) return null;
    suit = others.length ? [...suits][0] : 'H';
  }

  const used = others.map((c) => RANK_VALUE[c.rank]);
  if (new Set(used).size !== used.length) return null; // duplicate ranks without wild slot

  // Try each possible window of 5 consecutive in extended sequence A-2-3-...-K-A
  // Represent as indices: A-low= -1 as virtual, then 0=2 ... 12=A
  const windows = [];
  // A,2,3,4,5
  windows.push({ indices: [-1, 0, 1, 2, 3], high: '5', low: 'A' });
  for (let start = 0; start <= 8; start++) {
    const indices = [start, start + 1, start + 2, start + 3, start + 4];
    windows.push({
      indices,
      high: NATURAL[start + 4],
      low: NATURAL[start],
    });
  }

  for (const w of windows) {
    const need = new Set(w.indices);
    const have = [];
    let ok = true;
    for (const v of used) {
      // map A: RANK_VALUE A = 12. For A-low window, A counts as -1
      let mapped = v;
      if (w.low === 'A' && v === 12) mapped = -1;
      if (!need.has(mapped)) {
        ok = false;
        break;
      }
      have.push(mapped);
    }
    if (!ok) continue;
    if (new Set(have).size !== have.length) continue;
    const missing = [...need].filter((i) => !have.includes(i));
    if (missing.length !== wilds.length) continue;
    return { high: w.high, low: w.low, suit };
  }
  return null;
}

function tryStraight(cards, levelRank) {
  if (cards.length !== 5) return null;
  return tryAssignStraight(cards, levelRank, false);
}

function tryStraightFlush(cards, levelRank) {
  if (cards.length !== 5) return null;
  return tryAssignStraight(cards, levelRank, true);
}

function tryFullHouse(cards, levelRank) {
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank) && !isJoker(c));
  if (others.length + wilds.length !== 5) return null;
  if (cards.some(isJoker)) return null;

  const count = {};
  for (const c of others) count[c.rank] = (count[c.rank] || 0) + 1;
  const ranks = Object.keys(count);

  // Distribute wilds to form 3+2
  if (ranks.length === 1) {
    // e.g. 3 same + 2 wilds → triple + pair of wilds as level? invalid usually
    // 4 same + 1 wild is bomb, already caught
    // 3 + 2 wilds → triple of rank + pair of level — allowed as fullhouse
    if (count[ranks[0]] === 3 && wilds.length === 2) {
      return { triple: ranks[0], pair: levelRank };
    }
    if (count[ranks[0]] === 2 && wilds.length === 3) {
      return { triple: ranks[0], pair: levelRank };
    }
    return null;
  }
  if (ranks.length === 2) {
    const [a, b] = ranks;
    const ca = count[a];
    const cb = count[b];
    const w = wilds.length;
    // Need totals 3 and 2
    const options = [
      { triple: a, pair: b, need: (3 - ca) + (2 - cb) },
      { triple: b, pair: a, need: (3 - cb) + (2 - ca) },
    ];
    for (const opt of options) {
      if (opt.need === w && 3 - count[opt.triple] <= w && count[opt.triple] <= 3 && count[opt.pair] <= 2) {
        if (count[opt.triple] + Math.min(w, 3 - count[opt.triple]) >= 3 &&
            count[opt.pair] + (w - Math.max(0, 3 - count[opt.triple])) >= 2) {
          return { triple: opt.triple, pair: opt.pair };
        }
      }
    }
    // simpler: ca+cb+w=5, form 3+2
    if (ca + cb + w === 5) {
      if (ca >= 3 && cb >= 1 && ca + Math.min(w, 0) >= 3) {
        // already 3+2 or 3+1+1wild
        if (cb + w >= 2 && ca <= 3) return { triple: a, pair: b };
        if (ca === 4) return null; // bomb territory
      }
      if ((ca === 3 && cb === 2 && w === 0) || (ca === 2 && cb === 3 && w === 0)) {
        return ca === 3 ? { triple: a, pair: b } : { triple: b, pair: a };
      }
      if (ca === 3 && cb === 1 && w === 1) return { triple: a, pair: b };
      if (cb === 3 && ca === 1 && w === 1) return { triple: b, pair: a };
      if (ca === 2 && cb === 2 && w === 1) {
        // wild joins higher/first as triple — prefer higher rank as triple
        const triple = RANK_VALUE[a] >= RANK_VALUE[b] ? a : b;
        const pair = triple === a ? b : a;
        return { triple, pair };
      }
      if (ca === 2 && cb === 1 && w === 2) return { triple: a, pair: b };
      if (cb === 2 && ca === 1 && w === 2) return { triple: b, pair: a };
    }
  }
  return null;
}

function tryConsecutivePairs(cards, levelRank) {
  const pairCount = cards.length / 2;
  if (pairCount !== 3) return null; // 连对只能是三连对（6张）
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank) && !isJoker(c));
  if (cards.some(isJoker)) return null;

  const count = {};
  for (const c of others) count[c.rank] = (count[c.rank] || 0) + 1;

  // Try windows of pairCount consecutive ranks (no A-2 wrap for 连对; A only high)
  // ranks 2..A — A can be in 连对 as high end only (Q-K-A)
  for (let start = 0; start <= NATURAL.length - pairCount; start++) {
    const window = NATURAL.slice(start, start + pairCount);
    let wildNeed = 0;
    let ok = true;
    for (const r of window) {
      const have = count[r] || 0;
      if (have > 2) { ok = false; break; }
      wildNeed += 2 - have;
    }
    // no extra cards outside window
    const outside = Object.keys(count).filter((r) => !window.includes(r));
    if (outside.length) ok = false;
    if (!ok) continue;
    if (wildNeed === wilds.length) {
      return { high: window[window.length - 1], low: window[0], count: pairCount };
    }
  }
  return null;
}

function tryPlate(cards, levelRank) {
  // two consecutive triples
  const wilds = cards.filter((c) => isWild(c, levelRank));
  const others = cards.filter((c) => !isWild(c, levelRank) && !isJoker(c));
  if (cards.some(isJoker)) return null;
  const count = {};
  for (const c of others) count[c.rank] = (count[c.rank] || 0) + 1;

  for (let start = 0; start <= NATURAL.length - 2; start++) {
    const a = NATURAL[start];
    const b = NATURAL[start + 1];
    const outside = Object.keys(count).filter((r) => r !== a && r !== b);
    if (outside.length) continue;
    const need = (3 - (count[a] || 0)) + (3 - (count[b] || 0));
    if ((count[a] || 0) > 3 || (count[b] || 0) > 3) continue;
    if (need === wilds.length) {
      return { high: b, low: a };
    }
  }
  return null;
}

/** Single/pair strength: jokers > level > A > K > ... > 2 */
export function singleStrength(rank, levelRank, isLevelMeta) {
  if (rank === 'BJ') return 300;
  if (rank === 'SJ') return 200;
  if (rank === levelRank || isLevelMeta) return 150 + (RANK_VALUE[rank] || 0);
  return RANK_VALUE[rank] ?? 0;
}

/**
 * Can `next` beat `prev`? If prev is null, any legal combo is OK.
 */
export function canBeat(prev, next, levelRank) {
  if (!next) return false;
  next = { ...next, power: recomputeBombPower(next) };
  if (!prev) return true;
  prev = { ...prev, power: recomputeBombPower(prev) };

  const prevIsBomb = prev.power > 0;
  const nextIsBomb = next.power > 0;

  if (nextIsBomb && !prevIsBomb) return true;
  if (!nextIsBomb && prevIsBomb) return false;

  if (nextIsBomb && prevIsBomb) {
    if (next.power !== prev.power) return next.power > prev.power;
    // same power tier — compare rank (for equal-size bombs / SF)
    return rankGreater(next.rank, prev.rank, levelRank, next.type);
  }

  // same non-bomb type & size
  if (next.type !== prev.type) return false;
  if (next.size !== prev.size) return false;

  if (next.type === COMBO.SINGLE || next.type === COMBO.PAIR) {
    return singleStrength(next.rank, levelRank, next.meta?.isLevel) >
      singleStrength(prev.rank, levelRank, prev.meta?.isLevel);
  }

  // triples, fullhouse, straight, consec pairs, plate — compare by primary rank
  return rankGreater(next.rank, prev.rank, levelRank, next.type);
}

function rankGreater(a, b, levelRank, type) {
  if (a === b) return false;
  // 级牌（主牌）在三张 / 三带二里同样比非级牌大：三张级牌带对子必须能压三张K带对子。
  if (type === COMBO.SINGLE || type === COMBO.PAIR || type === COMBO.TRIPLE || type === COMBO.FULLHOUSE) {
    return singleStrength(a, levelRank, a === levelRank) > singleStrength(b, levelRank, b === levelRank);
  }
  // 顺子 / 连对 / 钢板等顺序牌型按自然点数比高牌，级牌在其中不额外升级
  return (RANK_VALUE[a] ?? -1) > (RANK_VALUE[b] ?? -1);
}

export function nextLevel(rank) {
  const i = RANKS.indexOf(rank);
  if (i < 0 || i >= RANKS.length - 1) return 'A';
  return RANKS[i + 1];
}

export function advanceLevel(current, steps) {
  let i = RANKS.indexOf(current);
  i = Math.min(i + steps, RANKS.length - 1);
  return RANKS[i];
}

/**
 * Settlement: finishOrder = [head, second, third, last] seat indices.
 * Returns { winnerTeam, levelUp, doubleDown, singleDown, tributeFrom, tributeTo }
 */
export function settleHand(finishOrder, teamOf) {
  const head = finishOrder[0];
  const second = finishOrder[1];
  const third = finishOrder[2];
  const last = finishOrder[3];
  const winnerTeam = teamOf(head);
  const partner = finishOrder.find((s, idx) => idx > 0 && teamOf(s) === winnerTeam);

  let levelUp = 1;
  let doubleDown = false;
  let singleDown = false;
  if (partner === second) {
    levelUp = 3;
    doubleDown = true;
  } else if (partner === third) {
    levelUp = 2;
    singleDown = true;
  } else {
    levelUp = 1;
    singleDown = true;
  }

  // Tribute: last → head; if doubleDown also third → second
  const tributes = [{ from: last, to: head }];
  if (doubleDown) {
    tributes.push({ from: third, to: second });
  }

  return {
    winnerTeam,
    levelUp,
    doubleDown,
    singleDown,
    finishOrder,
    tributes,
    ranks: {
      头游: head,
      二游: second,
      三游: third,
      末游: last,
    },
  };
}

/** Find all subsets that form a combo beating prev (for AI / hints). Limited search. */
export function findBeatingPlays(hand, prev, levelRank, limit = 40) {
  const results = [];
  const n = hand.length;
  if (n === 0) return results;

  const tryAdd = (subset) => {
    const combo = analyzeCombo(subset, levelRank);
    if (combo) {
      combo.power = recomputeBombPower(combo);
      if (canBeat(prev, combo, levelRank)) {
        results.push(combo);
        return results.length >= limit;
      }
    }
    return false;
  };

  // Singles / pairs / triples by rank groups
  if (!prev || prev.power === 0) {
    const byRank = groupByEffectiveRank(hand, levelRank);
    for (const [rank, cards] of Object.entries(byRank)) {
      if ((!prev || prev.type === COMBO.SINGLE) && cards.length >= 1) {
        if (tryAdd([cards[0]])) return results;
      }
      if ((!prev || prev.type === COMBO.PAIR) && cards.length >= 2) {
        if (tryAdd(cards.slice(0, 2))) return results;
      }
      if ((!prev || prev.type === COMBO.TRIPLE) && cards.length >= 3) {
        if (tryAdd(cards.slice(0, 3))) return results;
      }
      if (cards.length >= 4) {
        if (tryAdd(cards.slice(0, Math.min(cards.length, 8)))) return results;
      }
    }
  }

  // Brute force for small sizes when needed
  const maxLen = prev ? Math.max(prev.size, 4) : 6;
  const indices = hand.map((_, i) => i);

  function dfs(start, chosen) {
    if (results.length >= limit) return;
    if (chosen.length > 0 && chosen.length <= maxLen + 2) {
      tryAdd(chosen.map((i) => hand[i]));
    }
    if (chosen.length >= Math.min(n, 8)) return;
    for (let i = start; i < n; i++) {
      chosen.push(indices[i]);
      dfs(i + 1, chosen);
      chosen.pop();
      if (results.length >= limit) return;
    }
  }

  // Only brute if few cards or no quick find
  if (results.length === 0 && n <= 16) {
    dfs(0, []);
  } else if (results.length === 0) {
    // try bombs and singles only
    for (let i = 0; i < n; i++) tryAdd([hand[i]]);
    const byRank = groupByEffectiveRank(hand, levelRank);
    for (const cards of Object.values(byRank)) {
      if (cards.length >= 4) tryAdd(cards.slice(0, cards.length));
    }
  }

  return results;
}

function groupByEffectiveRank(hand, levelRank) {
  const map = {};
  for (const c of hand) {
    if (isWild(c, levelRank)) continue;
    const r = isJoker(c) ? c.suit : c.rank;
    (map[r] ||= []).push(c);
  }
  // attach wilds to level rank group for bomb/pair attempts
  const wilds = hand.filter((c) => isWild(c, levelRank));
  if (wilds.length) {
    (map[levelRank] ||= []).push(...wilds);
  }
  return map;
}

export function comboLabel(combo) {
  if (!combo) return '';
  switch (combo.type) {
    case COMBO.SINGLE: return '单张';
    case COMBO.PAIR: return '对子';
    case COMBO.TRIPLE: return '三张';
    case COMBO.FULLHOUSE: return '三带二';
    case COMBO.STRAIGHT: return '顺子';
    case COMBO.CONSEC_PAIRS: return '连对';
    case COMBO.PLATE: return '钢板';
    case COMBO.BOMB: return `${combo.size}炸`;
    case COMBO.STRAIGHT_FLUSH: return '同花顺';
    case COMBO.JOKER_BOMB: return '天王炸';
    default: return combo.type;
  }
}

// Ensure analyzeCombo returns fixed bomb powers
const _origAnalyze = analyzeCombo;
export function analyzeComboFixed(cards, levelRank) {
  const c = _origAnalyze(cards, levelRank);
  if (!c) return null;
  c.power = recomputeBombPower(c);
  return c;
}

// Re-export analyze as fixed
export { analyzeComboFixed as parseCombo };
