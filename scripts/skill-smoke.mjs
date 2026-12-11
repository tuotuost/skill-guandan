import test from 'node:test';
import assert from 'node:assert/strict';
import {createCard, isWild, sortHand} from '../js/cards.js';
import {renderSkillPick, showSkillDesc, escapeHtml} from '../js/ui.js';
import {COMBO, analyzeCombo, canBeat} from '../js/rules.js';
import {SKILL_GROUPS, dealSkillOffers, getGroup} from '../js/skills/catalog.js';
import {materializeInstances, afterPassSkills, afterPlaySkills, afterDealSkills, resolveSkillAction,
  runAISkills, skillEligible, highQCards, pickSkillGroup} from '../js/skills/engine.js';
import {createInitialState, addAI, startMatch, finishSkillPickAndDeal, runAITurn, playCards,
  pass, applySkillAction, publicState, rematchSameRoom, PHASE} from '../js/game.js';
const card = (rank, suit = 'S') => createCard(rank, suit, 77);
const ranks = (...rs) => rs.map((r,i) => card(r, ['S','C','D','H'][i%4]));
const skill = (s, seat, key) => s.skills.instances[seat].skills.find(x => x.key === key);
function base(groups = {0: 'G01'}) {
  let s = createInitialState({roomId: 'test'});
  for (let i=0;i<4;i++) s=addAI(s,i);
  s.phase=PHASE.PLAY;
  s.skills.chosen=Array.from({length:4}, (_,i) => groups[i] || null);
  s=materializeInstances(s);
  s.hands=Array.from({length:4}, () => ranks('3','6','9','J','A'));
  return s;
}
function event(s, cards, actor=1) {
  const combo=analyzeCombo(cards,s.bankLevel);
  assert.ok(combo, 'fixture must be a legal combo');
  s.lastCombo=combo;s.lastComboSeat=actor;s.leadSeat=actor;
  s.played=[[],[],[],[]];s.played[actor]=cards;
  return afterPlaySkills(s,actor,combo,cards).state;
}
function action(s, seat, payload, integrated=false) {
  const r=(integrated?applySkillAction:resolveSkillAction)(s,seat,payload);
  assert.equal(r.error,null);
  return r.state;
}
function activate(s, seat, key) {
  return action(s,seat,{kind:'activate',skillId:skill(s,seat,key).id});
}
function cycleLead(s) {
  const r=playCards(s,0,[s.hands[0][0]]);assert.equal(r.error,null);s=r.state;
  for(const seat of [1,2,3]){const r=pass(s,seat);assert.equal(r.error,null);s=r.state;}
  assert.equal(s.currentSeat,0);return s;
}
const triple = () => ranks('7','7','7');
const fullhouse = () => ranks('7','7','7','9','9');
const straight = () => ranks('3','4','5','6','7');
const bomb = () => ranks('8','8','8','8');
function seeded(seed) {return () => {seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};}
function withSeed(seed, fn) {const old=Math.random;Math.random=seeded(seed);try{return fn();}finally{Math.random=old;}}

test('catalog: exactly nine groups and thirteen original descriptions, no duplicated mechanics', () => {
  const text = [
    ['被动，轮到你压牌时，若选择不压，则积累1点“点数”，限5次','主动，可消耗2点点数获取一张【小王】、消耗3点点数获取一张【大王】、消耗4点点数获取一张【逢人配】级牌，限1次'],
    ['被动，当任意玩家打出1种新牌型时，积累1点点数，限5次','被动，拥有3点点数时，立即获得对【A】，拥有5点点数时，获取一张【逢人配】级牌 无限次数（因为点数最高5点，所以最多也只能获得对A和一张级牌）'],
    ['被动，当场上有玩家打出炸弹时，你选择弃置1张手牌 限3次'],
    ['被动，你打出顺子后，获取一张【逢人配】级牌，限1次','被动，其他任意玩家打出顺子时，你可以从这个顺子中选择1张牌放到自己的手牌 限2次'],
    ['被动，场上任意玩家打出三张或三带二时，将你手牌中的对子补充至三张 限3次'],
    ['主动，随机从JQK中获得1张牌加入手牌，限3次'],
    ['被动，开局时，你可以选择将最多两张手牌交给其他任意一名玩家 限1次','主动，若你拥有牌权，可以弃掉自己最大的2张牌，将牌权选择交给另一名玩家，限1次'],
    ['主动，轮到你压牌时，你可以从上一个玩家打出的牌中选择至多2张牌，然后跳过压牌 限1次'],
    ['主动，轮到你压牌时，可以弃置3张大于等于【Q】的牌，将上一手玩家的牌变成【A2345】顺子。限1次'],
  ];
  assert.equal(SKILL_GROUPS.length,9);
  assert.deepEqual(SKILL_GROUPS.map(g=>g.name),Array.from({length:9},(_,i)=>'技能组'+(i+1)));
  assert.deepEqual(SKILL_GROUPS.map(g=>g.skills.map(sk=>sk.text)),text);
  const keys=SKILL_GROUPS.flatMap(g=>g.skills.map(sk=>sk.key));
  assert.equal(keys.length,13);assert.equal(new Set(keys).size,13);
  assert.equal(getGroup('G10'),null);
});
test('offers: draw eight distinct groups, three per seat; every group can be omitted', () => {
  const omitted=new Set();
  for(let seed=1;seed<=300;seed++) {
    const offers=dealSkillOffers(seeded(Math.imul(seed, 0x9e3779b9)));
    assert.deepEqual(offers.map(x=>x.length),[3,3,3,3]);
    assert.ok(offers.every(x=>new Set(x).size===3),'每家三个候选互不相同');
    const flat=offers.flat();
    assert.ok(flat.every(id=>SKILL_GROUPS.some(g=>g.id===id)));
    assert.ok(new Set(flat).size<=8,'候选只能来自抽中的 8 组');
    omitted.add(SKILL_GROUPS.find(g=>!flat.includes(g.id)).id);
  }
  assert.equal(omitted.size,9);
});
test('pick rejects unavailable/repeated groups; AI chooses; own offers only', () => {
  let s=startMatch(base());
  assert.ok(pickSkillGroup(s,0,'G99').error);
  s=pickSkillGroup(s,0,s.skills.offered[0][0]).state;
  assert.ok(pickSkillGroup(s,0,s.skills.offered[0][1]).error);
  s=runAITurn(s);
  assert.ok(s.skills.chosen.every(Boolean),'四家都已选完');
  assert.deepEqual(publicState(s,1).skills.offered[0],['???','???','???']);
  s=finishSkillPickAndDeal(s);
  assert.equal(s.phase,PHASE.PLAY);assert.ok(s.hands.every(h=>h.length===27));
});
test('先发牌再选技能，四家选完直接开始对局且手牌不重发', () => {
  let s=startMatch(base());
  assert.equal(s.phase,PHASE.SKILL_PICK);
  assert.ok(s.hands.every(h=>h.length===27),'选技能前就已发牌');
  const dealt=s.hands.map(h=>h.map(c=>c.id));
  s=runAITurn(s);assert.ok(s.skills.chosen.every(Boolean),'四家都已选完');
  assert.deepEqual(s.hands.map(h=>h.map(c=>c.id)),dealt,'选技能过程不动手牌');
  s=finishSkillPickAndDeal(s);
  assert.equal(s.phase,PHASE.PLAY);
  assert.deepEqual(s.hands.map(h=>h.map(c=>c.id)),dealt,'选完技能不重新发牌');
});
test('UI renders exactly three group cards and the unchanged original description',()=>{
  const old=globalThis.document;
  const node=()=>({children:[],dataset:{},classList:{add(){},remove(){},toggle(){}},appendChild(child){this.children.push(child);}});
  const nodes=new Map(['#skill-offer-row','#skill-pick-timer','#skill-pick-status','#skill-desc-panel','#skill-desc-title','#skill-desc-body','#skill-desc-meta'].map(id=>[id,node()]));
  globalThis.document={querySelector:id=>nodes.get(id),querySelectorAll:()=>[],createElement:node};
  try {
    let s=startMatch(base());s.skills.offered[0]=['G01','G02','G03'];
    renderSkillPick(s,{skillPickSecondsLeft:30});
    const cards=nodes.get('#skill-offer-row').children;assert.equal(cards.length,3);
    for(let i=0;i<3;i++)for(const sk of getGroup(s.skills.offered[0][i]).skills)assert.ok(cards[i].innerHTML.includes(escapeHtml(sk.text)));
    s=base();showSkillDesc(s,0,'G01b');
    // 查看面板改成「图标 + 原文描述 + 剩余次数」的逐条自适应排版
    assert.match(nodes.get('#skill-desc-title').textContent,/人机1（自己） · 技能组1/);
    const items=nodes.get('#skill-desc-body').children;
    assert.equal(items.length,getGroup('G01').skills.length);
    for(let i=0;i<items.length;i++){
      const info=items[i].children[1];
      assert.equal(info.children[0].textContent,getGroup('G01').skills[i].text);
      assert.match(info.children[1].textContent,/剩余/);
    }
  } finally {globalThis.document=old;}
});
test('G01 earns only five points from passing, cap five and never from a play', () => {
  let s=base();
  s=event(s,triple());assert.equal(s.skills.points[0],0);
  for(let i=0;i<7;i++)s=afterPassSkills(s,0).state;
  assert.equal(s.skills.points[0],5);assert.equal(skill(s,0,'pass_point').usesLeft,0);
});
for(const [option,cost] of [['SJ',2],['BJ',3],['wild',4]]) test('G01 purchase '+option+' costs points and consumes exactly one use',()=>{
  let s=base();s.skills.points[0]=5;
  const before=s.hands[0].length;
  s=activate(s,0,'stamp_buy');s=action(s,0,{kind:'confirm',option});
  assert.equal(s.skills.points[0],5-cost);assert.equal(s.hands[0].length,before+1);
  assert.equal(skill(s,0,'stamp_buy').usesLeft,0);
  assert.ok(s.hands[0].some(c=>option==='wild'?isWild(c,s.bankLevel):c.suit===option));
  assert.ok(!skillEligible(s,0,'G01b').ok);
});
test('G01 invalid/insufficient purchase is atomic, cancellation does not consume',()=>{
  let s=base();s.skills.points[0]=2;s=activate(s,0,'stamp_buy');
  const r=resolveSkillAction(s,0,{kind:'confirm',option:'wild'});
  assert.ok(r.error);assert.deepEqual(r.state,s);
  s=action(s,0,{kind:'cancel'});assert.equal(skill(s,0,'stamp_buy').usesLeft,1);
});
test('G01 AI spends available points on a usable card and honors the one-use cap',()=>{
  let s=base();s.skills.points[0]=2;const n=s.hands[0].length;s=runAISkills(s);
  assert.equal(s.hands[0].length,n+1);assert.equal(s.skills.points[0],0);assert.equal(skill(s,0,'stamp_buy').usesLeft,0);
  assert.ok(s.hands[0].some(c=>c.suit==='SJ'));assert.equal(runAISkills(s).hands[0].length,n+1);
});
test('G02 novel types only, pair of A at three points, one wild at five, no repeat reward',()=>{
  let s=base({0:'G02'});const initial=s.hands[0].length;
  s=event(s,ranks('4'));s=event(s,ranks('5'));assert.equal(s.skills.points[0],1);
  s=event(s,ranks('6','6'));s=event(s,triple());
  assert.equal(s.skills.points[0],3);assert.equal(s.hands[0].length,initial+2);
  assert.equal(s.hands[0].filter(c=>c.rank==='A').length,3);
  s=event(s,straight());s=event(s,bomb());s=event(s,fullhouse());
  assert.equal(s.skills.points[0],5);assert.equal(s.hands[0].length,initial+3);
  assert.equal(skill(s,0,'newtype_point').usesLeft,0);
  assert.equal(s.hands[0].filter(c=>isWild(c,s.bankLevel)).length,1);
});
test('G03 triggers on normal bomb, straight flush and joker bomb; three discards only',()=>{
  let s=base({0:'G03'});
  for(const cards of [bomb(),['3','4','5','6','7'].map(r=>card(r)),[card('SJ','SJ'),card('SJ','SJ'),card('BJ','BJ'),card('BJ','BJ')]]) {
    s=event(s,cards);assert.equal(s.skills.prompt.kind,'bomb_discard');
    const before=s.hands[0].length;
    s=action(s,0,{kind:'confirm',cardId:s.hands[0][0].id});assert.equal(s.hands[0].length,before-1);
  }
  assert.equal(skill(s,0,'bomb_discard').usesLeft,0);s=event(s,bomb());assert.equal(s.skills.prompt,null);
});
test('G03 AI/timeout must discard, foreign card rejected atomically',()=>{
  let s=event(base({0:'G03'}),bomb());
  const r=resolveSkillAction(s,0,{kind:'confirm',cardId:'foreign'});assert.ok(r.error);assert.deepEqual(r.state,s);
  s=action(s,0,{kind:'cancel'});assert.equal(skill(s,0,'bomb_discard').usesLeft,2);assert.equal(s.hands[0].length,4);
  s=event(s,bomb());const before=s.hands[0].length;s=runAISkills(s);
  assert.equal(s.skills.prompt,null);assert.equal(s.hands[0].length,before-1);
});
test('G04 own straight gains wild only once, including when original hand would finish',()=>{
  let s=base({0:'G04'});s.hands[0]=straight();
  const r=playCards(s,0,s.hands[0]);assert.equal(r.error,null);s=r.state;
  assert.equal(s.hands[0].length,1);assert.ok(isWild(s.hands[0][0],s.bankLevel));assert.equal(s.finished[0],false);
  s=event(s,straight(),0);assert.equal(s.hands[0].length,1);
});
test('G04 acquire a real straight card, remove table copy, preserve comparison size and two-use limit',()=>{
  let s=base({0:'G04'});
  for(let i=0;i<2;i++) {
    s=event(s,straight());const chosen=s.skills.prompt.cards[2];
    const before=s.hands[0].length;s=action(s,0,{kind:'confirm',cardId:chosen.id});
    assert.equal(s.hands[0].length,before+1);assert.ok(!s.played[1].some(c=>c.id===chosen.id));
    assert.equal(s.lastCombo.type,COMBO.STRAIGHT);assert.equal(s.lastCombo.size,5);
    assert.ok(canBeat(s.lastCombo,analyzeCombo(ranks('4','5','6','7','8'),s.bankLevel),s.bankLevel));
  }
  s=event(s,straight());assert.equal(s.skills.prompt,null);
});
test('G04 AI responds to another straight and itself leads a straight to trigger own passive',()=>{
  let s=event(base({0:'G04'}),straight());const before=s.hands[0].length;s=runAISkills(s);
  assert.equal(s.skills.prompt,null);assert.equal(s.hands[0].length,before+1);
  s=base({0:'G04'});s.hands[0]=[...straight(),card('A')];s=runAITurn(s);
  assert.equal(skill(s,0,'own_straight_wild').usesLeft,0);assert.ok(s.hands[0].some(c=>isWild(c,s.bankLevel)));
});
test('G05 triple and fullhouse both extend exactly one natural pair; no pair means no effect/use',()=>{
  let s=base({0:'G05'});
  for(const cards of [triple(),fullhouse(),triple()]) {
    s.hands[0]=ranks('A','A','9','9');s=event(s,cards);
    assert.equal(s.hands[0].length,5);
    assert.ok(['A','9'].some(r=>s.hands[0].filter(c=>c.rank===r).length===3));
  }
  assert.equal(skill(s,0,'rush_refill').usesLeft,0);
  s=base({0:'G05'});s.hands[0]=ranks('3','4','5');s=event(s,triple());
  assert.equal(s.hands[0].length,3);assert.equal(skill(s,0,'rush_refill').usesLeft,3);
});
test('G05 ignores jokers/wild masquerading as natural pairs and reacts on AI own triple',()=>{
  let s=base({0:'G05'});s.hands[0]=[card('SJ','SJ'),card('SJ','SJ'),card('2','H'),card('2','S')];
  s=event(s,triple());assert.equal(s.hands[0].length,4);
  s=event(base({0:'G05'}),ranks('6','6','6'));s.hands[0]=[...triple(),...ranks('A','A')];s=runAITurn(s);
  assert.equal(skill(s,0,'rush_refill').usesLeft,2);
});
test('G06 active random J/Q/K, three uses; never triggered by bombs',()=>{
  let s=base({0:'G06'});const before=s.hands[0].length;s=event(s,bomb());
  assert.equal(s.hands[0].length,before);s.lastCombo=null;s.lastComboSeat=null;
  for(let i=0;i<3;i++) {
    const ids=new Set(s.hands[0].map(c=>c.id));s=activate(s,0,'random_jqk');
    const added=s.hands[0].filter(c=>!ids.has(c.id));assert.equal(added.length,1);assert.ok(['J','Q','K'].includes(added[0].rank));
    assert.ok(!skillEligible(s,0,'G06a').ok);
    if(i<2)s=cycleLead(s);
  }
  assert.equal(skill(s,0,'random_jqk').usesLeft,0);assert.ok(!skillEligible(s,0,'G06a').ok);
});
test('G06 AI uses once per turn across three turns, not three times in one turn',()=>{
  let s=base({0:'G06'});const n=s.hands[0].length;
  for(let i=0;i<3;i++){s=runAISkills(s);const after=s.hands[0].length;s=runAISkills(s);assert.equal(s.hands[0].length,after);if(i<2)s=cycleLead(s);}
  assert.equal(s.hands[0].length,n+1);assert.equal(skill(s,0,'random_jqk').usesLeft,0);
});
test('G07 opening gift transfers two physical cards once; passive cannot be reactivated',()=>{
  let s=afterDealSkills(base({0:'G07'}));const ids=s.hands[0].slice(0,2).map(c=>c.id);const n=s.hands[1].length;
  s=action(s,0,{kind:'confirm',cardIds:ids,targetSeat:1});
  assert.equal(s.hands[0].length,3);assert.equal(s.hands[1].length,n+2);assert.ok(ids.every(id=>s.hands[1].some(c=>c.id===id)));
  assert.equal(skill(s,0,'opening_gift').usesLeft,0);assert.equal(s.skills.openingDone[0],true);
  assert.equal(afterDealSkills(s).skills.prompt,null);assert.ok(!skillEligible(s,0,'G07a').ok);
});
test('G07 rejects self/out-of-range targets and duplicate/>2 cards without modifying state',()=>{
  const s=afterDealSkills(base({0:'G07'}));const id=s.hands[0][0].id;
  for(const payload of [{cardIds:[id],targetSeat:0},{cardIds:[id],targetSeat:8},{cardIds:[id,id],targetSeat:1},{cardIds:s.hands[0].slice(0,3).map(c=>c.id),targetSeat:1},{cardIds:['foreign'],targetSeat:1}]) {
    const r=resolveSkillAction(s,0,{kind:'confirm',...payload});assert.ok(r.error);assert.deepEqual(r.state,s);
  }
  const done=action(s,0,{kind:'cancel'});assert.equal(done.skills.openingDone[0],true);assert.equal(skill(done,0,'opening_gift').usesLeft,0);
});
test('G07 cede discards largest two by game strength, not selected cards; target owns free lead',()=>{
  let s=base({0:'G07'});s.hands[0]=[card('3'),card('A'),card('2','H'),card('BJ','BJ')];
  const expected=sortHand(s.hands[0],s.bankLevel).slice(-2).map(c=>c.id);s=activate(s,0,'cede_lead');
  s=action(s,0,{kind:'confirm',targetSeat:2,cardIds:[s.hands[0][0].id]},true);
  assert.ok(expected.every(id=>!s.hands[0].some(c=>c.id===id)));assert.equal(s.currentSeat,2);assert.equal(s.leadSeat,2);
  assert.equal(s.lastCombo,null);assert.equal(skill(s,0,'cede_lead').usesLeft,0);
  s.currentSeat=0;assert.equal(skillEligible(s,0,'G07b').ok,false);assert.match(skillEligible(s,0,'G07b').reason,/次数用尽/);
});
test('G07 can cede when the current player is the previous winning player',()=>{
  let s=event(base({0:'G07'}),ranks('7'),0);s.hands[0]=ranks('3','8','K','A');
  assert.equal(skillEligible(s,0,'G07b').ok,true);s=activate(s,0,'cede_lead');
  s=action(s,0,{kind:'confirm',targetSeat:2},true);assert.equal(s.currentSeat,2);assert.equal(s.lastCombo,null);
});
test('G07 AI executes opening gift and cedes lead without accidentally playing for the old seat',()=>{
  let s=afterDealSkills(base({0:'G07'}));s=runAITurn(s);
  assert.equal(s.hands[0].length,3);assert.equal(skill(s,0,'opening_gift').usesLeft,0);
  s=base({0:'G07'});s.hands[0]=ranks('3','8','K','A');s=runAITurn(s);
  assert.equal(s.currentSeat,2);assert.equal(s.hands[0].length,2);assert.equal(s.history.length,0);
});
test('G08 acquire up to two cards from last successful play (not last passing seat), then pass exactly once',()=>{
  let s=base({0:'G08'});s=event(s,ranks('7','7'),1);s.currentSeat=0;s.passCount=1;
  const ids=s.played[1].map(c=>c.id),n=s.hands[0].length;s=activate(s,0,'seize_pass');
  s=action(s,0,{kind:'confirm',cardIds:ids},true);
  assert.equal(s.hands[0].length,n+2);assert.equal(s.history.filter(x=>x.action==='pass').length,1);
  assert.equal(s.currentSeat,1);assert.equal(s.passCount,2);assert.equal(s.lastCombo.size,2);assert.equal(s.played[1].length,0);
});
test('G08 duplicate/foreign/more than two cards rejected; AI uses it while following',()=>{
  let s=event(base({0:'G08'}),triple());s=activate(s,0,'seize_pass');const ids=s.played[1].map(c=>c.id);
  for(const cardIds of [[ids[0],ids[0]],['foreign'],ids]){const r=resolveSkillAction(s,0,{kind:'confirm',cardIds});assert.ok(r.error);assert.deepEqual(r.state,s);}
  s=event(base({0:'G08'}),triple());s.hands[0]=ranks('3','6','8');s=runAITurn(s);
  assert.equal(skill(s,0,'seize_pass').usesLeft,0);assert.equal(s.history.at(-1).action,'pass');assert.equal(s.currentSeat,1);
});
test('G08 at most two also allows zero cards, consumes its use and passes once',()=>{
  let s=event(base({0:'G08'}),triple());const n=s.hands[0].length;s=activate(s,0,'seize_pass');
  s=action(s,0,{kind:'confirm',cardIds:[]},true);assert.equal(s.hands[0].length,n);
  assert.equal(skill(s,0,'seize_pass').usesLeft,0);assert.equal(s.history.filter(x=>x.action==='pass').length,1);
});
test('G09 costs exactly three unique Q-or-higher cards, transforms even a bomb to valid A2345; no automatic pass',()=>{
  let s=event(base({0:'G09'}),bomb());s.hands[0]=ranks('Q','K','A','3','4','5','6','7');s.currentSeat=0;
  s=activate(s,0,'force_a2345');const ids=highQCards(s.hands[0]).map(c=>c.id);
  s=action(s,0,{kind:'confirm',cardIds:ids},true);
  assert.equal(s.currentSeat,0);assert.equal(s.hands[0].length,5);assert.equal(s.lastCombo.type,COMBO.STRAIGHT);assert.equal(s.lastCombo.rank,'5');
  assert.deepEqual(s.played[1].map(c=>c.rank),['A','2','3','4','5']);assert.equal(skill(s,0,'force_a2345').usesLeft,0);
  const r=playCards(s,0,s.hands[0]);assert.equal(r.error,null);
});
test('G09 rejects duplicates, lower cards and own free lead; private cost choices stay hidden',()=>{
  let s=event(base({0:'G09'}),bomb());s.hands[0]=ranks('Q','K','A','3');s=activate(s,0,'force_a2345');
  for(const cardIds of [[s.hands[0][0].id,s.hands[0][0].id,s.hands[0][1].id],s.hands[0].slice(1).map(c=>c.id)]) {
    const r=resolveSkillAction(s,0,{kind:'confirm',cardIds});assert.ok(r.error);assert.deepEqual(r.state,s);
  }
  assert.equal(publicState(s,1).skills.prompt.cards.length,0);assert.equal(publicState(s,0).skills.prompt.cards.length,3);
  s=base({0:'G09'});s.hands[0]=ranks('Q','K','A');assert.equal(skillEligible(s,0,'G09a').ok,false);
  assert.equal(highQCards([card('Q'),card('SJ','SJ'),card('BJ','BJ'),card('J')]).length,3);
});
test('G09 AI transforms and responds by legally beating the resulting straight',()=>{
  let s=event(base({0:'G09'}),bomb());s.hands[0]=ranks('Q','K','A','3','4','5','6','7');s.currentSeat=0;s=runAITurn(s);
  assert.equal(skill(s,0,'force_a2345').usesLeft,0);assert.equal(s.history.at(-1).action,'play');assert.equal(s.finished[0],true);
});
test('finished players never gain new cards, points, or prompts from passive events',()=>{
  for(const group of ['G02','G03','G04','G05']) {
    let s=base({0:group});s.finished[0]=true;s.hands[0]=[];
    for(const cards of [straight(),bomb(),triple(),fullhouse()])s=event(s,cards);
    assert.equal(s.hands[0].length,0);assert.equal(s.skills.points[0],0);assert.equal(s.skills.prompt,null);
  }
});
test('a skill cannot activate off-turn or interrupt a pending prompt; gameplay is blocked server-side too',()=>{
  let s=base({0:'G06',1:'G03'});s.currentSeat=1;
  assert.equal(skillEligible(s,0,'G06a').ok,false);
  s.currentSeat=0;s=event(s,bomb(),0);
  assert.equal(skillEligible(s,0,'G06a').ok,false);assert.ok(playCards(s,0,[s.hands[0][0]]).error);assert.ok(pass(s,0).error);
});
test('bomb discard can finish off-turn; releasing prompt advances even if the playing actor finished',()=>{
  let s=base({1:'G03'});s.hands[0]=bomb();s.hands[1]=ranks('3');
  s=playCards(s,0,s.hands[0]).state;assert.equal(s.finished[0],true);assert.equal(s.currentSeat,0);
  s=action(s,1,{kind:'confirm',cardId:s.hands[1][0].id},true);
  assert.equal(s.finished[1],true);assert.deepEqual(s.finishOrder,[0,1]);assert.equal(s.currentSeat,2);
});
test('discarding last cards via G07/G09 participates in settlement correctly',()=>{
  let s=base({0:'G07'});s.hands[0]=ranks('A','K');s.finished[1]=true;s.finished[2]=true;s.hands[1]=[];s.hands[2]=[];s.finishOrder=[1,2];
  s=activate(s,0,'cede_lead');s=action(s,0,{kind:'confirm',targetSeat:3},true);
  assert.equal(s.phase,PHASE.SETTLE);assert.deepEqual(s.finishOrder,[1,2,0,3]);
  s=event(base({0:'G09'}),bomb());s.hands[0]=ranks('Q','K','A');s=activate(s,0,'force_a2345');
  s=action(s,0,{kind:'confirm',cardIds:s.hands[0].map(c=>c.id)},true);
  assert.equal(s.finished[0],true);assert.equal(s.currentSeat,1);
});
test('queued human/AI prompts renew deadlines and advance the held turn only after all resolve',()=>{
  let s=base({1:'G03',2:'G03'});s.hands[0]=[...bomb(),card('A')];s=playCards(s,0,s.hands[0].slice(0,4)).state;
  assert.equal(s.skills.prompt.seat,1);assert.equal(s.skills.promptQueue.length,1);
  s.skills.promptQueue[0].deadline=1;
  s=action(s,1,{kind:'cancel'},true);assert.equal(s.currentSeat,0);assert.ok(s.skills.prompt.deadline>Date.now());
  s=action(s,2,{kind:'cancel'},true);assert.equal(s.currentSeat,1);assert.equal(s.skills.pendingTurn,null);
});
test('next hand redraws skill offers before tribute, preserves levels and refreshes uses',()=>{
  let s=base();s.phase=PHASE.SETTLE;s.level.us='7';s.bankLevel='7';
  s.settlement={matchOver:false};s.tributeState={pending:[{from:1,to:0}],steps:[{from:1,to:0,card:null}],firstLead:0};
  s=rematchSameRoom(s);assert.equal(s.phase,PHASE.SKILL_PICK);assert.deepEqual(s.skills.offered.map(x=>x.length),[3,3,3,3]);assert.equal(s.level.us,'7');
  s=finishSkillPickAndDeal(s);assert.equal(s.phase,PHASE.TRIBUTE);assert.ok(s.skills.instances.every(Boolean));
});
test('40 seeded full AI hands finish without stalled prompts, illegal turns, resurrected players or duplicate card IDs',()=>{
  const coverage=new Set();
  for(let seed=1;seed<=40;seed++)withSeed(seed,()=>{
    let s=startMatch(base());
    // Exercise all nine groups, not only the AI's favorite offers.
    s.skills.offered=Array.from({length:4},(_,seat)=>['G'+String((seed+seat)%9+1).padStart(2,'0'),'G'+String((seed+seat+4)%9+1).padStart(2,'0'),'G'+String((seed+seat+7)%9+1).padStart(2,'0')]);
    for(let seat=0;seat<4;seat++)s=pickSkillGroup(s,seat,s.skills.offered[seat][0]).state;
    s.skills.chosen.forEach(id=>coverage.add(id));s=finishSkillPickAndDeal(s);
    let steps=0;
    while(s.phase!==PHASE.SETTLE && steps++<1500) {
      const before=JSON.stringify(s);s=runAITurn(s);
      assert.notEqual(JSON.stringify(s),before,'AI stalled: seed '+seed+' step '+steps);
      const ids=[...s.hands.flat(),...s.played.flat()].map(c=>c.id);assert.equal(ids.length,new Set(ids).size,'duplicate card: seed '+seed);
      for(let seat=0;seat<4;seat++)if(s.finished[seat])assert.equal(s.hands[seat].length,0,'finished player revived');
      if(s.phase===PHASE.PLAY && !s.skills.prompt)assert.equal(s.finished[s.currentSeat],false,'turn belongs to finished player');
    }
    assert.equal(s.phase,PHASE.SETTLE,'seed '+seed+' failed to settle after '+steps+' steps');
    assert.equal(new Set(s.finishOrder).size,4);assert.equal(s.skills.prompt,null);
  });
  assert.equal(coverage.size,9);
});