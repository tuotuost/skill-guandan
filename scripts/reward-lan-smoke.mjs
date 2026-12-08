/** Reproduce the exact pair-of-3 / third-point bug through the real game server. */
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {isWild} from '../js/cards.js';
import {syncHandView, reconcileHandGroups} from '../js/hand-view.js';
import {newCardEffects} from '../js/card-effects.js';
const url=process.argv[2] || 'ws://127.0.0.1:3081',clients=[];
const watchers=new Set();let error=null;
function wait(predicate,label) {
  return new Promise((resolve,reject)=>{
    let timer;const check=()=>{
      if(error || predicate()){clearTimeout(timer);watchers.delete(check);error?reject(error):resolve();}
    };
    timer=setTimeout(()=>{watchers.delete(check);reject(new Error('Timeout: '+label));},12000);
    watchers.add(check);check();
  });
}
async function connect(index) {
  const ws=new WebSocket(url),c={ws,state:null,list:null};clients.push(c);
  ws.on('message',raw=>{
    const msg=JSON.parse(String(raw));if(msg.type==='error')error=new Error(msg.message);
    if(msg.state)c.state=msg.state;if(msg.type==='room_list')c.list=msg.rooms;
    for(const fn of [...watchers])fn();
  });
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  ws.send(JSON.stringify({type:'hello',playerId:'reward-test-'+randomUUID(),name:'奖励同步验证'+index}));
  await wait(()=>c.list!==null,'hello');
}
async function action(seat,action,payload={}) {
  const before=clients.map(c=>c.state);
  clients[seat].ws.send(JSON.stringify({type:'game_action',action,...payload}));
  await wait(()=>clients.every((c,i)=>c.state!==before[i]),'all state broadcasts');
}
async function passTrick() {for(const seat of [1,2,3])await action(seat,'pass');assert.equal(clients[0].state.currentSeat,0);}
try {
  for(let i=0;i<4;i++)await connect(i);
  let fixture=null;
  // No debug API or state injection: find a real shuffled deal containing the exact cards.
  for(let attempt=1;attempt<=60 && !fixture;attempt++) {
    const previous=clients[0].state;
    clients[0].ws.send(JSON.stringify({type:'create_room'}));
    await wait(()=>clients[0].state!==previous && clients[0].state?.phase==='lobby','create');
    const roomId=clients[0].state.roomId;
    for(let i=1;i<4;i++) {
      clients[i].ws.send(JSON.stringify({type:'join_room',roomId}));
      await wait(()=>clients[i].state?.roomId===roomId && clients[i].state.seats.filter(Boolean).length===i+1,'join');
    }
    clients[0].ws.send(JSON.stringify({type:'start_game'}));
    await wait(()=>clients.every(c=>c.state?.phase==='skill_pick'),'pick');
    if(!clients[0].state.skills.offered[0].includes('G02'))continue;
    for(let i=0;i<4;i++)await action(i,'skill_pick',{groupId:i===0?'G02':clients[i].state.skills.offered[i].find(id=>id!=='G07')});
    await wait(()=>clients.every(c=>c.state.phase==='play' && !c.state.skills.prompt),'deal');
    const s=clients[0].state,hand=s.hands[0],pool=new Map();
    for(const c of hand)if(!c.isJoker && !isWild(c,s.bankLevel)){if(!pool.has(c.rank))pool.set(c.rank,[]);pool.get(c.rank).push(c);}
    const pair=(pool.get('3') || []).slice(0,2),triple=[...pool.entries()].find(([rank,cs])=>rank!=='3' && cs.length>=3)?.[1].slice(0,3);
    if(pair.length!==2 || !triple)continue;
    const used=new Set([...pair,...triple].map(c=>c.id)),single=hand.find(c=>!used.has(c.id));
    fixture={pair,triple,single,attempt};
  }
  assert.ok(fixture,'could not find a real G02 deal with pair 3 and a separate natural triple');
  await action(0,'play',{cardIds:[fixture.single.id]});assert.equal(clients[0].state.skills.points[0],1);await passTrick();
  await action(0,'play',{cardIds:fixture.triple.map(c=>c.id)});assert.equal(clients[0].state.skills.points[0],2);await passTrick();
  const before=clients[0].state,ui={arrangeMode:'manual',groups:reconcileHandGroups(before.hands[0],before.bankLevel),selected:new Set(fixture.pair.map(c=>c.id))};
  await action(0,'play',{cardIds:fixture.pair.map(c=>c.id)});
  const after=clients[0].state;assert.equal(after.skills.points[0],3);assert.equal(after.hands[0].length,before.hands[0].length);
  const added=after.hands[0].filter(c=>!before.hands[0].some(old=>old.id===c.id));assert.equal(added.length,2);assert.ok(added.every(c=>c.rank==='A'));
  assert.ok(fixture.pair.every(c=>!after.hands[0].some(h=>h.id===c.id)));
  assert.equal(syncHandView(before,after,ui),true);assert.equal(ui.selected.size,0);
  assert.deepEqual(ui.groups.flatMap(g=>g.cards).map(c=>c.id).sort(),after.hands[0].map(c=>c.id).sort());
  const effects=newCardEffects(before,after,new Set()).filter(e=>e.kind==='gain');assert.equal(effects.length,1);assert.equal(effects[0].label,'获得对【A】');assert.equal(effects[0].cards.length,2);
  for(let i=1;i<4;i++){const effect=clients[i].state.skills.effects.find(e=>e.id===effects[0].id);assert.deepEqual(effect.cards.map(c=>c.rank),['A','A']);assert.ok(effect.cards.every(c=>c.id));}
  console.log('PASS: exact real-server reproduction: play pair 3 at third point; hand count unchanged at '+after.hands[0].length+'; old pair removed, new pair A synchronized immediately, one paired animation event, every client sees the felt card faces; fixture attempts='+fixture.attempt);
} catch(e){console.error(e.stack);process.exitCode=1;}
finally {for(const c of clients)c.ws.close();}
