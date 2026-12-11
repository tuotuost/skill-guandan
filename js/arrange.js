/**
 * Hand arrange modes:
 * - default (unsorted): one horizontal fan, high→low
 * - auto (一键理): bombs/级 left → singles mid → specials right
 * - smart / manual (自主理): group a valid selected combo only
 *
 * `source` marks who created a group: 'manual' comes from 自主理 and must be
 * protected when 一键理 re-runs; 'auto' comes from 一键理 / the deal wall.
 */

import { isWild, isLevelCard, RANK_VALUE, RANKS, sortHand } from './cards.js';
import { analyzeCombo, COMBO, comboLabel } from './rules.js';

function isJokerCard(c) {
  return c.isJoker || c.suit === 'BJ' || c.suit === 'SJ';
}

/** High → low for display (jokers / level first). */
export function sortHandDisplay(hand, levelRank) {
  return sortHand(hand, levelRank).slice().reverse();
}

/**
 * 默认手牌状态：相同点数的牌纵向叠成一列，高→低排列，**不加任何牌型标识**。
 * kind:'rank' 不算「理好的牌组」，所以恢复/一键理不会把它当成组合牌型处理；
 * 牌面自身的级牌、逢人配角标仍由 renderCard 负责。
 */
export function defaultArrange(hand, levelRank) {
  const cards = sortHandDisplay(hand, levelRank);
  if (!cards.length) return [];
  const byRank = new Map();
  for (const c of cards) {
    const key = c.isJoker ? `joker-${c.rank}` : String(c.rank);
    if (!byRank.has(key)) byRank.set(key, []);
    byRank.get(key).push(c);
  }
  return [...byRank.values()].map((g) => ({ label: '', kind: 'rank', cards: g }));
}

/**
 * Auto-arrange hand into labeled groups (一键理).
 * L→R: bombs / 同花顺 / 级配 → pairs/triples → singles (horizontal) → other specials.
 * 同花顺属于炸弹级牌型，必须和炸弹一起排在最左侧，不能混进右侧顺子/钢板区。
 * Returns [{ label, cards, kind }]
 */
export function autoArrange(hand, levelRank) {
  const remaining = hand.slice();
  const left = [];
  const mid = [];
  const right = [];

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

  // --- LEFT: bombs / jokers / 级配 ---
  const jokers = remaining.filter(isJokerCard);
  if (jokers.length >= 4) {
    left.push({ label: '天王炸', kind: 'bomb', cards: take(jokers.map((c) => c.id)) });
  } else if (jokers.length) {
    left.push({ label: '王', kind: 'joker', cards: take(jokers.map((c) => c.id)) });
  }

  const byRank = {};
  for (const c of remaining) {
    if (isWild(c, levelRank) || isJokerCard(c)) continue;
    (byRank[c.rank] ||= []).push(c);
  }
  const bombRanks = Object.keys(byRank)
    .map((r) => ({ rank: r, cards: byRank[r], n: byRank[r].length }))
    .filter((x) => x.n >= 4)
    .sort((a, b) => b.n - a.n || RANK_VALUE[b.rank] - RANK_VALUE[a.rank]);
  for (const b of bombRanks) {
    left.push({ label: `${b.n}炸`, kind: 'bomb', cards: take(b.cards.map((c) => c.id)) });
  }

  // 同花顺是炸弹级牌型：紧跟炸弹放在最左侧，不进 right 的特殊牌型区。
  let sfGuard = 0;
  while (sfGuard++ < 8) {
    const sf = findBestRun(remaining, levelRank, true);
    if (!sf) break;
    left.push({ label: '同花顺', kind: 'sf', cards: take(sf.map((c) => c.id)) });
  }

  const levelLeft = remaining.filter((c) => isLevelCard(c, levelRank));
  if (levelLeft.length >= 1) {
    left.push({
      label: levelLeft.some((c) => isWild(c, levelRank)) ? '级/配' : '级牌',
      kind: 'level',
      cards: take(levelLeft.map((c) => c.id)),
    });
  }

  // --- RIGHT: other specials (extracted before mid so singles stay middle) ---
  let guard = 0;
  while (guard++ < 4) {
    const plate = findPlate(remaining, levelRank);
    if (!plate) break;
    right.push({ label: '钢板', kind: 'plate', cards: take(plate.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 4) {
    const cp = findConsecPairs(remaining, levelRank);
    if (!cp) break;
    const n = Math.floor(cp.length / 2);
    right.push({
      label: n >= 3 ? `${n}连对` : '连对',
      kind: 'consec',
      cards: take(cp.map((c) => c.id)),
    });
  }
  guard = 0;
  while (guard++ < 8) {
    const st = findBestRun(remaining, levelRank, false);
    if (!st) break;
    right.push({ label: '顺子', kind: 'straight', cards: take(st.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 4) {
    const fh = findFullhouse(remaining, levelRank);
    if (!fh) break;
    right.push({ label: '三带二', kind: 'fullhouse', cards: take(fh.map((c) => c.id)) });
  }

  // --- MID: triples / pairs as stacks, then singles as one horizontal row ---
  const byRank2 = {};
  for (const c of remaining) {
    if (isJokerCard(c) || isWild(c, levelRank)) continue;
    (byRank2[c.rank] ||= []).push(c);
  }
  const ranksSorted = Object.keys(byRank2).sort((a, b) => RANK_VALUE[b] - RANK_VALUE[a]);
  const singles = [];
  for (const r of ranksSorted) {
    const cards = byRank2[r];
    if (cards.length >= 3) {
      mid.push({ label: '三张', kind: 'triple', cards: take(cards.slice(0, 3).map((c) => c.id)) });
      const leftCards = remaining.filter((c) => c.rank === r);
      if (leftCards.length >= 2) {
        mid.push({ label: '对', kind: 'pair', cards: take(leftCards.slice(0, 2).map((c) => c.id)) });
      } else if (leftCards.length === 1) {
        singles.push(...take([leftCards[0].id]));
      }
    } else if (cards.length === 2) {
      mid.push({ label: '对', kind: 'pair', cards: take(cards.map((c) => c.id)) });
    } else if (cards.length === 1) {
      singles.push(...take([cards[0].id]));
    }
  }

  // Any leftover (wilds etc.)
  singles.push(...sortHandDisplay(remaining.slice(), levelRank));
  remaining.length = 0;

  if (singles.length) {
    mid.push({
      label: '',
      kind: 'singles',
      cards: sortHandDisplay(singles, levelRank),
    });
  }

  return [...left, ...mid, ...right].filter((g) => g.cards.length);
}

/**
 * 自主理 — commercial-style layout:
 * left→right high→low; bombs AND straight flushes on the left;
 * other special combos on the right; singles folded into one ordered stream.
 */
export function smartArrange(hand, levelRank) {
  const remaining = hand.slice();
  const left = []; // bombs / straight flushes / jokers / level
  const right = []; // special combos
  const mid = []; // rank stacks (pairs/triples) + singles stream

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

  // --- LEFT: bombs ---
  const jokers = remaining.filter(isJokerCard);
  if (jokers.length >= 4) {
    left.push({ label: '天王炸', kind: 'bomb', cards: take(jokers.map((c) => c.id)) });
  } else if (jokers.length) {
    left.push({ label: '王', kind: 'joker', cards: take(jokers.map((c) => c.id)) });
  }

  const byRank = {};
  for (const c of remaining) {
    if (isWild(c, levelRank) || isJokerCard(c)) continue;
    (byRank[c.rank] ||= []).push(c);
  }
  const bombRanks = Object.keys(byRank)
    .map((r) => ({ rank: r, cards: byRank[r], n: byRank[r].length }))
    .filter((x) => x.n >= 4)
    .sort((a, b) => b.n - a.n || RANK_VALUE[b.rank] - RANK_VALUE[a.rank]);
  for (const b of bombRanks) {
    left.push({ label: `${b.n}炸`, kind: 'bomb', cards: take(b.cards.map((c) => c.id)) });
  }

  // 同花顺和炸弹同级：一起排最左侧。
  let sfGuard = 0;
  while (sfGuard++ < 6) {
    const sf = findBestRun(remaining, levelRank, true);
    if (!sf) break;
    left.push({ label: '同花顺', kind: 'sf', cards: take(sf.map((c) => c.id)) });
  }

  const levelLeft = remaining.filter((c) => isLevelCard(c, levelRank));
  if (levelLeft.length) {
    left.push({
      label: levelLeft.some((c) => isWild(c, levelRank)) ? '逢人配' : '级牌',
      kind: 'level',
      cards: take(levelLeft.map((c) => c.id)),
    });
  }

  // --- RIGHT: other special combos (extracted greedily) ---
  let guard = 0;
  while (guard++ < 4) {
    const plate = findPlate(remaining, levelRank);
    if (!plate) break;
    right.push({ label: '钢板', kind: 'plate', cards: take(plate.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 4) {
    const cp = findConsecPairs(remaining, levelRank);
    if (!cp) break;
    const n = Math.floor(cp.length / 2);
    right.push({
      label: n >= 3 ? `${n}连对` : '连对',
      kind: 'consec',
      cards: take(cp.map((c) => c.id)),
    });
  }
  guard = 0;
  while (guard++ < 6) {
    const st = findBestRun(remaining, levelRank, false);
    if (!st) break;
    right.push({ label: '顺子', kind: 'straight', cards: take(st.map((c) => c.id)) });
  }
  guard = 0;
  while (guard++ < 4) {
    const fh = findFullhouse(remaining, levelRank);
    if (!fh) break;
    right.push({ label: '三带二', kind: 'fullhouse', cards: take(fh.map((c) => c.id)) });
  }

  // --- MID: remaining by rank as stacks; fold lone singles into one stream ---
  const byRank2 = {};
  for (const c of remaining) {
    if (isJokerCard(c)) {
      (byRank2._j ||= []).push(c);
      continue;
    }
    const key = isWild(c, levelRank) ? `_wild_${c.rank}` : c.rank;
    (byRank2[key] ||= []).push(c);
  }

  const singles = [];
  const rankKeys = Object.keys(byRank2).sort((a, b) => {
    const ra = rankSortKey(a, levelRank);
    const rb = rankSortKey(b, levelRank);
    return rb - ra; // high → low
  });

  for (const key of rankKeys) {
    const cards = sortHandDisplay(byRank2[key], levelRank);
    if (cards.length >= 2) {
      const label = cards.length >= 3 ? '三张' : '对';
      mid.push({
        label: cards.length >= 3 ? label : '',
        kind: cards.length >= 3 ? 'triple' : 'pair',
        cards: take(cards.map((c) => c.id)),
      });
    } else if (cards.length === 1) {
      singles.push(...take([cards[0].id]));
    }
  }

  if (singles.length) {
    mid.push({
      label: '',
      kind: 'singles',
      cards: sortHandDisplay(singles, levelRank),
    });
  }

  // Order: bombs left → mid stream → special combos right
  return [...left, ...mid, ...right].filter((g) => g.cards.length);
}

function rankSortKey(key, levelRank) {
  if (key === '_j') return 1000;
  if (key.startsWith('_wild_')) return 850;
  if (key === levelRank) return 800;
  return RANK_VALUE[key] ?? 0;
}

function findBestRun(hand, levelRank, requireFlush) {
  if (hand.length < 5) return null;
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
  // 连对/木板只能是三连对 6 张（与 rules.js analyzeCombo 的限制一致）；
  // 之前从 len=4 开始枚举会理出四连对/多连对，规则上根本打不出去。
  for (let len = 3; len >= 3; len--) {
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

function findFullhouse(hand, levelRank) {
  const wilds = hand.filter((c) => isWild(c, levelRank));
  const others = hand.filter((c) => !isWild(c, levelRank) && !isJokerCard(c));
  const count = {};
  for (const c of others) (count[c.rank] ||= []).push(c);
  const ranks = Object.keys(count).sort((a, b) => RANK_VALUE[b] - RANK_VALUE[a]);
  for (const tr of ranks) {
    for (const pr of ranks) {
      if (tr === pr) continue;
      const tc = count[tr] || [];
      const pc = count[pr] || [];
      if (tc.length > 3 || pc.length > 2) continue;
      const needT = Math.max(0, 3 - tc.length);
      const needP = Math.max(0, 2 - pc.length);
      const need = needT + needP;
      if (need > wilds.length) continue;
      if (tc.length + needT < 3 || pc.length + needP < 2) continue;
      const picked = [
        ...tc.slice(0, 3),
        ...pc.slice(0, 2),
        ...wilds.slice(0, need),
      ];
      if (picked.length === 5) {
        const combo = analyzeCombo(picked, levelRank);
        if (combo && combo.type === COMBO.FULLHOUSE) return picked;
      }
    }
  }
  return null;
}

export function createArrangeState(hand, levelRank) {
  return {
    mode: 'none',
    groups: defaultArrange(hand, levelRank),
    manualGroups: [],
  };
}

export function flattenGroups(groups) {
  return groups.flatMap((g) => g.cards);
}

export function kindFromCombo(combo) {
  if (!combo) return 'manual';
  switch (combo.type) {
    case COMBO.SINGLE: return 'single';
    case COMBO.PAIR: return 'pair';
    case COMBO.TRIPLE: return 'triple';
    case COMBO.FULLHOUSE: return 'fullhouse';
    case COMBO.STRAIGHT: return 'straight';
    case COMBO.CONSEC_PAIRS: return 'consec';
    case COMBO.PLATE: return 'plate';
    case COMBO.BOMB: return 'bomb';
    case COMBO.STRAIGHT_FLUSH: return 'sf';
    case COMBO.JOKER_BOMB: return 'bomb';
    default: return 'manual';
  }
}

/** True when a group is an arranged (labeled/stacked) unit, not the loose singles stream. */
export function isArrangedGroup(g) {
  if (!g) return false;
  if (g.kind === 'singles' || g.kind === 'single') return false;
  if (g.label) return true;
  return ['bomb', 'joker', 'level', 'sf', 'straight', 'plate', 'consec', 'fullhouse', 'triple', 'pair', 'manual'].includes(g.kind);
}

/**
 * Group only the selected cards into one labeled combo stack.
 * Remaining cards keep prior grouping where possible; loose leftovers become a singles row.
 */
export function arrangeSelectedCards(groups, selectedCards, levelRank) {
  const combo = analyzeCombo(selectedCards, levelRank);
  if (!combo) return { error: '选中的牌不是有效牌型' };
  const ids = new Set(selectedCards.map((c) => c.id));
  const kept = [];
  for (const g of groups || []) {
    const cards = g.cards.filter((c) => !ids.has(c.id));
    if (cards.length) kept.push({ ...g, cards });
  }
  const newGroup = {
    label: comboLabel(combo),
    kind: kindFromCombo(combo),
    source: 'manual', // 自主理 group: 一键理 must not touch these cards
    cards: selectedCards.slice(),
  };
  return { groups: normalizeGroups([...kept, newGroup], levelRank), combo };
}

/**
 * 一键理 while keeping 自主理 groups intact: only the cards that were not
 * grouped by 自主理 are fed to autoArrange. Called on the button and whenever
 * the hand changes while `arrangeMode === 'auto'`.
 */
export function autoArrangeKeepingManual(groups, hand, levelRank) {
  const byId = new Map((hand || []).map((c) => [c.id, c]));
  const kept = [];
  for (const g of groups || []) {
    if (g.source !== 'manual' || !g.cards?.length) continue;
    const cards = g.cards.map((c) => byId.get(c.id)).filter(Boolean);
    if (cards.length > 1) kept.push({ ...g, cards });
  }
  const used = new Set(kept.flatMap((g) => g.cards.map((c) => c.id)));
  const rest = (hand || []).filter((c) => !used.has(c.id));
  const auto = autoArrange(rest, levelRank).map((g) => ({ ...g, source: 'auto' }));
  return normalizeGroups([...kept, ...auto], levelRank);
}

/**
 * Ungroup only arranged groups that intersect the current selection.
 * Selected cards from those groups (and the rest of those groups) fold into the singles stream.
 */
export function restoreSelectedGroups(groups, selectedIds, levelRank) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (!selected.size) return { error: '请先选择要恢复的牌组', groups };
  const keep = [];
  const released = [];
  let touched = false;
  for (const g of groups || []) {
    const hit = g.cards.some((c) => selected.has(c.id));
    if (hit && isArrangedGroup(g)) {
      released.push(...g.cards);
      touched = true;
    } else {
      keep.push(g);
    }
  }
  if (!touched) return { error: '请选择已理好的牌组', groups };
  return { groups: normalizeGroups([...keep, { label: '', kind: 'singles', cards: released }], levelRank) };
}

/** Merge adjacent unlabeled singles and drop empties. */
export function normalizeGroups(groups, levelRank) {
  const out = [];
  let singles = null;
  for (const g of groups || []) {
    if (!g.cards?.length) continue;
    if ((g.kind === 'single' || g.kind === 'singles') && !g.label) {
      if (!singles) {
        singles = { label: '', kind: 'singles', cards: [] };
        out.push(singles);
      }
      singles.cards.push(...g.cards);
    } else {
      out.push({ ...g, cards: g.cards.slice() });
    }
  }
  if (singles) {
    singles.cards = sortHandDisplay(singles.cards, levelRank);
  }
  return out.filter((g) => g.cards.length);
}

export function regroupManual(hand, groupSpecs, levelRank) {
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
  if (rest.length) groups.push({ label: '', kind: 'singles', cards: sortHandDisplay(rest, levelRank) });
  return groups;
}

/** Re-apply arrange mode after hand changes. */
export function arrangeByMode(hand, levelRank, mode) {
  if (mode === 'auto') return autoArrange(hand, levelRank);
  if (mode === 'smart') return smartArrange(hand, levelRank);
  // manual: caller keeps groups; fall back to unsorted if forced rebuild
  return defaultArrange(hand, levelRank);
}
