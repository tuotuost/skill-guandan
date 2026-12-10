import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createCard} from '../js/cards.js';
import {analyzeCombo} from '../js/rules.js';
import {createInitialState, addAI, playCards, pass, applySkillAction, publicState, startMatch, finishSkillPickAndDeal, runAITurn, PHASE} from '../js/game.js';
import {materializeInstances, skillEligible, resolveSkillAction, runAISkills, afterPlaySkills} from '../js/skills/engine.js';
import {activeUsedThisTurn, beginPlayTurn} from '../js/skills/turn-limit.js';
import {getGroup} from '../js/skills/catalog.js';
import {showSkillDesc, showAllSkillGroups, renderSkillIcons} from '../js/ui.js';
import {createTurnClock, syncTurnClock} from '../js/timing.js';
const card=(rank,suit='S')=>createCard(rank,suit,88);
const cards=(...rs)=>rs.map((r,i)=>card(r,['S','C','D','H'][i%4]));
const clone=s=>JSON.parse(JSON.stringify(s));
function base(group='G06') {
  let s=createInitialState({roomId:'turn-limit'});for(let i=0;i<4;i++)s=addAI(s,i);
  s.phase=PHASE.PLAY;s.skills.pickDeadline=123;s.skills.chosen=[group,null,null,null];s=materializeInstances(s);
  s.hands=Array.from({length:4},()=>cards('3','6','9','J','Q','K','A'));
  beginPlayTurn(s,0);return s;
}
const active=s=>s.skills.instances[0].skills.find(sk=>sk.type==='active');
function activate(s) {const r=resolveSkillAction(s,0,{kind:'activate',skillId:active(s).id});assert.equal(r.error,null);return r.state;}
function follow(s) {s.lastCombo=analyzeCombo(cards('8','8'),'2');s.lastComboSeat=1;s.played[1]=s.lastCombo.cards;return s;}
function fixture(group) {let s=base(group);if(group==='G01')s.skills.points[0]=5;if(['G08','G09'].includes(group))s=follow(s);return s;}
function payload(group,s) {
  if(group==='G01')return {kind:'confirm',option:'SJ'};
  if(group==='G07')return {kind:'confirm',targetSeat:1};
  if(group==='G08')return {kind:'confirm',cardIds:[]};
  if(group==='G09')return {kind:'confirm',cardIds:s.hands[0].filter(c=>['Q','K','A'].includes(c.rank)).map(c=>c.id)};
}
function cycle(s) {
  const r=playCards(s,0,[s.hands[0][0]]);assert.equal(r.error,null);s=r.state;
  for(const seat of [1,2,3]){const r=pass(s,seat);assert.equal(r.error,null);s=r.state;}
  assert.equal(s.currentSeat,0);return s;
}
for(const group of ['G01','G06','G07','G08','G09'])test(group+' marks exactly the successfully used play turn',()=>{
  const before=fixture(group),serial=before.turnSerial;let s=activate(before);
  if(group!=='G06'){assert.equal(activeUsedThisTurn(s,0),false);const r=resolveSkillAction(s,0,payload(group,s));assert.equal(r.error,null);s=r.state;}
  assert.equal(s.skills.activeUsedTurn[0],serial);assert.equal(before.skills.activeUsedTurn[0],null);
  if(group==='G07'){assert.equal(s.currentSeat,1);assert.equal(s.turnSerial,serial+1);assert.equal(activeUsedThisTurn(s,1),false);}
  else assert.equal(activeUsedThisTurn(s,0),true);
});
test('G06 duplicate activation rejects atomically even though per-hand uses remain',()=>{
  const s=activate(base()),before=clone(s),r=resolveSkillAction(s,0,{kind:'activate',skillId:'G06a'});
  assert.match(r.error,/本回合已使用/);assert.deepEqual(r.state,before);assert.deepEqual(s,before);assert.equal(active(s).usesLeft,2);
});
test('one active slot is shared across different active skills, not just per skill ID',()=>{
  let s=fixture('G01');s.skills.instances[0].skills.push({...getGroup('G06').skills[0],usesLeft:3,maxUses:3});
  s=activate(s);s=resolveSkillAction(s,0,{kind:'confirm',option:'SJ'}).state;
  assert.match(resolveSkillAction(s,0,{kind:'activate',skillId:'G06a'}).error,/本回合已使用/);
});
for(const group of ['G01','G07','G08','G09'])test(group+' cancellation does not spend a use or the active turn slot',()=>{
  const before=fixture(group),uses=active(before).usesLeft;let s=activate(before);
  const r=resolveSkillAction(s,0,{kind:'cancel'});assert.equal(r.error,null);s=r.state;
  assert.equal(activeUsedThisTurn(s,0),false);assert.equal(active(s).usesLeft,uses);assert.equal(skillEligible(s,0,active(s).id).ok,true);
});
test('invalid confirmation is atomic and preserves the prompt / current turn slot',()=>{
  const s=activate(fixture('G09')),r=resolveSkillAction(s,0,{kind:'confirm',cardIds:['foreign','foreign','foreign']});
  assert.ok(r.error);assert.deepEqual(r.state,s);assert.equal(activeUsedThisTurn(s,0),false);
});
test('a stale active confirmation cannot be resolved in a different play turn',()=>{
  const s=activate(fixture('G01'));s.turnSerial++;
  const r=resolveSkillAction(s,0,{kind:'confirm',option:'SJ'});assert.match(r.error,/确认已失效/);assert.deepEqual(r.state,s);
});
test('real play/pass cycle renews the slot, while skill gain/refresh cannot renew it',()=>{
  let s=activate(base()),oldSerial=s.turnSerial;
  assert.equal(activeUsedThisTurn(clone(s),0),true);assert.equal(skillEligible(s,0,'G06a').ok,false);
  s=cycle(s);assert.ok(s.turnSerial>oldSerial);assert.equal(skillEligible(s,0,'G06a').ok,true);
  s=activate(s);s=cycle(s);s=activate(s);assert.equal(active(s).usesLeft,0);
  s=cycle(s);assert.match(skillEligible(s,0,'G06a').reason,/次数用尽/);
});
test('AI repeated skill ticks gain one card only; normal AI turn still proceeds after the skill',()=>{
  let s=base();const n=s.hands[0].length;s=runAISkills(s);s=runAISkills(s);s=runAISkills(s);
  assert.equal(s.hands[0].length,n+1);assert.equal(active(s).usesLeft,2);
  const next=runAITurn(s);assert.equal(next.history.length,1);assert.equal(next.skills.effects.filter(e=>e.kind==='gain').length,1);
});
test('passive bomb discard does not consume the active-turn budget',()=>{
  const s=base('G03'),played=cards('8','8','8','8');
  let next=afterPlaySkills(s,1,analyzeCombo(played,'2'),played).state;
  next=resolveSkillAction(next,0,{kind:'confirm',cardId:next.hands[0][0].id}).state;
  assert.equal(next.turnSerial,s.turnSerial);assert.equal(next.skills.activeUsedTurn[0],null);
});
test('cede starts a new recipient turn; seize passes only once and consumes the departing turn',()=>{
  let s=activate(fixture('G07')),serial=s.turnSerial;s=applySkillAction(s,0,{kind:'confirm',targetSeat:1}).state;
  assert.equal(s.turnSerial,serial+1);assert.equal(s.skills.activeUsedTurn[0],serial);assert.equal(s.currentSeat,1);
  s=activate(fixture('G08'));serial=s.turnSerial;s=applySkillAction(s,0,{kind:'confirm',cardIds:[]}).state;
  assert.equal(s.skills.activeUsedTurn[0],serial);assert.equal(s.turnSerial,serial+1);assert.equal(s.history.length,1);assert.equal(s.history[0].action,'pass');
});
test('new hand resets active use markers and restores original per-hand uses',()=>{
  let s=activate(base());s=startMatch(s);s.skills.chosen=['G06','G01','G02','G03'];s=finishSkillPickAndDeal(s);
  assert.equal(s.turnSerial,1);assert.deepEqual(s.skills.activeUsedTurn,[null,null,null,null]);assert.equal(active(s).usesLeft,3);
});
test('skill UI updates do not extend 30 seconds; a genuinely new serial does',()=>{
  const clock=createTurnClock();let s=base();syncTurnClock(s,clock,1000);const deadline=s.turnDeadline;
  s=activate(s);syncTurnClock(s,clock,2000);assert.equal(s.turnDeadline,deadline);
  beginPlayTurn(s,0);syncTurnClock(s,clock,3000);assert.equal(s.turnDeadline,33000);
});

function withDocument(fn) {
  const previous=globalThis.document,nodes=new Map();
  const make=()=>{
    const n={children:[],dataset:{},style:{setProperty(){}},className:'',textContent:'',attrs:{},appendChild(c){this.children.push(c);},setAttribute(k,v){this.attrs[k]=v;}};
    n.classList={add(c){n.className+=' '+c;},remove(c){n.className=n.className.replace(c,'');},contains(c){return n.className.split(' ').includes(c);}};
    Object.defineProperty(n,'innerHTML',{set(v){n.children=[];n.html=v;},get(){return n.html||'';}});return n;
  };
  for(const id of ['#skill-desc-panel','#skill-desc-title','#skill-desc-body','#skill-desc-meta'])nodes.set(id,make());
  globalThis.document={querySelector:id=>nodes.get(id),createElement:make};
  try{fn(nodes,make);}finally{globalThis.document=previous;}
}
function viewState(){let s=base();s.skills.chosen=['G06','G01','G02','G09'];s=materializeInstances(s);s.skills.instances[1].skills[1].usesLeft=0;return publicState(s,0);}
for(const seat of [1,2,3])test('can inspect complete public group of seat '+seat+' including an exhausted skill',()=>withDocument(nodes=>{
  const s=viewState(),before=clone(s),inst=s.skills.instances[seat];showSkillDesc(s,seat,inst.skills.at(-1).id);
  assert.ok(nodes.get('#skill-desc-title').textContent.includes(inst.groupName));
  const items=nodes.get('#skill-desc-body').children;assert.equal(items.length,inst.skills.length);
  for(let i=0;i<items.length;i++){
    const info=items[i].children[1];
    assert.equal(info.children[0].textContent,inst.skills[i].text);
    assert.match(info.children[1].textContent,/剩余/);
  }
  assert.equal(nodes.get('#skill-desc-meta').textContent,''); // 次数不再挤成一行
  assert.deepEqual(s,before);assert.ok(s.hands[seat].every(c=>c.hidden));
}));
test('overview includes all four names, relations, original texts and remaining uses',()=>withDocument(nodes=>{
  const s=viewState();showAllSkillGroups(s);const sections=nodes.get('#skill-desc-body').children;assert.equal(sections.length,4);
  for(let seat=0;seat<4;seat++) {
    assert.ok(sections[seat].children[0].textContent.includes(s.skills.instances[seat].groupName));
    const items=sections[seat].children.slice(1),skills=s.skills.instances[seat].skills;
    assert.equal(items.length,skills.length);
    for(let i=0;i<skills.length;i++){
      assert.equal(items[i].children[1].children[0].textContent,skills[i].text);
      assert.match(items[i].children[1].children[1].textContent,/剩余/);
    }
  }
  assert.ok(sections[1].children[0].textContent.includes('对手'));assert.ok(sections[2].children[0].textContent.includes('队友'));
}));
test('opponent icons are inspect-only and exhausted buttons remain clickable',()=>withDocument((nodes,make)=>{
  const s=viewState(),host=make();renderSkillIcons(host,s,1,{}, {compact:true});
  assert.equal(host.children.length,2);assert.ok(host.children.every(n=>n.dataset.inspectOnly==='1' && !n.disabled));
  assert.ok(host.children[1].classList.contains('disabled'));assert.ok(host.children[1].attrs['aria-label'].includes('技能组1'));
}));
test('used active icon loses ready highlight but remains inspectable and shows the per-turn limit',()=>withDocument((nodes,make)=>{
  const s=activate(base()),host=make();renderSkillIcons(host,s,0,{}, {compact:false});
  const btn=host.children[0];assert.ok(btn.classList.contains('turn-used'));assert.equal(btn.classList.contains('ready'),false);assert.ok(btn.title.includes('本回合已使用'));
  showSkillDesc(s,0,'G06a');
  const items=nodes.get('#skill-desc-body').children;
  assert.ok(items.some(it=>it.children[1].children[1].textContent.includes('每回合限1次')));
}));
test('small-screen-safe overview button is present and bound independently of skill activation',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8'),main=readFileSync(new URL('../js/main.js',import.meta.url),'utf8');
  assert.ok(html.includes('id="btn-view-skills"'));assert.ok(main.includes("$('#btn-view-skills')?.addEventListener('click', () => showAllSkillGroups(state))"));
  assert.ok(main.includes("if (seat !== state.localSeat || icon.dataset.inspectOnly === '1')"));
});
test('G07 cede-lead is once per hand, and does not recover when a later turn begins',()=>{
  let s=fixture('G07');assert.equal(active(s).usesLeft,1);assert.equal(active(s).maxUses,1);
  s=activate(s);s=applySkillAction(s,0,{kind:'confirm',targetSeat:1}).state;assert.equal(active(s).usesLeft,0);
  beginPlayTurn(s,0);assert.match(resolveSkillAction(s,0,{kind:'activate',skillId:'G07b'}).error,/次数用尽/);
  s=startMatch(s);s.skills.chosen=['G07','G01','G02','G03'];s=finishSkillPickAndDeal(s);assert.equal(active(s).usesLeft,1);
});
test('G07 once-per-hand original description and remaining counter agree',()=>withDocument(nodes=>{
  const s=fixture('G07');showSkillDesc(s,0,'G07b');
  const items=nodes.get('#skill-desc-body').children;
  assert.ok(items.some(it=>it.children[1].children[0].textContent.endsWith('限1次')));
  assert.ok(items.some(it=>it.children[1].children[1].textContent.includes('主动 · 剩余 1/1')));
}));
test('beginPlayTurn clears only the cards of the seat whose turn starts',()=>{
  const s=base();s.played[0]=cards('3');s.played[2]=cards('9');
  beginPlayTurn(s,2);
  assert.equal(s.played[0].length,1);assert.equal(s.played[2].length,0);
});
test('opening play stays visible after a press and clears only when its own turn returns',()=>{
  let s=base(),open=[s.hands[0][0]];
  s=playCards(s,0,open).state;assert.equal(s.played[0].length,1);assert.equal(s.currentSeat,1);
  const press=[s.hands[1].find(c=>c.rank==='6')];
  s=playCards(s,1,press).state;
  assert.equal(s.currentSeat,2);
  assert.deepEqual(s.played[0].map(c=>c.id),open.map(c=>c.id),'pressing must not erase the opening play');
  assert.equal(s.played[1].length,1);
  assert.equal(publicState(s,2).played[0].length,1,'other viewers still see the opening play');
  s=pass(s,2).state;s=pass(s,3).state;
  assert.equal(s.currentSeat,0);
  assert.equal(s.played[0].length,0,'own cards clear when the turn comes back');
  assert.equal(s.played[1].length,1,'the press stays visible for the rest of the round');
  s=pass(s,0).state;
  assert.equal(s.currentSeat,1);assert.equal(s.lastCombo,null);
  assert.equal(s.played[1].length,0,'the leader clears their cards on the free lead');
});
