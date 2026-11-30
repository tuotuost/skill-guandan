/**
 * Smoke test: skill catalog, pick → deal → play with G05 spawn refill.
 */
import {
  createInitialState, addPlayer, addAI, fillAI, startMatch,
  finishSkillPickAndDeal, playCards, pass, runAITurn, PHASE,
} from '../js/game.js';
import { SKILL_GROUPS } from '../js/skills/catalog.js';
import {
  pickSkillGroup, afterPlaySkills, spawnCard, materializeInstances,
} from '../js/skills/engine.js';
import { analyzeCombo, COMBO } from '../js/rules.js';

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('ok:', msg);
  }
}

assert(SKILL_GROUPS.length === 18, `18 skill groups (got ${SKILL_GROUPS.length})`);
assert(SKILL_GROUPS.every((g) => g.id && g.name && g.skills?.length), 'groups have skills');

let s = createInitialState({ roomId: 't' });
s.phase = PHASE.LOBBY;
s = addPlayer(s, 0, { id: 'p0', name: '玩家', isAI: false, isHost: true });
s = fillAI(s);
s = startMatch(s);
assert(s.phase === PHASE.SKILL_PICK, 'phase skill_pick');
assert(s.skills.offered.every((o) => o.length === 3), '3 offers each');
const flat = s.skills.offered.flat();
assert(new Set(flat).size === 12, '12 distinct groups');

// Force G05 for seat 0 if available, else pick first
const offer0 = s.skills.offered[0];
const pick0 = offer0.includes('G05') ? 'G05' : offer0[0];
s = pickSkillGroup(s, 0, pick0).state;
s = runAITurn(s);
assert(s.skills.chosen.filter(Boolean).length >= 1, 'at least seat0 picked');
// Finish remaining
s = finishSkillPickAndDeal(s);
assert(s.phase === PHASE.PLAY || s.phase === PHASE.TRIBUTE, `dealt phase=${s.phase}`);
assert(s.skills.instances.every(Boolean), 'instances materialized');
assert(s.hands.every((h) => h.length === 27), '27 cards each');

// Unit: G05 rush — extend a random pair to triple on fullhouse
s.skills.chosen = ['G01', 'G05', 'G08', 'G03'];
s = materializeInstances(s);
s.hands[1] = [
  spawnCard('A', 'S'), spawnCard('A', 'H'),
  spawnCard('2', 'C'), spawnCard('2', 'D'),
]; // AA22 → AAA or 222
s.phase = PHASE.PLAY;
const fhCards = [
  spawnCard('7', 'S'), spawnCard('7', 'H'), spawnCard('7', 'C'),
  spawnCard('9', 'D'), spawnCard('9', 'S'),
];
const combo = analyzeCombo(fhCards, s.bankLevel);
assert(combo?.type === COMBO.FULLHOUSE, 'fullhouse combo');
const before = s.hands[1].length;
const { state: s2 } = afterPlaySkills(s, 0, combo, fhCards);
assert(s2.hands[1].length === before + 1, `G05 pair→triple (+1 card, now ${s2.hands[1].length})`);
const counts = {};
for (const c of s2.hands[1]) counts[c.rank] = (counts[c.rank] || 0) + 1;
assert(
  counts.A === 3 || counts['2'] === 3,
  `G05 made a triple (A=${counts.A || 0}, 2=${counts['2'] || 0})`,
);
assert(
  (s2.skills.banners || []).some((b) => b.text.includes('快冲')),
  'banner mentions 快冲',
);
// No pair → no consume
s2.hands[1] = [spawnCard('3', 'S'), spawnCard('4', 'H'), spawnCard('5', 'C')];
const usesBefore = s2.skills.instances[1].skills[0].usesLeft;
const { state: s3 } = afterPlaySkills(s2, 0, combo, fhCards);
assert(s3.skills.instances[1].skills[0].usesLeft === usesBefore, 'G05 no consume when no pair');
assert(s3.hands[1].length === 3, 'G05 no spawn when no pair');

// Play through a short AI game
s = createInitialState({ roomId: 't2' });
s = addPlayer(s, 0, { id: 'p0', name: '玩家', isAI: false, isHost: true });
s = fillAI(s);
s = startMatch(s);
s = finishSkillPickAndDeal(s);
let steps = 0;
while (steps++ < 500 && s.phase !== PHASE.SETTLE) {
  if (s.skills?.prompt) {
    s = runAITurn(s);
    continue;
  }
  if (s.phase !== PHASE.PLAY) break;
  const seat = s.currentSeat;
  if (s.seats[seat]?.isAI) {
    s = runAITurn(s);
  } else {
    // human acts as AI for smoke
    s.seats[seat].isAI = true;
    s = runAITurn(s);
    if (s.seats[seat]) s.seats[seat].isAI = false;
  }
}
assert(s.phase === PHASE.SETTLE || steps > 50, `game progressed (phase=${s.phase}, steps=${steps})`);

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll skill smoke checks passed');
