import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TURN_SECONDS, PICK_SECONDS, PICK_PREVIEW_SECONDS, PROMPT_SECONDS, randomAITurnDelay, createTurnClock,
  syncTurnClock, createAIClock, aiWaitForState} from '../js/timing.js';
import {createInitialState, addAI, startMatch} from '../js/game.js';
import {materializeInstances, afterDealSkills, resolveSkillAction} from '../js/skills/engine.js';
function state() {
  let s=createInitialState({roomId:'clock-test'});
  for(let seat=0;seat<4;seat++)s=addAI(s,seat);
  s.phase='play';s.skills.pickDeadline=7;s.currentSeat=0;
  return s;
}
test('all turn, skill selection, and confirmation limits are 30 seconds',()=>{
  assert.equal(TURN_SECONDS,30);assert.equal(PICK_SECONDS,30);assert.equal(PROMPT_SECONDS,30);
  assert.equal(PICK_PREVIEW_SECONDS,6); // 预览不吃玩家的 30 秒，截止时刻顺延
  const before=Date.now(),s=startMatch(state()),after=Date.now();
  assert.ok(s.skills.pickDeadline>=before+36000 && s.skills.pickDeadline<=after+36000);
  assert.ok(s.message.includes('30秒'));
});
test('AI delay uniformly includes each integer second from 3 to 10',()=>{
  const delays=Array.from({length:8},(_,i)=>randomAITurnDelay(()=>i/8));
  assert.deepEqual(delays,[3000,4000,5000,6000,7000,8000,9000,10000]);
  assert.equal(randomAITurnDelay(()=>0),3000);assert.equal(randomAITurnDelay(()=>0.999999),10000);
});
test('each player receives 30 seconds; hand changes cannot extend the current turn',()=>{
  const s=state(),clock=createTurnClock();syncTurnClock(s,clock,100);
  assert.equal(s.turnDeadline,30100);
  s.hands[0].push({id:'gained-card'});syncTurnClock(s,clock,5000);assert.equal(s.turnDeadline,30100);
  for(let seat=1;seat<4;seat++) {s.currentSeat=seat;s.history.push({seat:seat-1,action:'pass'});syncTurnClock(s,clock,10000*seat);assert.equal(s.turnDeadline,10000*seat+30000);}
});
test('skill prompts pause the normal countdown and resume remaining time, not a new 30 seconds',()=>{
  const s=state(),clock=createTurnClock();syncTurnClock(s,clock,1000);
  s.skills.prompt={seat:0,deadline:36000};syncTurnClock(s,clock,6000);
  assert.equal(s.turnDeadline,null);assert.equal(clock.remaining,25000);
  syncTurnClock(s,clock,20000);assert.equal(clock.remaining,25000);
  s.skills.prompt=null;syncTurnClock(s,clock,36000);assert.equal(s.turnDeadline,61000);
});
test('new hand resets countdown even with identical first seat/history',()=>{
  const s=state(),clock=createTurnClock();syncTurnClock(s,clock,1000);
  s.phase='skill_pick';syncTurnClock(s,clock,5000);assert.equal(s.turnDeadline,null);
  s.phase='play';s.skills.pickDeadline=8;syncTurnClock(s,clock,10000);assert.equal(s.turnDeadline,40000);
});
test('AI reschedules keep one random sample for the turn; subsequent turns draw again',()=>{
  const s=state(),clock=createAIClock();let calls=0;const rng=()=>{calls++;return 0.5;};
  assert.equal(aiWaitForState(s,clock,1000,rng),7000);
  assert.equal(aiWaitForState(s,clock,2000,rng),6000);assert.equal(calls,1);
  assert.equal(aiWaitForState(s,clock,8000,rng),0);assert.equal(calls,1);
  s.currentSeat=1;s.history.push({seat:0});assert.equal(aiWaitForState(s,clock,8000,rng),7000);assert.equal(calls,2);
});
test('human turn schedules no AI action; pick/prompt interactions cannot use the old subsecond play timer',()=>{
  const s=state(),clock=createAIClock();s.seats[0].isAI=false;
  assert.equal(aiWaitForState(s,clock,1000),null);
  s.currentSeat=1;assert.equal(aiWaitForState(s,clock,1000,()=>0),3000);
  s.skills.prompt={seat:0,skillId:'G07a',deadline:50000};assert.equal(aiWaitForState(s,clock,2000),null);
  s.skills.prompt.seat=1;assert.equal(aiWaitForState(s,clock,2000),500);
  s.skills.prompt=null;assert.equal(aiWaitForState(s,clock,2500,()=>0.999),10000);
});
test('opening gift and every active skill confirmation use 30-second deadlines',()=>{
  let s=state();s.skills.chosen=['G07',null,null,null];s=materializeInstances(s);
  s.hands[0]=[{id:'a',rank:'3',suit:'S'},{id:'b',rank:'A',suit:'S'}];
  const before=Date.now();s=afterDealSkills(s);assert.ok(s.skills.prompt.deadline>=before+30000);
  assert.equal(s.skills.prompt.seconds,30);
  s=resolveSkillAction(s,0,{kind:'cancel'}).state;
  const start=Date.now();s=resolveSkillAction(s,0,{kind:'activate',skillId:'G07b'}).state;
  assert.ok(s.skills.prompt.deadline>=start+30000);
});
test('HTML defaults and local/server timing both reference the shared policy',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  for(const id of ['skill-pick-timer','turn-timer-num','skill-confirm-timer'])assert.ok(html.includes('id="'+id+'">30'));
  for(const path of ['../js/main.js','../server/server.js']) {
    const source=readFileSync(new URL(path,import.meta.url),'utf8');
    assert.ok(source.includes('syncTurnClock'));assert.ok(source.includes('aiWaitForState'));
    assert.ok(!source.includes('700 + Math.random() * 500'));
  }
});
