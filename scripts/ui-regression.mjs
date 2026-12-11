import test from 'node:test';
import assert from 'node:assert/strict';
import {createCard, isWild, RANKS} from '../js/cards.js';
import {analyzeCombo, canBeat, COMBO} from '../js/rules.js';
import {aiChoosePlay} from '../js/ai.js';
import {createInitialState, addAI, playCards, pass, publicState, PHASE, startHand, rankScores, RANK_SCORE, applySkillAction, resumeAfterSkillPrompt, markRematchReady, allRematchReady, rematchSameRoom, finalRanking} from '../js/game.js';
import {materializeInstances, afterPlaySkills, recordCardEffect, resolveSkillAction} from '../js/skills/engine.js';
import {handChanged, handDelta, reconcileHandGroups, syncHandView} from '../js/hand-view.js';
import {findLegalHints, nextLegalHint, createHintCycle} from '../js/hints.js';
import {newCardEffects, incomingEffectIds, createCardEffectsRenderer} from '../js/card-effects.js';
import {findStraightFlushGroups} from '../js/sf-legend.js';
import {renderCard, renderHand, visiblePlayedCards, cardFaceUrl} from '../js/ui.js';
import {autoArrangeKeepingManual, arrangeSelectedCards, restoreSelectedGroups, defaultArrange, isArrangedGroup, smartArrange} from '../js/arrange.js';
import {shouldShowPlayFx, createPlayFx, playFxAsset, PLAY_FX_BY_COMBO} from '../js/play-fx.js';
import {CARD_ANIMATION_MULTIPLIER, CARD_EFFECT_DURATION_MS, CARD_EFFECT_STAGGER_MS} from '../js/card-animation-timing.js';
const card=(rank,suit='S')=>createCard(rank,suit,77);
const cards=(...ranks)=>ranks.map((r,i)=>card(r,['S','C','D','H'][i%4]));
const copy=x=>JSON.parse(JSON.stringify(x));
function base(group='G02') {
  let s=createInitialState({roomId:'ui-test'});
  for(let i=0;i<4;i++)s=addAI(s,i);
  s.phase=PHASE.PLAY;s.localSeat=0;s.skills.pickDeadline=12345;
  s.skills.chosen=[group,null,null,null];s=materializeInstances(s);
  s.hands=Array.from({length:4},()=>cards('3','6','9','J','A'));
  return s;
}
function thirdLayer() {
  const before=base();before.skills.points[0]=2;before.skills.seenTypes=[COMBO.SINGLE,COMBO.TRIPLE];
  before.hands[0]=cards('3','3','9','9','K');
  const played=before.hands[0].slice(0,2);
  const result=playCards(before,0,played);assert.equal(result.error,null);
  return {before,after:result.state,played};
}
const flat=groups=>groups.flatMap(g=>g.cards);

test('G02 third point: played pair of 3 removed immediately; pair of A gained despite unchanged length',()=>{
  const {before,after,played}=thirdLayer();
  assert.equal(after.skills.points[0],3);assert.equal(after.hands[0].length,before.hands[0].length);
  assert.ok(played.every(c=>!after.hands[0].some(h=>h.id===c.id)));
  assert.equal(after.hands[0].filter(c=>c.rank==='A').length,2);
  assert.ok(handChanged(before.hands[0],after.hands[0]));
  assert.deepEqual(handDelta(before.hands[0],after.hands[0]).removed,played);
  const gains=after.skills.effects.filter(e=>e.kind==='gain');assert.equal(gains.length,1);assert.equal(gains[0].label,'获得对【A】');
  assert.equal(gains[0].cards.length,2);
});
for(const mode of ['none','auto','manual'])for(const online of [false,true])test('same-length hand replacement syncs '+mode+' '+(online?'online':'local'),()=>{
  let {before,after,played}=thirdLayer();if(online){before=publicState(before,0);after=publicState(after,0);}
  const stable=before.hands[0].filter(c=>c.rank==='9');
  const ui={arrangeMode:mode,groups:mode==='manual'?[{label:'对9',kind:'pair',cards:stable},{label:'对3',kind:'pair',cards:played},{label:'',kind:'singles',cards:before.hands[0].filter(c=>c.rank==='K')}]:reconcileHandGroups(before.hands[0],before.bankLevel,mode),selected:new Set(played.map(c=>c.id))};
  assert.equal(syncHandView(before,after,ui),true);
  assert.deepEqual(flat(ui.groups).map(c=>c.id).sort(),after.hands[0].map(c=>c.id).sort());
  assert.equal(ui.selected.size,0);assert.equal(ui.arrangeMode,mode);
  if(mode==='manual')assert.ok(ui.groups.some(g=>g.cards.length===2 && g.cards.every(c=>c.rank==='9')));
  assert.equal(syncHandView(after,copy(after),ui),false);
});
test('G02 fifth point gains only one wild; third-point event and pair do not repeat',()=>{
  let {after:s}=thirdLayer();const pairIds=s.hands[0].filter(c=>c.rank==='A').map(c=>c.id);
  for(const played of [cards('4','5','6','7','8'),cards('Q','Q','Q','Q'),cards('J','J','J','7','7')]) {
    const combo=analyzeCombo(played,s.bankLevel);s=afterPlaySkills(s,1,combo,played).state;
  }
  assert.equal(s.skills.points[0],5);assert.equal(s.skills.effects.filter(e=>e.kind==='gain').length,2);
  assert.ok(s.skills.effects.filter(e=>e.kind==='gain')[1].cards.every(c=>isWild(c,s.bankLevel)));
  assert.deepEqual(s.hands[0].filter(c=>c.rank==='A').map(c=>c.id),pairIds);
});
test('hand sync preserves valid selection and resets manual layout on a new deal',()=>{
  const {before,after}=thirdLayer(),keep=before.hands[0].find(c=>c.rank==='K');
  const ui={arrangeMode:'manual',groups:reconcileHandGroups(before.hands[0],before.bankLevel),selected:new Set([keep.id])};
  syncHandView(before,after,ui);assert.deepEqual([...ui.selected],[keep.id]);
  const next=copy(after);next.skills.pickDeadline++;
  // 新一局回到「默认叠放」状态，不自动一键理。
  syncHandView(after,next,ui);assert.equal(ui.arrangeMode,'none');
  assert.ok(ui.groups.every(g=>g.kind==='rank' && !g.label),'默认按点数叠放且无牌型标识');
});

test('player hint returns bombs even when AI deliberately preserves them',()=>{
  const hand=[...cards('9','9','9','9'),...['3','4','5','6','7','8','10','J'].map(r=>card(r))];
  const prev=analyzeCombo([card('A','H')],'2');
  assert.equal(aiChoosePlay(hand,prev,'2',{seat:0,lastComboSeat:1}).action,'pass');
  const hint=nextLegalHint(hand,prev,'2',{seat:0,lastComboSeat:1});
  assert.equal(hint.action,'play');assert.equal(hint.onlyBombs,true);assert.ok(canBeat(prev,hint.combo,'2'));
});
for(const [name,hand,prev] of [
  ['natural bomb',cards('9','9','9','9'),cards('A')],
  ['wild-assisted bomb',[...cards('9','9','9'),card('2','H')],cards('A')],
  ['all-wild bomb',Array.from({length:4},()=>card('2','H')),cards('A')],
  ['straight flush',['4','5','6','7','8'].map(r=>card(r)),cards('A')],
  ['wild-assisted straight flush',[...['4','5','6','7'].map(r=>card(r)),card('2','H')],cards('A')],
  ['four-joker bomb',[card('SJ','SJ'),card('SJ','SJ'),card('BJ','BJ'),card('BJ','BJ')],cards('A','A','A','A','A','A','A','A')],
  ['larger bomb',cards('8','8','8','8','8','8'),cards('A','A','A','A','A')],
])test('hint finds '+name,()=>{
  const previous=analyzeCombo(prev,'2'),hint=nextLegalHint(hand,previous,'2');
  assert.equal(hint.action,'play');assert.ok(hint.combo.power>0);assert.ok(canBeat(previous,hint.combo,'2'));
});
for(const [name,hand,previous,type] of [
  ['pair',cards('5','5','8'),cards('4','4'),COMBO.PAIR],
  ['triple',cards('5','5','5','8'),cards('4','4','4'),COMBO.TRIPLE],
  ['fullhouse',cards('5','5','5','8','8'),cards('4','4','4','9','9'),COMBO.FULLHOUSE],
  ['plain straight',cards('4','5','6','7','8'),cards('3','4','5','6','7'),COMBO.STRAIGHT],
  ['consecutive pairs',cards('4','4','5','5','6','6'),cards('3','3','4','4','5','5'),COMBO.CONSEC_PAIRS],
  ['plate',cards('5','5','5','6','6','6'),cards('4','4','4','5','5','5'),COMBO.PLATE],
])test('hint still finds ordinary '+name,()=>{
  const results=findLegalHints(hand,analyzeCombo(previous,'2'),'2');assert.ok(results.some(c=>c.type===type));
});
test('teammate winning is a warning, not a false no-play; cycles candidates and resets on hand change',()=>{
  const hand=cards('5','5','9','9','9'),prev=analyzeCombo(cards('4','4'),'2'),cycle=createHintCycle();
  assert.equal(aiChoosePlay(hand,prev,'2',{seat:0,lastComboSeat:2}).action,'pass');
  const a=nextLegalHint(hand,prev,'2',{seat:0,lastComboSeat:2},cycle),b=nextLegalHint(hand,prev,'2',{seat:0,lastComboSeat:2},cycle);
  assert.equal(a.action,'play');assert.equal(a.teammateWinning,true);assert.equal(a.index,1);assert.equal(b.index,2);
  const changed=nextLegalHint([...hand,card('K')],prev,'2',{},cycle);assert.equal(changed.index,1);
});
test('no legal reply is reported only for a genuinely unbeatable table combo',()=>{
  const prev=analyzeCombo([card('BJ','BJ')],'2');assert.equal(nextLegalHint(cards('3','4','5'),prev,'2').action,'pass');
});
test('hint existence matches exhaustive legal subset oracle on 180 deterministic small hands',()=>{
  let seed=519;const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const prevs=[cards('A'),cards('5','5'),cards('5','5','5'),cards('3','4','5','6','7'),cards('4','4','4','4'),cards('4','4','4','9','9'),cards('3','3','4','4','5','5'),cards('3','3','3','4','4','4')].map(h=>analyzeCombo(h,'2'));
  for(let sample=0;sample<180;sample++) {
    const hand=Array.from({length:8},()=>rng()<0.2?card('2','H'):card(RANKS[Math.floor(rng()*RANKS.length)],['S','C','D'][Math.floor(rng()*3)]));
    const prev=prevs[sample%prevs.length];let exists=false;
    for(let mask=1;mask<(1<<hand.length);mask++) {
      if(canBeat(prev,analyzeCombo(hand.filter((_,i)=>mask&(1<<i)),'2'),'2')){exists=true;break;}
    }
    const found=findLegalHints(hand,prev,'2');assert.equal(found.length>0,exists,'oracle sample '+sample);
    for(const c of found){assert.ok(canBeat(prev,analyzeCombo(c.cards,'2'),'2'));assert.equal(new Set(c.cards.map(x=>x.id)).size,c.cards.length);}
  }
});

test('effect history deduplicates broadcasts, does not replay on reconnect/new deal, includes opening gift',()=>{
  const before=base(),next=copy(before);recordCardEffect(next,{kind:'gain',seat:0,cards:cards('A','A'),label:'获得对【A】'});
  const seen=new Set();assert.equal(newCardEffects(before,next,seen).length,1);assert.equal(newCardEffects(next,copy(next),seen).length,0);
  assert.equal(newCardEffects(next,copy(next),new Set()).length,0);
  const other=copy(next);other.skills.pickDeadline++;assert.equal(newCardEffects(next,other,seen).length,0);
  const pick=copy(before);pick.phase='skill_pick';assert.equal(newCardEffects(pick,next,new Set()).length,1);
  const lobby=createInitialState();assert.equal(newCardEffects(lobby,next,new Set()).length,0);
});
test('every card shown on the felt keeps its face for all seats; hands stay private',()=>{
  const s=base();recordCardEffect(s,{kind:'gain',seat:0,cards:cards('A','A'),label:'获得对【A】'});
  recordCardEffect(s,{kind:'transfer',seat:0,targetSeat:1,cards:cards('K'),label:'交出1张手牌'});
  recordCardEffect(s,{kind:'discard',seat:0,cards:cards('Q'),label:'弃置1张手牌'});
  for(const viewer of [0,1,2,3]) {
    const effects=publicState(s,viewer).skills.effects;
    assert.deepEqual(effects[0].cards.map(c=>c.rank),['A','A']);
    assert.ok(effects.every(e=>e.cards.every(c=>c.id && !c.hidden)));
    assert.ok(publicState(s,viewer).hands.every((h,i)=>i===viewer || h.every(c=>c.hidden)));
  }
  assert.equal(incomingEffectIds(publicState(s,2).skills.effects[1],2).length,0);
});
test('random / pair-refill reward banners stay generic while the demo card is public',()=>{
  let s=base('G06');const sk=s.skills.instances[0].skills[0];s=resolveSkillAction(s,0,{kind:'activate',skillId:sk.id}).state;
  assert.equal(s.skills.banners.at(-1).text.includes('随机获得1张J/Q/K手牌'),true);
  assert.equal(publicState(s,1).skills.effects.at(-1).cards.length,1);
  assert.ok(publicState(s,1).skills.effects.at(-1).cards[0].id);
  s=base('G05');s.hands[0]=cards('A','A','6');const played=cards('7','7','7');s=afterPlaySkills(s,1,analyzeCombo(played,'2'),played).state;
  assert.ok(s.skills.banners.at(-1).text.endsWith('获得1张牌（对子补充至三张）'));
});

// Lightweight DOM and controllable Web Animations implementation: no browser-only dependencies.
function fakeDocument({autoFinish=true,fail=false}={}) {
  const animations=[];
  function node() {
    const n={children:[],style:{},dataset:{},textContent:'',parent:null,className:'',attrs:{},
      appendChild(c){this.children.push(c);c.parent=this;return c;},
      remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);},
      setAttribute(k,v){this.attrs[k]=v;},getBoundingClientRect(){return {left:100,top:100,width:800,height:550};},
      querySelectorAll(){return [];},querySelector(){return null;}};
    n.classList={add(...cs){n.className=[...new Set([...n.className.split(' ').filter(Boolean),...cs])].join(' ');},remove(...cs){n.className=n.className.split(' ').filter(c=>!cs.includes(c)).join(' ');},contains(c){return n.className.split(' ').includes(c);},toggle(c,on){if(on)this.add(c);else this.remove(c);}};
    Object.defineProperty(n,'innerHTML',{set(v){this._html=v;this.children=[];},get(){return this._html||'';}});
    n.animate=(frames,options)=>{
      if(fail)throw new Error('visual API unavailable');
      let resolve,reject;const finished=new Promise((a,b)=>{resolve=a;reject=b;});
      const animation={frames,options,finished,finish:resolve,cancel(){reject(new Error('cancelled'));}};
      animations.push(animation);if(autoFinish)resolve();return animation;
    };
    return n;
  }
  const felt=node(),hand=node();
  return {animations,body:node(),createElement:node,querySelector:s=>s==='#felt'?felt:s==='#hand-groups'?hand:null,querySelectorAll:()=>[]};
}
async function withDoc(options,fn) {const old=globalThis.document;const doc=fakeDocument(options);globalThis.document=doc;try{return await fn(doc);}finally{globalThis.document=old;}}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const descendants=n=>[n,...n.children.flatMap(descendants)];
test('actual hand DOM: old pair disappears, pending pair appears only after demonstration, then highlights',()=>withDoc({},async doc=>{
  const {before,after,played}=thirdLayer(),ui={arrangeMode:'none',selected:new Set()},container=doc.createElement('div');
  syncHandView(before,after,ui);const pair=after.skills.effects.find(e=>e.kind==='gain').cards;
  ui.pendingGainIds=new Set(pair.map(c=>c.id));renderHand(container,after,ui);
  let displayed=descendants(container).filter(n=>n.dataset.id).map(n=>n.dataset.id);
  assert.ok(played.every(c=>!displayed.includes(c.id)));assert.ok(pair.every(c=>!displayed.includes(c.id)));
  ui.selected.add(pair[0].id);renderHand(container,after,ui);assert.ok(descendants(container).some(n=>n.dataset.id===pair[0].id));
  ui.pendingGainIds.clear();ui.recentGainIds=new Map(pair.map(c=>[c.id,Date.now()+1400]));renderHand(container,after,ui);
  assert.ok(pair.every(c=>descendants(container).some(n=>n.dataset.id===c.id && n.classList.contains('just-gained'))));
}));
test('reward demo shows pair A together then releases pending cards; repeated broadcasts do not enqueue it twice',()=>withDoc({autoFinish:false},async doc=>{
  const {before,after}=thirdLayer(),ui={},renderer=createCardEffectsRenderer({doc,renderCard,reducedMotion:false});
  assert.equal(renderer.ingest(before,after,ui).filter(e=>e.kind==='play').length,1);
  const playing=renderer.play(ui);
  assert.equal(doc.animations.length,2);assert.equal(ui.pendingGainIds.size,2);
  assert.ok(descendants(doc.body).some(n=>n.textContent.includes('获得对【A】')));
  assert.equal(visiblePlayedCards(after,0).length,2); // the play is on the felt right away
  renderer.ingest(after,copy(after),ui);assert.equal(renderer.getPending(),1);
  doc.animations.forEach(a=>a.finish());await playing;await tick();
  assert.equal(doc.animations.length,2);
  assert.equal(ui.pendingGainIds.size,0);assert.equal(renderer.getPending(),0);assert.equal(ui.recentGainIds.size,2);assert.equal(doc.body.children.length,0);
}));
test('multiple reward animations play serially; reduced motion uses short fade',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),after=copy(before);recordCardEffect(after,{kind:'gain',seat:0,cards:cards('A','A'),label:'获得对【A】'});
  recordCardEffect(after,{kind:'gain',seat:0,cards:[card('2','H')],label:'获得【逢人配】'});
  after.hands[0].push(...after.skills.effects.flatMap(e=>e.cards));
  const ui={},renderer=createCardEffectsRenderer({doc,renderCard,reducedMotion:true});renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  assert.equal(doc.animations.length,2);assert.equal(ui.pendingGainIds.size,3);assert.equal(doc.animations[0].options.duration,900);
  doc.animations.slice().forEach(a=>a.finish());await playing;await tick();
  assert.equal(doc.animations.length,3);assert.equal(ui.pendingGainIds.size,1);
  doc.animations[2].finish();await tick();assert.equal(renderer.getPending(),0);assert.equal(ui.pendingGainIds.size,0);
}));
test('new-deal reset cancels animation without keeping new cards hidden',()=>withDoc({autoFinish:false},async doc=>{
  const {before,after}=thirdLayer(),ui={},renderer=createCardEffectsRenderer({doc,renderCard});renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  const next=copy(after);next.skills.pickDeadline++;next.skills.effects=[];renderer.ingest(after,next,ui);await playing;
  assert.equal(renderer.getPending(),0);assert.equal(ui.pendingGainIds.size,0);assert.equal(doc.body.children.length,0);assert.equal(ui.recentGainIds.size,0);
}));
test('animation failure degrades safely to immediate visible hand',()=>withDoc({fail:true},async doc=>{
  const {before,after}=thirdLayer(),ui={},renderer=createCardEffectsRenderer({doc,renderCard});renderer.ingest(before,after,ui);await renderer.play(ui);
  assert.equal(renderer.getPending(),0);assert.equal(ui.pendingGainIds.size,0);assert.equal(doc.body.children.length,0);
}));
test('hint finishes with a four-joker bomb rather than splitting it into pairs',()=>{
  const hand=[card('SJ','SJ'),card('SJ','SJ'),card('BJ','BJ'),card('BJ','BJ')];
  assert.equal(nextLegalHint(hand,null,'2').combo.type,COMBO.JOKER_BOMB);
});
test('ordinary hint compares level cards by game strength, not printed rank',()=>{
  const hand=cards('2','5','K'),prev=analyzeCombo(cards('4'),'2');
  assert.equal(nextLegalHint(hand,prev,'2').combo.rank,'5');
});
test('card motion is exactly five times the previous duration and stagger',()=>{
  assert.equal(CARD_ANIMATION_MULTIPLIER,5);assert.equal(CARD_EFFECT_DURATION_MS,6750);assert.equal(CARD_EFFECT_STAGGER_MS,350);
});
for(const kind of ['gain','transfer','discard'])test(kind+' keeps the 5x skill demo motion',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),after=copy(before),effectCards=cards('9','9');
  if(kind==='gain')after.hands[0].push(...effectCards);
  if(kind==='transfer')after.hands[1].push(...effectCards);
  recordCardEffect(after,{kind,seat:0,targetSeat:1,cards:effectCards,label:'慢动画'});
  const ui={},renderer=createCardEffectsRenderer({doc,renderCard,reducedMotion:false});renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  assert.equal(doc.animations.length,2);
  assert.equal(doc.animations[0].options.duration,CARD_EFFECT_DURATION_MS);
  assert.equal(doc.animations[1].options.delay,CARD_EFFECT_STAGGER_MS);
  doc.animations.forEach(a=>a.finish());await playing;assert.equal(renderer.getPending(),0);
}));
test('ordinary play has no drop/fly animation in normal or reduced motion',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),result=playCards(before,0,[before.hands[0][0]]);assert.equal(result.error,null);const after=result.state;
  for(const reduced of [false,true]) {
    const ui={},renderer=createCardEffectsRenderer({doc,renderCard,reducedMotion:reduced});
    assert.equal(renderer.ingest(before,after,ui).filter(e=>e.kind==='play').length,1);
    await renderer.play(ui);
    assert.equal(doc.animations.length,0);assert.equal(renderer.getPending(),0);
    assert.equal(doc.body.children.length,0);
  }
}));
test('ordinary play lands on the felt immediately for everyone, without changing authoritative cards',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),result=playCards(before,0,[before.hands[0][0]]);assert.equal(result.error,null);const after=result.state,original=copy(after);
  const ui={},renderer=createCardEffectsRenderer({doc,renderCard});renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  assert.equal(visiblePlayedCards(after,0).length,1);assert.equal(after.played[0].length,1);assert.deepEqual(after,original);
  assert.equal(ui.pendingPlayIds,undefined);assert.equal(doc.animations.length,0);
  await playing;assert.equal(visiblePlayedCards(after,0).length,1);assert.deepEqual(after,original);
}));
test('different seats use independent motion lanes, avoiding a global slow-animation backlog',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),after=copy(before),gain=cards('A','A'),gift=cards('8');after.hands[0].push(...gain);after.hands[1].push(...gift);
  recordCardEffect(after,{kind:'gain',seat:0,cards:gain,label:'获得对A'});recordCardEffect(after,{kind:'gain',seat:1,cards:gift,label:'获得1张牌'});
  const ui={},renderer=createCardEffectsRenderer({doc,renderCard});renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  assert.equal(doc.animations.length,3);assert.equal(renderer.getPending(),2);doc.animations.forEach(a=>a.finish());await playing;assert.equal(renderer.getPending(),0);
}));
test('playing a pending incoming card cancels its stale gain flight instead of resurrecting it',()=>withDoc({autoFinish:false},async doc=>{
  const before=base(),after=copy(before),gain=cards('A','A');after.hands[0].push(...gain);recordCardEffect(after,{kind:'gain',seat:0,cards:gain,label:'获得对A'});
  const ui={},renderer=createCardEffectsRenderer({doc,renderCard});renderer.ingest(before,after,ui);const first=renderer.play(ui);assert.equal(ui.pendingGainIds.size,2);
  const next=copy(after);next.hands[0]=next.hands[0].filter(c=>!gain.some(g=>g.id===c.id));next.played[0]=gain;
  recordCardEffect(next,{kind:'play',seat:0,cards:gain,label:'出对A'});renderer.ingest(after,next,ui);const second=renderer.play(ui);
  assert.equal(ui.pendingGainIds.size,0);doc.animations.slice(2).forEach(a=>a.finish());await Promise.all([first,second]);assert.equal(renderer.getPending(),0);assert.equal(ui.recentGainIds?.size || 0,0);
}));
test('consecutive ordinary plays never accumulate flights or hide table cards',()=>withDoc({autoFinish:false},async doc=>{
  let before=base();const ui={},renderer=createCardEffectsRenderer({doc,renderCard}),runs=[];
  for(let i=0;i<5;i++) {
    const after=copy(before),played=cards('9');after.played[1]=played;recordCardEffect(after,{kind:'play',seat:1,cards:played,label:'出牌'});
    renderer.ingest(before,after,ui);runs.push(renderer.play(ui));
    assert.equal(renderer.getPending(),0);assert.equal(visiblePlayedCards(after,1).length,1);before=after;
  }
  await Promise.all(runs);assert.equal(doc.animations.length,0);assert.equal(ui.pendingPlayIds,undefined);
}));
test('real card art maps every rank/suit and both jokers to an asset',()=>{
  for(const suit of ['S','H','C','D'])for(const rank of RANKS)
    assert.equal(cardFaceUrl(card(rank,suit)),`assets/cards/${rank}-${suit}.png`);
  assert.equal(cardFaceUrl(createCard('BJ','BJ',0)),'assets/cards/BJ.png');
  assert.equal(cardFaceUrl(createCard('SJ','SJ',0)),'assets/cards/SJ.png');
});
test('renderCard keeps the CSS face as fallback when the art fails to load',()=>withDoc({},()=>{
  const el=renderCard(card('A','H'),{selectable:true});
  assert.ok(el.classList.contains('photo'));
  const img=el.children.find(c=>c.className==='card-face');
  assert.equal(img.src,'assets/cards/A-H.png');
  assert.match(el.innerHTML,/>A<\/div>/);
  img.onerror();
  assert.ok(!el.classList.contains('photo'));
  assert.ok(!renderCard({id:'hidden',hidden:true}).classList.contains('photo'));
}));
test('ordinary play and skill-gained cards both keep public faces for every viewer',()=>{
  const before=base(),after=playCards(before,0,[before.hands[0][0]]).state;
  recordCardEffect(after,{kind:'gain',seat:0,cards:cards('A','A'),label:'获得对【A】'});
  for(const viewer of [0,1,2,3]) {
    const effects=publicState(after,viewer).skills.effects;
    assert.ok(effects.find(e=>e.kind==='play').cards[0].id);
    assert.deepEqual(effects.find(e=>e.kind==='gain').cards.map(c=>c.rank),['A','A']);
  }
});

// ===== 恢复 / 一键理 / 自主理 (reference-game interaction spec) =====
const arrangedHand=()=>[...cards('3','4','5','6','7'),...cards('9','9','K','A')];
test('自主理 only accepts a valid combo >= 2 cards and marks the group manual',()=>{
  const hand=arrangedHand(),straight=hand.slice(0,5);
  assert.ok(arrangeSelectedCards(defaultArrange(hand,'2'),cards('3','5','9'),'2').error);
  const r=arrangeSelectedCards(defaultArrange(hand,'2'),straight,'2');
  assert.ok(!r.error);assert.equal(r.combo.type,COMBO.STRAIGHT);
  const g=r.groups.find(x=>x.source==='manual');
  assert.ok(g);assert.deepEqual(g.cards.map(c=>c.id),straight.map(c=>c.id));
  assert.equal(flat(r.groups).length,hand.length);
});
test('一键理 keeps 自主理 groups and only auto-arranges the remaining cards',()=>{
  const hand=arrangedHand(),straight=hand.slice(0,5);
  const manual=arrangeSelectedCards(defaultArrange(hand,'2'),straight,'2').groups;
  const out=autoArrangeKeepingManual(manual,hand,'2');
  assert.deepEqual(flat(out).map(c=>c.id).sort(),hand.map(c=>c.id).sort());
  const kept=out.find(g=>g.source==='manual');
  assert.deepEqual(kept.cards.map(c=>c.id),straight.map(c=>c.id));
  assert.ok(out.some(g=>g.source==='auto' && g.kind==='pair' && g.cards.length===2));
  // A hand change while auto mode is active still preserves the 自主理 group.
  const synced=reconcileHandGroups(hand,'2','auto',out);
  assert.ok(synced.some(g=>g.source==='manual' && g.cards.length===5));
  assert.deepEqual(flat(synced).map(c=>c.id).sort(),hand.map(c=>c.id).sort());
});
test('默认手牌按同点数叠放、无牌型标识，且不自动一键理',()=>{
  const hand=cards('3','3','3','4','4','A','K','Q');
  const g=defaultArrange(hand,'2');
  assert.ok(g.length>1,'同点数牌应叠成多列');
  assert.ok(g.every(x=>x.kind==='rank' && !x.label),'默认叠放不带任何标识');
  assert.ok(g.every(x=>new Set(x.cards.map(c=>c.rank)).size===1),'每列只有一种点数');
  assert.ok(g.every(x=>!isArrangedGroup(x)),'默认叠放不算理好的牌组');
  assert.deepEqual(flat(g).map(c=>c.id).sort(),hand.map(c=>c.id).sort());
  assert.equal(reconcileHandGroups(hand,'2','none',[]).every(x=>x.kind==='rank'),true);
});
test('一键理不会理出四连对/多连对，只出三连对 6 张',()=>{
  const hand=cards('3','3','4','4','5','5','6','6');
  const out=autoArrangeKeepingManual(defaultArrange(hand,'2'),hand,'2');
  const consec=out.filter(g=>g.kind==='consec');
  assert.ok(consec.length>0,'连续对子应能被理成连对');
  assert.ok(consec.every(g=>g.cards.length===6),'连对组只能是三连对 6 张');
  assert.ok(consec.every(g=>analyzeCombo(g.cards,'2')?.type===COMBO.CONSEC_PAIRS),'理出的连对必须是合法牌型');
  assert.deepEqual(flat(out).map(c=>c.id).sort(),hand.map(c=>c.id).sort());
});
test('恢复 ungroups just the selected arranged group, other groups stay put',()=>{
  const hand=arrangedHand(),straight=hand.slice(0,5);
  const groups=autoArrangeKeepingManual(
    arrangeSelectedCards(defaultArrange(hand,'2'),straight,'2').groups,hand,'2');
  const arrangedBefore=groups.filter(isArrangedGroup);
  const r=restoreSelectedGroups(groups,new Set([straight[0].id]),'2');
  assert.ok(!r.error);
  assert.deepEqual(flat(r.groups).map(c=>c.id).sort(),hand.map(c=>c.id).sort());
  assert.ok(!r.groups.some(g=>g.source==='manual'));
  // Only the 自主理 straight is released; the 一键理 pair is untouched.
  assert.equal(r.groups.filter(isArrangedGroup).length,arrangedBefore.length-1);
  assert.ok(r.groups.some(g=>g.source==='auto' && g.kind==='pair'));
  assert.ok(r.groups.some(g=>g.kind==='singles' && g.cards.length>=5));
});
test('出牌后的牌型效果只由真实出牌事件触发，且不改动任何牌',()=>{
  assert.equal(shouldShowPlayFx([{kind:'gain'},{kind:'play'}]),true);
  assert.equal(shouldShowPlayFx([{kind:'gain'}]),false);
  assert.equal(shouldShowPlayFx(null),false);
  const classes=new Set(),node={style:{},classList:{add:c=>c==='show'&&classes.add(c),remove:c=>classes.delete(c)},offsetWidth:1};
  const fx=createPlayFx({doc:{querySelector:()=>node},duration:5});
  const straight=[{kind:'play',cards:cards('3','4','5','6','7')}];
  assert.equal(fx.ingest(straight,'2'),true);assert.ok(classes.has('show'));
  assert.match(node.style.backgroundImage,/fx-straight-default\.png/);
  fx.reset();assert.ok(!classes.has('show'));
});
test('七种大牌型各用一套独立的牌型动画，小牌型不展示',()=>{
  const cases=[
    [cards('3','4','5','6','7'),'fx-straight-default.png'],
    [['3','4','5','6','7'].map(r=>card(r,'S')),'fx-sf-default.png'],
    [cards('9','9','9','9'),'fx-bomb-default.png'],
    [Array.from({length:4},()=>createCard('BJ','BJ',0)),'fx-superbomb-default.png'],
    [cards('5','5','5','8','8'),'fx-fullhouse-default.png'],
    [cards('5','5','5','6','6','6'),'fx-plate-default.png'],
    [cards('4','4','5','5','6','6'),'fx-consec-default.png'],
  ];
  for(const [cs,name] of cases)
    assert.equal(playFxAsset([{kind:'play',cards:cs}],'2'),'assets/components/fx/'+name);
  assert.equal(playFxAsset([{kind:'play',cards:cards('9')}],'2'),null);
  assert.equal(playFxAsset([{kind:'play',cards:cards('9','9')}],'2'),null);
  assert.equal(playFxAsset([{kind:'gain',cards:cards('3','4','5','6','7')}],'2'),null);
  assert.equal(Object.keys(PLAY_FX_BY_COMBO).length,7);
  assert.equal(new Set(Object.values(PLAY_FX_BY_COMBO)).size,7);
});

test('掼蛋队伍计分：双上3/头三2/头末1，队友同分、输方0，下一把发牌前累加',()=>{
  const fresh=createInitialState({roomId:'score-test'});
  assert.deepEqual(fresh.scoresBySeat,[0,0,0,0]);
  assert.equal(fresh.pendingScores,null);
  assert.equal(fresh.firstLead,0);
  assert.deepEqual(RANK_SCORE,[3,2,1]);
  assert.deepEqual(rankScores([0,2,1,3]),[3,0,3,0]); // 双上：头游0与队友2同队(二游)，各得3
  assert.deepEqual(rankScores([0,3,2,1]),[2,0,2,0]); // 头游+三游=2，同队两人各2
  assert.deepEqual(rankScores([0,1,3,2]),[1,0,1,0]); // 头游+末游=1，同队两人各1；输方两人都是0
  assert.deepEqual(rankScores([]),[0,0,0,0]);
  let s=base();
  s.scoresBySeat=[4,0,0,0];
  s.pendingScores=[1,2,0,3];
  s.tributeState={firstLead:2,pending:[],steps:[]};
  const next=startHand(s);
  assert.deepEqual(next.scoresBySeat,[5,2,0,3]);
  assert.equal(next.pendingScores,null);
  assert.equal(next.firstLead,2);
  assert.equal(next.phase,PHASE.PLAY);
  const again=startHand({...next,tributeState:null});
  assert.deepEqual(again.scoresBySeat,[5,2,0,3]);
  assert.equal(again.firstLead,0);
});

test('连对只允许三连对、级牌三带二能压K三带二、接风、技能弃牌算名次、他人倒计时不泄漏', () => {
  // 1. 四连对 / 多连对不是合法牌型，三连对与钢板仍合法
  const pairs = (...rs) => rs.flatMap(r => [card(r, 'S'), card(r, 'H')]);
  assert.equal(analyzeCombo(pairs('3', '4', '5'), '2')?.type, COMBO.CONSEC_PAIRS);
  assert.equal(analyzeCombo(pairs('3', '4', '5', '6'), '2'), null);
  assert.equal(analyzeCombo(pairs('3', '4', '5', '6', '7'), '2'), null);
  assert.equal(analyzeCombo(['7', '7', '7', '8', '8', '8'].map(r => card(r)), '2')?.type, COMBO.PLATE);
  // 6. 三张级牌带对子必须压得住三张K带对子
  const fh = (tr, pair) => analyzeCombo([card(tr, 'S'), card(tr, 'H'), card(tr, 'C'), card(pair, 'S'), card(pair, 'H')], '2');
  assert.equal(canBeat(fh('K', '9'), fh('2', '9'), '2'), true);
  assert.equal(canBeat(fh('2', '9'), fh('K', '9'), '2'), false);
  // 4. 接风：一家出完、其余都要不起时牌权给对家
  let s = createInitialState({roomId: 'ui-test'});
  for (let i = 0; i < 4; i++) s = addAI(s, i);
  s.phase = PHASE.PLAY;
  s.hands = [[card('A')], [card('3')], [card('4')], [card('5')]];
  s.currentSeat = 0;
  s = playCards(s, 0, s.hands[0]).state;
  assert.equal(s.finished[0], true);
  for (const seat of [1, 2, 3]) s = pass(s, seat).state;
  assert.equal(s.currentSeat, 2);
  assert.match(s.message, /接风/);
  // 3. turnDeadline 广播给所有客户端，供当前回合玩家的 HUD 倒计时实时显示
  s.turnDeadline = Date.now() + 30000;
  assert.ok(publicState(s, 0).turnDeadline);
  assert.ok(publicState(s, 2).turnDeadline);
  // 7. 技能弃牌弃光手牌同样算名次（可继续到结算）
  let d = base('G09');
  d.currentSeat = 0;
  d.hands[0] = cards('Q', 'K', 'A');
  const played = cards('9', '9');
  const combo = analyzeCombo(played, d.bankLevel);
  d.lastCombo = combo; d.lastComboSeat = 1; d.leadSeat = 1;
  d.played = [[], [], [], []]; d.played[1] = played;
  d = afterPlaySkills(d, 1, combo, played).state;
  const skId = d.skills.instances[0].skills.find(x => x.key === 'force_a2345').id;
  d = applySkillAction(d, 0, {kind: 'activate', skillId: skId}).state;
  d = applySkillAction(d, 0, {kind: 'confirm', cardIds: d.hands[0].map(c => c.id)}).state;
  assert.equal(d.finished[0], true);
  assert.deepEqual(d.finishOrder, [0]);
  assert.match(d.message, /头游/);
  assert.equal(d.finished[d.currentSeat], false);
  const settled = resumeAfterSkillPrompt({...d, finished: [true, true, true, false],
    hands: [[], [], [], cards('3')], finishOrder: [0, 1, 2],
    skills: {...d.skills, prompt: null, pendingTurn: null}});
  assert.equal(settled.phase, PHASE.SETTLE);
  assert.equal(new Set(settled.finishOrder).size, 4);
});

test('同花顺花色标记：按花色枚举所有五张连续组合，拆掉关键牌后置灰', () => {
  const hand = ['A','2','3','4','5','6','7'].map(r => card(r,'S'))
    .concat(['10','J','Q'].map(r => card(r,'H')));
  const g = findStraightFlushGroups(hand,'2');
  assert.equal(g.S.length,3,'A2345 / 23456 / 34567 三组');
  assert.ok(g.S.every(c => c.length===5 && c.every(x=>x.suit==='S')));
  assert.deepEqual([g.H.length,g.C.length,g.D.length],[0,0,0]);
  // 打出/弃掉关键的一张后，该花色不再能检测出同花顺
  const after = findStraightFlushGroups(hand.filter(c=>c.rank!=='3'),'2');
  assert.ok(Object.values(after).every(v=>v.length===0));
});

test('一键理/自主理把同花顺和炸弹一起排在最左侧', () => {
  const hand = ['9','9','9','9'].map((r,i) => card(r, ['S','H','C','D'][i]))
    .concat(['10','J','Q','K','A'].map(r => card(r,'S')))
    .concat(['3','4','5'].map(r => card(r,'H')));
  for (const [name, groups] of [
    ['一键理', autoArrangeKeepingManual(defaultArrange(hand,'2'),hand,'2')],
    ['自主理', smartArrange(hand,'2')],
  ]) {
    const sf = groups.findIndex(g => g.kind==='sf');
    assert.ok(sf >= 0, `${name} 应识别出同花顺组`);
    assert.ok(sf <= 2, `${name} 同花顺必须紧跟炸弹在最左侧，实际 index=${sf}`);
    assert.ok(groups.slice(0, sf+1).every(g => g.kind==='bomb' || g.kind==='sf'),
      `${name} 同花顺左侧只能是炸弹级牌型`);
    assert.ok(!groups.slice(sf+1).some(g => g.kind==='sf'), `${name} 同花顺不应出现在右侧特殊牌型区`);
    assert.deepEqual(groups.flatMap(g=>g.cards).map(c=>c.id).sort(), hand.map(c=>c.id).sort());
  }
});

test('结算继续：逐家登记准备，四家全齐才允许开下一把', () => {
  let s = createInitialState({roomId:'ready-test'});
  s.phase = PHASE.SETTLE;
  assert.deepEqual(s.rematchReady, [false,false,false,false]);
  assert.equal(allRematchReady(s), false);
  s = markRematchReady(s, 0);
  assert.deepEqual(s.rematchReady, [true,false,false,false]);
  assert.equal(allRematchReady(s), false, '一个人点继续不能开下一把');
  assert.deepEqual(markRematchReady(s, 0).rematchReady, [true,false,false,false], '重复点击不增加人数');
  for (const seat of [1,2,3]) s = markRematchReady(s, seat);
  assert.equal(allRematchReady(s), true);
  const next = rematchSameRoom(s);
  assert.deepEqual(next.rematchReady, [false,false,false,false]);
  assert.notEqual(next.phase, PHASE.SETTLE);
});

test('获得牌在飞行演示消失的一瞬间就进入手牌，不等整批 stagger 结束',()=>withDoc({autoFinish:false},async doc=>{
  const {before,after}=thirdLayer(),ui={};let updates=0;
  const renderer=createCardEffectsRenderer({doc,renderCard,reducedMotion:false,onUpdate:()=>updates++});
  renderer.ingest(before,after,ui);const playing=renderer.play(ui);
  assert.equal(doc.animations.length,2);assert.equal(ui.pendingGainIds.size,2);
  doc.animations[0].finish();await tick();
  assert.equal(ui.pendingGainIds.size,1,'第一张飞完即放行，不等第二张');
  assert.ok(updates>=1,'放行后立即重绘手牌');
  doc.animations[1].finish();await playing;await tick();
  assert.equal(ui.pendingGainIds.size,0);assert.equal(renderer.getPending(),0);
}));

test('过A总结算名次按累计分数、胜局、头游次数依次排序', () => {
  const s=createInitialState({roomId:'final'});
  s.scoresBySeat=[3,3,2,1];s.pendingScores=[1,0,0,0];s.handWins=[2,2,1,1];s.headWins=[1,0,2,0];
  assert.deepEqual(finalRanking(s),[0,1,2,3],'分数含最后一局 pendingScores');
  s.pendingScores=null;s.scoresBySeat=[3,3,3,3];s.handWins=[2,3,2,3];s.headWins=[1,1,1,1];
  assert.deepEqual(finalRanking(s),[1,3,0,2],'同分比胜局');
  s.handWins=[2,2,2,2];s.headWins=[0,3,1,2];
  assert.deepEqual(finalRanking(s),[1,3,2,0],'同胜局比头游次数');
  s.headWins=[0,0,0,0];
  assert.deepEqual(finalRanking(s),[0,1,2,3],'完全一致按座位稳定排序');
});
