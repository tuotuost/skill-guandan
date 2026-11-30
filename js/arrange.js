/**
 * One-click hand arrange: group bombs / level / straights / pairs with labels.
 * Manual arrange: user-defined groups.
 */

import { isWild, isLevelCard, RANK_VALUE, RANKS, sortHand } from './cards.js';
import { analyzeCombo, COMBO, comboLabel } from './rules.js';

function isJokerCard(c) {
  return c.isJoker || c.suit === 'BJ' || c.suit === 'SJ';
}

/**
 * Auto-arrange hand into labeled groups.
 * Returns [{ label, cards, kind }]
 */
export function autoArrange(hand, levelRank) {
  const remaining = hand.slice();
  const groups = [];

  const take = (ids) => {
    const set = new Set(ids);
    const picked = [];
    for (let i = remaining.length - 1; i >= 0; i--) {
      if (set.has(remaining[i].id)) {
        picked.push(remaining[i]);
        remaining.splice(i, 1);
      }
    }
    return picked.reverse();
  };

  // 1) Joker bomb / jokers
  const jokers = remaining.filter(isJokerCard);
  if (jokers.length >= 4) {
    groups.push({ label: '天王炸', kind: 'bomb', cards: take(jokers.map((c) => c.id)) });
  } else if (jokers.length) {
    groups.push({ label: '王', kind: 'joker', cards: take(jokers.map((c) => c.id)) });
  }

  // 2) Bombs by rank (incl. wilds attached to level)
  const byRank = {};
  for (const c of remaining) {
    if (isWild(c, levelRank)) continue;
    if (isJokerCard(c)) continue;
    (byRank[c.rank] ||= []).push(c);
  }
  const wilds = remaining.filter((c) => isWild(c, levelRank));

  const bombRanks = Object.keys(byRank)
    .map((r) => ({ rank: r, cards: byRank[r], n: byRank[r].length }))
    .filter((x) => x.n >= 4)
    .sort((a, b) => b.n - a.n || RANK_VALUE[b.rank] - RANK_VALUE[a.rank]);

  for (const b of bombRanks) {
    const cards = take(b.cards.map((c) => c.id));
    groups.push({ label: `${b.n}炸`, kind: 'bomb', cards });
  }

  // Level wilds + remaining level cards as "级牌" group if 2+
  const levelLeft = remaining.filter((c) => isLevelCard(c, levelRank));
  if (levelLeft.length >= 1) {
    groups.push({
      label: levelLeft.some((c) => isWild(c, levelRank)) ? '级/配' : '级牌',
      kind: 'level',
      cards: take(levelLeft.map((c) => c.id)),
    });
  }

  // 3) Try straight flushes / straights from remaining
  let guard = 0;
  while (guard++ < 8) {
    const sf = findBestRun(remaining, levelRank, true);
    if (!sf) break;
    groups.push({ label: '同花顺', kind: 'sf', cards: take(sf.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 8) {
    const st = findBestRun(remaining, levelRank, false);
    if (!st) break;
    groups.push({ label: '顺子', kind: 'straight', cards: take(st.map((c) => c.id)) });
  }

  // 4) Plates / consecutive pairs
  guard = 0;
  while (guard++ < 4) {
    const plate = findPlate(remaining, levelRank);
    if (!plate) break;
    groups.push({ label: '钢板', kind: 'plate', cards: take(plate.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 4) {
    const cp = findConsecPairs(remaining, levelRank);
    if (!cp) break;
    groups.push({ label: '连对', kind: 'consec', cards: take(cp.map((c) => c.id)) });
  }

  // 5) Triples / pairs
  const byRank2 = {};
  for (const c of remaining) {
    if (isJokerCard(c) || isWild(c, levelRank)) continue;
    (byRank2[c.rank] ||= []).push(c);
  }
  const ranksSorted = Object.keys(byRank2).sort((a, b) => RANK_VALUE[b] - RANK_VALUE[a]);
  for (const r of ranksSorted) {
    const cards = byRank2[r];
    if (cards.length >= 3) {
      groups.push({ label: '三张', kind: 'triple', cards: take(cards.slice(0, 3).map((c) => c.id)) });
      const left = remaining.filter((c) => c.rank === r);
      if (left.length >= 2) {
        groups.push({ label: '对', kind: 'pair', cards: take(left.slice(0, 2).map((c) => c.id)) });
      } else if (left.length === 1) {
        groups.push({ label: '单', kind: 'single', cards: take([left[0].id]) });
      }
    } else if (cards.length === 2) {
      groups.push({ label: '对', kind: 'pair', cards: take(cards.map((c) => c.id)) });
    }
  }

  // 6) Rest as singles (sorted)
  const rest = sortHand(remaining.slice(), levelRank);
  for (const c of rest) {
    groups.push({ label: '', kind: 'single', cards: take([c.id]) });
  }

  // Merge lonely singles into one unlabeled strip for cleaner UI
  const merged = [];
  let singleBucket = null;
  for (const g of groups) {
    if (g.kind === 'single' && !g.label) {
      if (!singleBucket) {
        singleBucket = { label: '', kind: 'singles', cards: [] };
        merged.push(singleBucket);
      }
      singleBucket.cards.push(...g.cards);
    } else {
      merged.push(g);
    }
  }
  return merged.filter((g) => g.cards.length);
}

function findBestRun(hand, levelRank, requireFlush) {
  if (hand.length < 5) return null;
  // Greedy: try all 5-subsets is expensive; use rank occupancy
  const wilds = hand.filter((c) => isWild(c, levelRank));
  const others = hand.filter((c) => !isWild(c, levelRank) && !isJokerCard(c));

  const windows = [];
  windows.push(['A', '2', '3', '4', '5']);
  for (let i = 0; i <= RANKS.length - 5; i++) {
    windows.push(RANKS.slice(i, i + 5));
  }

  for (const win of windows) {
    if (requireFlush) {
      for (const suit of ['S', 'H', 'C', 'D']) {
        const picked = pickRun(others, wilds, win, suit);
        if (picked) {
          const combo = analyzeCombo(picked, levelRank);
          if (combo && combo.type === COMBO.STRAIGHT_FLUSH) return picked;
        }
      }
    } else {
      const picked = pickRun(others, wilds, win, null);
      if (picked) {
        const combo = analyzeCombo(picked, levelRank);
        if (combo && combo.type === COMBO.STRAIGHT) return picked;
      }
    }
  }
  return null;
}

function pickRun(others, wilds, win, suit) {
  const used = [];
  let wi = 0;
  const available = others.slice();
  for (const r of win) {
    const idx = available.findIndex((c) => c.rank === r && (suit == null || c.suit === suit));
    if (idx >= 0) {
      used.push(available.splice(idx, 1)[0]);
    } else if (wi < wilds.length) {
      used.push(wilds[wi++]);
    } else {
      return null;
    }
  }
  return used;
}

function findPlate(hand, levelRank) {
  const wilds = hand.filter((c) => isWild(c, levelRank));
  const others = hand.filter((c) => !isWild(c, levelRank) && !isJokerCard(c));
  const count = {};
  for (const c of others) (count[c.rank] ||= []).push(c);
  for (let i = 0; i < RANKS.length - 1; i++) {
    const a = RANKS[i];
    const b = RANKS[i + 1];
    const ca = count[a]?.length || 0;
    const cb = count[b]?.length || 0;
    const need = Math.max(0, 3 - ca) + Math.max(0, 3 - cb);
    if (ca <= 3 && cb <= 3 && ca + cb >= 4 && need <= wilds.length) {
      const picked = [
        ...(count[a] || []).slice(0, 3),
        ...(count[b] || []).slice(0, 3),
        ...wilds.slice(0, need),
      ];
      if (picked.length === 6) return picked;
    }
  }
  return null;
}

function findConsecPairs(hand, levelRank) {
  const wilds = hand.filter((c) => isWild(c, levelRank));
  const others = hand.filter((c) => !isWild(c, levelRank) && !isJokerCard(c));
  const count = {};
  for (const c of others) (count[c.rank] ||= []).push(c);
  for (let len = 4; len >= 3; len--) {
    for (let i = 0; i <= RANKS.length - len; i++) {
      const win = RANKS.slice(i, i + len);
      let need = 0;
      let ok = true;
      const picked = [];
      for (const r of win) {
        const have = count[r]?.length || 0;
        if (have > 2) { ok = false; break; }
        picked.push(...(count[r] || []).slice(0, 2));
        need += 2 - Math.min(have, 2);
      }
      if (!ok || need > wilds.length) continue;
      picked.push(...wilds.slice(0, need));
      if (picked.length === len * 2) return picked;
    }
  }
  return null;
}

/**
 * Manual groups: toggle card into a named group bucket.
 * state: { mode: 'auto'|'manual', groups: [...], selectedGroupId }
 */
export function createArrangeState(hand, levelRank) {
  return {
    mode: 'auto',
    groups: autoArrange(hand, levelRank),
    manualGroups: [],
  };
}

export function flattenGroups(groups) {
  return groups.flatMap((g) => g.cards);
}

export function regroupManual(hand, groupSpecs, levelRank) {
  // groupSpecs: [{ id, label, cardIds }]
  const byId = Object.fromEntries(hand.map((c) => [c.id, c]));
  const used = new Set();
  const groups = [];
  for (const spec of groupSpecs) {
    const cards = spec.cardIds.map((id) => byId[id]).filter(Boolean);
    cards.forEach((c) => used.add(c.id));
    if (cards.length) {
      const combo = analyzeCombo(cards, levelRank);
      groups.push({
        label: spec.label || (combo ? comboLabel(combo) : '组'),
        kind: 'manual',
        cards,
      });
    }
  }
  const rest = hand.filter((c) => !used.has(c.id));
  if (rest.length) groups.push({ label: '', kind: 'singles', cards: sortHand(rest, levelRank) });
  return groups;
}
