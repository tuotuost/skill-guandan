/** Real-server rejection test; all clients are human so they cannot silently spend another turn. */
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
const url=process.argv[2] || 'ws://127.0.0.1:3081',clients=[],watchers=new Set();
function wait(predicate,label) {
  return new Promise((resolve,reject)=>{
    let timer;const check=()=>{if(predicate()){clearTimeout(timer);watchers.delete(check);resolve();}};
    timer=setTimeout(()=>{watchers.delete(check);reject(new Error('Timeout: '+label));},12000);watchers.add(check);check();
  });
}
async function connect(index) {
  const ws=new WebSocket(url),c={ws,state:null,list:null,errors:[]};clients.push(c);
  ws.on('message',raw=>{const msg=JSON.parse(String(raw));if(msg.type==='error')c.errors.push(msg.message);if(msg.state)c.state=msg.state;if(msg.type==='room_list')c.list=msg.rooms;for(const fn of [...watchers])fn();});
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  ws.send(JSON.stringify({type:'hello',playerId:'turn-limit-'+randomUUID(),name:'回合限次验证'+index}));await wait(()=>c.list!==null,'hello');
}
async function action(seat,action,payload={}) {
  const states=clients.map(c=>c.state),errors=clients[seat].errors.length;
  clients[seat].ws.send(JSON.stringify({type:'game_action',action,...payload}));
  await wait(()=>clients.every((c,i)=>c.state!==states[i]) || clients[seat].errors.length>errors,'successful broadcast');
  assert.equal(clients[seat].errors.length,errors,clients[seat].errors.at(-1));
}
async function reject(seat,payload,pattern) {
  const c=clients[seat],errors=c.errors.length,states=clients.map(c=>JSON.stringify(c.state));
  c.ws.send(JSON.stringify({type:'game_action',action:'skill',...payload}));
  await wait(()=>c.errors.length>errors,'expected rejection');assert.match(c.errors.at(-1),pattern);
  assert.deepEqual(clients.map(c=>JSON.stringify(c.state)),states,'rejected action must not mutate or broadcast state');
}
async function cycle() {
  await action(0,'play',{cardIds:[clients[0].state.hands[0][0].id]});for(const seat of [1,2,3])await action(seat,'pass');assert.equal(clients[0].state.currentSeat,0);
}
try {
  for(let i=0;i<4;i++)await connect(i);
  let found=false;
  for(let attempt=0;attempt<60 && !found;attempt++) {
    const before=clients[0].state;clients[0].ws.send(JSON.stringify({type:'create_room'}));await wait(()=>clients[0].state!==before && clients[0].state.phase==='lobby','create');
    const roomId=clients[0].state.roomId;
    for(let i=1;i<4;i++){clients[i].ws.send(JSON.stringify({type:'join_room',roomId}));await wait(()=>clients[i].state?.roomId===roomId && clients[i].state.seats.filter(Boolean).length===i+1,'join');}
    clients[0].ws.send(JSON.stringify({type:'start_game'}));await wait(()=>clients.every(c=>c.state.phase==='skill_pick'),'pick');
    if(!clients[0].state.skills.offered[0].includes('G06'))continue;
    for(let i=0;i<4;i++)await action(i,'skill_pick',{groupId:i===0?'G06':clients[i].state.skills.offered[i].find(id=>id!=='G07')});
    await wait(()=>clients.every(c=>c.state.phase==='play' && !c.state.skills.prompt),'deal');found=true;
  }
  assert.ok(found,'could not draw G06 for the first player');
  for(let viewer=0;viewer<4;viewer++) {
    const s=clients[viewer].state;assert.ok(s.skills.instances.every(inst=>inst?.groupName && inst.skills.every(sk=>!!sk.text)));
    assert.ok(s.hands.filter((_,seat)=>seat!==viewer).every(h=>h.every(c=>c.hidden)));
  }
  console.log('PASS: all four clients receive complete public skill groups while opponent hands remain hidden');
  let serial=clients[0].state.turnSerial,n=clients[0].state.hands[0].length;
  await action(0,'skill',{kind:'activate',skillId:'G06a'});
  assert.equal(clients[0].state.hands[0].length,n+1);assert.equal(clients[0].state.skills.instances[0].skills[0].usesLeft,2);
  assert.equal(clients[0].state.skills.activeUsedTurn[0],serial);
  await reject(0,{kind:'activate',skillId:'G06a'},/本回合已使用/);
  await reject(1,{kind:'activate',skillId:'G06a'},/无此技能/);
  console.log('PASS: duplicate / foreign activation rejected by authoritative server, with no state mutation');
  for(let remaining=1;remaining>=0;remaining--) {
    await cycle();assert.ok(clients[0].state.turnSerial>serial);serial=clients[0].state.turnSerial;n=clients[0].state.hands[0].length;
    await action(0,'skill',{kind:'activate',skillId:'G06a'});assert.equal(clients[0].state.hands[0].length,n+1);assert.equal(clients[0].state.skills.instances[0].skills[0].usesLeft,remaining);
  }
  await cycle();await reject(0,{kind:'activate',skillId:'G06a'},/次数用尽/);
  console.log('PASS: new play turns restore one active slot; G06 still has only three uses per hand');
} catch(e){console.error(e.stack);process.exitCode=1;}
finally {for(const c of clients)c.ws.close();}
