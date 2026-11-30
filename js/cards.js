/**
 * Card model & deck for Guandan (2 decks, 108 cards).
 * Rank order for sequential plays: 2..A (natural).
 * Level cards & jokers have special comparison rules elsewhere.
 */

export const SUITS = ['S', 'H', 'C', 'D']; // spade heart club diamond
export const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };
export const SUIT_COLOR = { S: 'black', H: 'red', C: 'black', D: 'red' };
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const RANK_VALUE = Object.fromEntries(RANKS.map((r, i) => [r, i]));

let _uid = 0;

export function createCard(rank, suit, deck = 0) {
  return {
    id: `${rank}${suit}${deck}-${++_uid}`,
    rank,
    suit, // 'S'|'H'|'C'|'D'|'BJ'|'SJ'
    deck,
    isJoker: suit === 'BJ' || suit === 'SJ',
  };
}

export function createDeck() {
  _uid = 0;
  const cards = [];
  for (let d = 0; d < 2; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        cards.push(createCard(rank, suit, d));
      }
    }
    cards.push(createCard('BJ', 'BJ', d)); // big joker
    cards.push(createCard('SJ', 'SJ', d)); // small joker
  }
  return cards;
}

export function shuffle(cards) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function deal(cards) {
  const hands = [[], [], [], []];
  cards.forEach((c, i) => hands[i % 4].push(c));
  return hands;
}

/** Is this card a 逢人配 (hearts of current level)? */
export function isWild(card, levelRank) {
  return !card.isJoker && card.suit === 'H' && card.rank === levelRank;
}

/** Is this a level card (any suit of current level, including wild)? */
export function isLevelCard(card, levelRank) {
  return !card.isJoker && card.rank === levelRank;
}

export function cardLabel(card) {
  if (card.suit === 'BJ') return '大王';
  if (card.suit === 'SJ') return '小王';
  return `${SUIT_SYMBOL[card.suit]}${card.rank}`;
}

export function displayRank(card) {
  if (card.suit === 'BJ') return '王';
  if (card.suit === 'SJ') return '王';
  return card.rank;
}

/** Sort key for hand display (natural, jokers last). */
export function sortKey(card, levelRank) {
  if (card.suit === 'BJ') return 1000;
  if (card.suit === 'SJ') return 900;
  if (isLevelCard(card, levelRank)) return 800 + (card.suit === 'H' ? 1 : 0) + RANK_VALUE[card.rank] * 0.01;
  return RANK_VALUE[card.rank] * 10 + SUITS.indexOf(card.suit);
}

export function sortHand(cards, levelRank) {
  return cards.slice().sort((a, b) => sortKey(a, levelRank) - sortKey(b, levelRank));
}

export function cloneCard(c) {
  return { ...c };
}

export function cloneCards(cards) {
  return cards.map(cloneCard);
}
