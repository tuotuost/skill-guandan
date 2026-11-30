/**
 * Simple Guandan AI: play smallest beating combo, or discard weak singles when leading.
 */

import { analyzeCombo, canBeat, findBeatingPlays, COMBO } from './rules.js';
import { isWild, isLevelCard, RANK_VALUE } from './cards.js';

export function aiChoosePlay(hand, prevCombo, levelRank) {
  if (!hand.length) return { action: 'pass' };

  if (!prevCombo) {
    // Lead: prefer short weak combos, avoid bombs unless few cards
    const plays = findLeadingPlays(hand, levelRank);
    if (plays.length) {
      plays.sort((a, b) => a.power - b.power || a.size - b.size || rankVal(a.rank) - rankVal(b.rank));
      // Prefer non-bomb when hand is large
      const nonBomb = plays.filter((p) => p.power === 0);
      const choice = hand.length > 8 && nonBomb.length ? nonBomb[0] : plays[0];
      return { action: 'play', combo: choice, cards: choice.cards };
    }
    return { action: 'play', combo: analyzeCombo([hand[0]], levelRank), cards: [hand[0]] };
  }

  const beaters = findBeatingPlays(hand, prevCombo, levelRank, 30);
  if (!beaters.length) return { action: 'pass' };

  beaters.sort((a, b) => {
    // Prefer non-bomb; then smaller size; then weaker rank
    if ((a.power > 0) !== (b.power > 0)) return a.power > 0 ? 1 : -1;
    if (a.power !== b.power) return a.power - b.power;
    return a.size - b.size || rankVal(a.rank) - rankVal(b.rank);
  });

  // Don't waste big bombs early unless must
  const nonBomb = beaters.filter((p) => p.power === 0);
  const choice = nonBomb.length ? nonBomb[0] : beaters[0];
  return { action: 'play', combo: choice, cards: choice.cards };
}

function rankVal(r) {
  if (r === 'BJ') return 100;
  if (r === 'SJ') return 90;
  return RANK_VALUE[r] ?? 0;
}

function findLeadingPlays(hand, levelRank) {
  const results = [];
  const byRank = {};
  const wilds = [];
  for (const c of hand) {
    if (isWild(c, levelRank)) wilds.push(c);
    else if (c.isJoker || c.suit === 'BJ' || c.suit === 'SJ') {
      (byRank[c.suit] ||= []).push(c);
    } else (byRank[c.rank] ||= []).push(c);
  }

  for (const [rank, cards] of Object.entries(byRank)) {
    if (cards.length >= 1) {
      const combo = analyzeCombo([cards[0]], levelRank);
      if (combo) results.push(combo);
    }
    if (cards.length >= 2) {
      const combo = analyzeCombo(cards.slice(0, 2), levelRank);
      if (combo) results.push(combo);
    }
    if (cards.length >= 3) {
      const combo = analyzeCombo(cards.slice(0, 3), levelRank);
      if (combo) results.push(combo);
    }
    if (cards.length >= 4) {
      const combo = analyzeCombo(cards.slice(0, cards.length), levelRank);
      if (combo) results.push(combo);
    }
  }

  // full house attempt
  const triples = Object.entries(byRank).filter(([, c]) => c.length >= 3);
  const pairs = Object.entries(byRank).filter(([, c]) => c.length >= 2);
  for (const [tr, tc] of triples) {
    for (const [pr, pc] of pairs) {
      if (tr === pr) continue;
      const subset = [...tc.slice(0, 3), ...pc.slice(0, 2)];
      const combo = analyzeCombo(subset, levelRank);
      if (combo) results.push(combo);
    }
  }

  return results;
}

/** Tribute: give highest non-wild card (prefer jokers / high ranks). */
export function aiChooseTribute(hand, levelRank) {
  const sorted = hand.slice().sort((a, b) => tributeValue(b, levelRank) - tributeValue(a, levelRank));
  return sorted[0];
}

function tributeValue(c, levelRank) {
  if (c.suit === 'BJ') return 1000;
  if (c.suit === 'SJ') return 900;
  if (isWild(c, levelRank)) return 50;
  if (isLevelCard(c, levelRank)) return 100 + RANK_VALUE[c.rank];
  return RANK_VALUE[c.rank] ?? 0;
}

/** Return tribute: give a low card back. */
export function aiChooseReturnTribute(hand, levelRank) {
  const sorted = hand.slice().sort((a, b) => tributeValue(a, levelRank) - tributeValue(b, levelRank));
  return sorted[0];
}
