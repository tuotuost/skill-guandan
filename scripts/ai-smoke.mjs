/**
 * Smoke tests for Guandan AI policy.
 * Run: node scripts/ai-smoke.mjs
 */

import { createCard } from '../js/cards.js';
import { analyzeCombo, COMBO } from '../js/rules.js';
import { aiChoosePlay, _test } from '../js/ai.js';

let failed = 0;

function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('ok:', msg);
  }
}

function card(rank, suit = 'S', deck = 0) {
  return createCard(rank, suit, deck);
}

const level = '2';

// 1) Lead prefers shaped combo (straight) over dumping bomb / high single
{
  const hand = [
    card('3', 'S'), card('4', 'H'), card('5', 'C'), card('6', 'D'), card('7', 'S'),
    card('3', 'H'), card('3', 'C'), card('3', 'D'), // bomb available
    card('A', 'S'), card('K', 'S'),
  ];
  const choice = aiChoosePlay(hand, null, level);
  assert(choice.action === 'play', 'lead returns play');
  assert(choice.combo.power === 0, 'lead avoids bomb when shaped play exists');
  assert(
    choice.combo.type === COMBO.STRAIGHT ||
      choice.combo.type === COMBO.FULLHOUSE ||
      choice.combo.type === COMBO.TRIPLE ||
      choice.combo.type === COMBO.PAIR,
    `lead prefers structure over lone high single (got ${choice.combo.type})`,
  );
  assert(choice.combo.type !== COMBO.SINGLE || rankLow(choice.combo.rank), 'lead does not dump A/K single first');
}

function rankLow(r) {
  return !['A', 'K', 'BJ', 'SJ'].includes(r);
}

// 2) Never beat teammate when following (unless finishing)
{
  const hand = [
    card('5', 'S'), card('5', 'H'),
    card('9', 'S'), card('9', 'H'), card('9', 'C'),
  ];
  const prev = analyzeCombo([card('4', 'D'), card('4', 'C')], level);
  const beat = aiChoosePlay(hand, prev, level, { seat: 0, lastComboSeat: 2 });
  assert(beat.action === 'pass', 'pass when only options would beat teammate');

  const opp = aiChoosePlay(hand, prev, level, { seat: 0, lastComboSeat: 1 });
  assert(opp.action === 'play', 'beat opponent pair with own pair');
  assert(opp.combo.type === COMBO.PAIR, 'follow opponent with matching non-bomb');
}

// 3) Finishing over teammate is allowed
{
  const hand = [card('8', 'S'), card('8', 'H')];
  const prev = analyzeCombo([card('5', 'D'), card('5', 'C')], level);
  const choice = aiChoosePlay(hand, prev, level, { seat: 1, lastComboSeat: 3 });
  assert(choice.action === 'play', 'may beat teammate to empty hand');
  assert(choice.cards.length === 2, 'finisher uses entire hand');
}

// 4) Early game: pass rather than waste bomb on a small single
{
  const hand = [
    card('9', 'S'), card('9', 'H'), card('9', 'C'), card('9', 'D'),
    card('3', 'S'), card('4', 'S'), card('5', 'S'), card('6', 'S'),
    card('7', 'S'), card('8', 'S'), card('10', 'S'), card('J', 'S'),
  ];
  const prev = analyzeCombo([card('A', 'H')], level);
  const choice = aiChoosePlay(hand, prev, level, { seat: 0, lastComboSeat: 1 });
  assert(choice.action === 'pass', 'save bomb early instead of bombing a single');
}

// 5) Leading finds 三带二
{
  const hand = [
    card('4', 'S'), card('4', 'H'), card('4', 'C'),
    card('6', 'S'), card('6', 'H'),
    card('K', 'S'), card('A', 'S'),
  ];
  const plays = _test.findLeadingPlays(hand, level);
  assert(plays.some((p) => p.type === COMBO.FULLHOUSE), 'leading enumerator finds fullhouse');
  const choice = aiChoosePlay(hand, null, level);
  assert(choice.combo.type === COMBO.FULLHOUSE, 'lead prefers fullhouse over singles');
}

// 6) Teammate helper
{
  assert(_test.isTeammateSeat(0, 2) === true, 'seats 0 and 2 are teammates');
  assert(_test.isTeammateSeat(0, 1) === false, 'seats 0 and 1 are opponents');
  assert(_test.isTeammateSeat(0, 0) === false, 'same seat is not teammate play');
}

if (failed) {
  console.error(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nAll AI smoke tests passed');
