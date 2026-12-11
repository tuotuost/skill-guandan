/** Real WebSocket integration with four separate clients. Start a server first. */
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {aiChoosePlay} from '../js/ai.js';
import {skillEligible} from '../js/skills/engine.js';
import {syncHandView, handChanged} from '../js/hand-view.js';
import {newCardEffects} from '../js/card-effects.js';
const effectIds=new Set();let sameLengthChanges=0;
const url=process.argv[2] || 'ws://127.0.0.1:3081';
const sessions=[];
const observers=new Set();
let error=null;
function wait(predicate,label) {
  return new Promise((resolve,reject)=>{
    let timer;
    const check=()=>{
      if(error){clearTimeout(timer);observers.delete(check);reject(error);return;}
      if(predicate()){clearTimeout(timer);observers.delete(check);resolve();}
    };
    timer=setTimeout(()=>{observers.delete(check);reject(new Error('Timeout: '+label));},10000);
    observers.add(check);check();
  });
}
async function connect(index) {
  const ws=new WebSocket(url);const session={ws,state:null,seat:index,rooms:null,ui:{arrangeMode:'none',selected:new Set()},seenEffects:new Set()};sessions.push(session);
  ws.on('message',raw=>{
    const msg=JSON.parse(String(raw));
    if(msg.type==='error')error=new Error(msg.message);
    if(msg.state){
      const before=session.state,next=msg.state;session.seat=msg.localSeat ?? session.seat;
      try {
        if(before && msg.type==='game_state') {
          syncHandView(before,next,session.ui);
          const actual=(next.hands[session.seat] || []).map(c=>c.id).sort();
          assert.deepEqual(session.ui.groups.flatMap(g=>g.cards).map(c=>c.id).sort(),actual);
          if(before.hands[session.seat].length===next.hands[session.seat].length && handChanged(before.hands[session.seat],next.hands[session.seat]))sameLengthChanges++;
          for(const effect of newCardEffects(before,next,session.seenEffects)) {
            effectIds.add(effect.id);
            // Cards shown on the felt are public; only hands stay hidden.
            assert.ok(effect.cards.every(c=>!!c.id && !c.hidden));
          }
        }
      } catch(e) {error=e;}
      session.state=next;
    }
    if(msg.type==='room_list')session.rooms=msg.rooms;
    for(const observer of [...observers])observer();
  });
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  ws.send(JSON.stringify({type:'hello',playerId:'lan-test-'+randomUUID(),name:'联机测试'+(index+1)}));
  await wait(()=>session.rooms!==null,'hello');return session;
}
async function gameAction(seat,action,payload={}) {
  const previous=sessions.map(session=>session.state);
  sessions[seat].ws.send(JSON.stringify({type:'game_action',action,...payload}));
  await wait(()=>sessions.every((session,index)=>session.state!==previous[index]),'game action broadcast to all clients');
  return sessions[seat].state;
}
try {
  for(let i=0;i<4;i++)await connect(i);
  sessions[0].ws.send(JSON.stringify({type:'create_room',goal:'A'}));
  await wait(()=>sessions[0].state!==null,'create');
  const roomId=sessions[0].state.roomId;
  for(let i=1;i<4;i++) {
    sessions[i].ws.send(JSON.stringify({type:'join_room',roomId}));
    await wait(()=>sessions[i].state?.seats.filter(Boolean).length===i+1,'join');
  }
  sessions[0].ws.send(JSON.stringify({type:'start_game'}));
  await wait(()=>sessions.every(x=>x.state?.phase==='skill_pick'),'start');
  const offers=sessions.map((x,i)=>x.state.skills.offered[i]);
  assert.ok(offers.every(x=>x.length===3));assert.ok(new Set(offers.flat()).size<=8);
  for(let i=0;i<4;i++) {
    assert.ok(sessions[i].state.skills.offered.filter((_,j)=>j!==i).every(x=>x.every(id=>id==='???')));
    const groupId=offers[i].find(id=>id==='G02') || offers[i].find(id=>['G06','G07','G08','G09'].includes(id)) || offers[i][0];
    await gameAction(i,'skill_pick',{groupId});
  }
  await wait(()=>sessions.every(x=>x.state.phase==='play'),'deal');
  assert.ok(sessions.every((x,i)=>x.state.hands[i].length===27));
  console.log('PASS: four clients joined one room; eight distinct offers; two per player; private hands/offers hidden; selections deal correctly');
  let steps=0;
  const used=new Set();
  while(sessions[0].state.phase!=='settle' && steps++<800) {
    let s=sessions[0].state;
    const prompt=s.skills.prompt;
    if(prompt) {
      const owner=sessions[prompt.seat].state;
      let payload={kind:'confirm'};
      if(prompt.kind==='opening_gift')payload={kind:'confirm',cardIds:owner.hands[prompt.seat].slice(0,2).map(c=>c.id),targetSeat:(prompt.seat+1)%4};
      else if(prompt.kind==='bomb_discard')payload.cardId=owner.hands[prompt.seat][0].id;
      else if(prompt.kind==='steal_from_straight')payload.cardId=prompt.cards[0].id;
      else if(prompt.kind==='stamp_buy')payload.option=owner.skills.points[prompt.seat]>=4?'wild':owner.skills.points[prompt.seat]>=3?'BJ':'SJ';
      else if(prompt.kind==='seize_pass')payload.cardIds=prompt.cards.slice(0,2).map(c=>c.id);
      else if(prompt.kind==='cede_lead')payload.targetSeat=[0,1,2,3].find(i=>i!==prompt.seat && !s.finished[i]);
      else if(prompt.kind==='force_a2345')payload.cardIds=owner.skills.prompt.cards.slice(0,3).map(c=>c.id);
      else payload={kind:'cancel'};
      used.add(prompt.kind);
      await gameAction(prompt.seat,'skill',payload);continue;
    }
    const seat=s.currentSeat;const own=sessions[seat].state;
    const instance=own.skills.instances[seat];
    const active=instance.skills.find(sk=>sk.type==='active' && skillEligible(own,seat,sk.id).ok && (sk.usesLeft===null || sk.usesLeft>0) && (
      sk.key==='random_jqk' || (sk.key==='stamp_buy' && own.skills.points[seat]>=2) ||
      (sk.key==='seize_pass' && own.lastCombo && own.lastComboSeat!==seat && own.played[own.lastComboSeat].length>0) ||
      (sk.key==='force_a2345' && own.lastCombo && own.lastComboSeat!==seat && own.hands[seat].filter(c=>c.isJoker || ['Q','K','A'].includes(c.rank)).length>=3) ||
      (sk.key==='cede_lead' && !own.lastCombo && own.hands[seat].length>=2 && !used.has('cede_lead'))));
    if(active) {used.add(active.key);await gameAction(seat,'skill',{kind:'activate',skillId:active.id});continue;}
    const choice=aiChoosePlay(own.hands[seat],own.lastComboSeat===seat?null:own.lastCombo,own.bankLevel,{seat,lastComboSeat:own.lastComboSeat});
    await gameAction(seat,choice.action==='pass'?'pass':'play',choice.action==='play'?{cardIds:choice.cards.map(c=>c.id)}:{});
  }
  await wait(()=>sessions.every(x=>x.state.phase==='settle'),'settlement');
  assert.ok(sessions.every(x=>new Set(x.state.finishOrder).size===4));
  console.log('PASS: real server hand settled after '+steps+' messages; active/passive skill interactions='+[...used].join(','));
  assert.ok(effectIds.size>0,'skill card effects must be broadcast');
  console.log('PASS: '+effectIds.size+' unique skill animations; every client hand view matches card IDs; felt card faces public for all clients; same-length changes='+sameLengthChanges);
  // 「继续」是逐家准备：一个人点了不能开下一把，四家全 ready 才发牌。
  sessions[0].ws.send(JSON.stringify({type:'rematch'}));
  await wait(()=>sessions.every(x=>x.state.rematchReady?.filter(Boolean).length===1),'one ready');
  assert.ok(sessions.every(x=>x.state.phase==='settle'),'one ready must not start next hand');
  for(const s of sessions.slice(1)) s.ws.send(JSON.stringify({type:'rematch'}));
  await wait(()=>sessions.every(x=>x.state.phase==='skill_pick'),'rematch');
  assert.ok(sessions.every((x,i)=>x.state.skills.offered[i].length===3));
  console.log('PASS: next hand returns to two-offer selection before tribute');
} catch(e) {console.error(e.stack);process.exitCode=1;}
finally {for(const {ws} of sessions)ws.close();}