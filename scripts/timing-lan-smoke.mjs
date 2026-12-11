/** Real-clock multiplayer test: 30s turn limit, 30s selection, and AI 3-10s delay. */
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
const url=process.argv[2] || 'ws://127.0.0.1:3081';
const clients=[];
async function client() {
  const ws=new WebSocket(url),c={ws,state:null,error:null,list:null,observers:new Set()};clients.push(c);
  ws.on('message',raw=>{const m=JSON.parse(String(raw));if(m.state)c.state=m.state;if(m.type==='room_list')c.list=m.rooms;if(m.type==='error')c.error=new Error(m.message);for(const fn of [...c.observers])fn();});
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  ws.send(JSON.stringify({type:'hello',playerId:'timing-'+randomUUID(),name:'计时验证'}));
  await wait(c,()=>c.list!==null);return c;
}
function wait(c,predicate,timeout=12000) {
  return new Promise((resolve,reject)=>{let timer;const check=()=>{if(c.error || predicate()){clearTimeout(timer);c.observers.delete(check);c.error?reject(c.error):resolve();}};timer=setTimeout(()=>{c.observers.delete(check);reject(new Error('Timed out waiting for '+JSON.stringify({phase:c.state?.phase,seat:c.state?.currentSeat,prompt:c.state?.skills?.prompt?.kind})));},timeout);c.observers.add(check);check();});
}
async function send(c,msg){const prev=c.state;c.ws.send(JSON.stringify(msg));await wait(c,()=>c.state!==prev);}
async function start(humans) {
  const group=[];for(let i=0;i<humans;i++)group.push(await client());
  await send(group[0],{type:'create_room'});const roomId=group[0].state.roomId;
  for(let i=1;i<humans;i++)await send(group[i],{type:'join_room',roomId});
  const before=Date.now();await send(group[0],{type:'start_game'});
  await wait(group[0],()=>group[0].state.phase==='skill_pick');
  const deadline=group[0].state.skills.pickDeadline;assert.ok(deadline>=before+36000 && deadline<=Date.now()+36000,'selection deadline mismatch: '+JSON.stringify({before,deadline,now:Date.now(),duration:deadline-before}));
  for(let i=0;i<humans;i++){
    await wait(group[i],()=>group[i].state.phase==='skill_pick');
    const groupId=group[i].state.skills.offered[i].find(id=>id!=='G07');
    await send(group[i],{type:'game_action',action:'skill_pick',groupId});
    await wait(group[i],()=>group[i].state.skills.chosen[i]===groupId);
  }
  await wait(group[0],()=>group[0].state.phase==='play' && !group[0].state.skills.prompt);
  return group;
}
async function humanTimeout() {
  const group=await start(4),c=group[0],deadline=c.state.turnDeadline;
  assert.ok(deadline>Date.now()+29000 && deadline<=Date.now()+30000);
  const initial=c.state.history.length;
  await wait(c,()=>c.state.history.length>initial,33000);
  const overshoot=Date.now()-deadline;assert.ok(overshoot>=0 && overshoot<2000);
  assert.equal(c.state.history[initial].seat,0);
  assert.ok(['play','pass'].includes(c.state.history[initial].action));
  console.log('PASS: server enforces 30-second human turn without any client timeout message; deadline overshoot='+overshoot+'ms');
}
async function aiDelay() {
  const [c]=await start(1);
  const first=c.state.hands[0][0];
  const before=Date.now();await send(c,{type:'game_action',action:'play',cardIds:[first.id]});
  assert.equal(c.state.currentSeat,1);const count=c.state.history.length;
  await wait(c,()=>c.state.history.length>count,12000);
  const elapsed=Date.now()-before;
  assert.equal(c.state.history[count].seat,1);assert.ok(elapsed>=3000 && elapsed<11000,'AI wait out of range: '+elapsed);
  console.log('PASS: actual AI play/pass waits randomly in 3-10 seconds; measured='+elapsed+'ms');
}
async function selectionTimeout() {
  const c=await client();await send(c,{type:'create_room'});
  const before=Date.now();await send(c,{type:'start_game'});
  await wait(c,()=>c.state.phase==='skill_pick');
  const deadline=c.state.skills.pickDeadline;assert.ok(deadline>=before+36000 && deadline<=Date.now()+36000,'selection deadline mismatch: '+JSON.stringify({before,deadline,now:Date.now(),duration:deadline-before}));
  // No human selection message: the server must choose at 36s (30s pick + 6s intro), not 15s.
  await wait(c,()=>c.state.phase==='play',40000);
  assert.ok(Date.now()>=deadline);assert.ok(c.state.skills.chosen[0]);
  console.log('PASS: skill selection automatically completes at 30 seconds when the human sends nothing');
}
try {
  const results=await Promise.allSettled([humanTimeout(),aiDelay(),selectionTimeout()]);
  for(const result of results)if(result.status==='rejected')throw result.reason;
}
catch(error){console.error(error.stack);process.exitCode=1;}
finally {for(const c of clients)c.ws.close();}