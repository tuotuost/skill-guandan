/** 底部「同花顺 ♠♥♣♦」花色标记的候选检测。
 *  按花色找出手牌里所有「5 张连续点数、同一花色」的组合；
 *  逢人配（红桃级牌）与王不参与，因为它们在牌型判定里是可变花色/万能牌。
 *  与 rules.js 的顺子窗口一致：A2345 也算同花顺。 */
import {RANKS, SUITS, isWild} from './cards.js';

export const SF_SUITS = SUITS.filter(s => ['S', 'H', 'C', 'D'].includes(s));

function straightFlushWindows() {
  const windows = [['A', '2', '3', '4', '5']]; // A 作最小
  for (let start = 0; start <= RANKS.length - 5; start++) windows.push(RANKS.slice(start, start + 5));
  return windows;
}

/** @returns {{S: Array<Array>, H: Array<Array>, C: Array<Array>, D: Array<Array>}} 每个花色下的候选五张牌 */
export function findStraightFlushGroups(hand, levelRank) {
  const out = Object.fromEntries(SF_SUITS.map(s => [s, []]));
  const windows = straightFlushWindows();
  for (const suit of SF_SUITS) {
    const byRank = new Map();
    for (const c of hand || []) {
      if (c.suit !== suit || c.isJoker || isWild(c, levelRank)) continue;
      if (!byRank.has(c.rank)) byRank.set(c.rank, []);
      byRank.get(c.rank).push(c);
    }
    for (const w of windows) {
      const choices = w.map(r => byRank.get(r) || []);
      if (choices.some(list => !list.length)) continue;
      // 同花色同点数可能有多张（技能额外发牌），生成所有组合供循环切换
      const build = (i, acc) => {
        if (i === choices.length) { out[suit].push(acc.slice()); return; }
        for (const c of choices[i]) build(i + 1, [...acc, c]);
      };
      build(0, []);
    }
  }
  return out;
}
