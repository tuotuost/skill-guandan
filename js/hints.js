/** Legal player hints are deliberately independent of the AI's bomb-saving / teammate strategy. */
import {RANKS, RANK_VALUE, SUITS, isWild} from './cards.js';
import {analyzeCombo, canBeat, comboLabel, singleStrength, COMBO} from './rules.js';
import {handSignature} from './hand-view.js';

export function findLegalHints(hand, previous, levelRank) {
  const results=[],seen=new Set(),wilds=hand.filter(c=>isWild(c,levelRank));
  const natural=hand.filter(c=>!isWild(c,levelRank)),byRank={};
  for(const c of natural)(byRank[c.isJoker?c.suit:c.rank] ||= []).push(c);
  const add=cards=>{
    if(!cards?.length || new Set(cards.map(c=>c.id)).size!==cards.length)return;
    const combo=analyzeCombo(cards,levelRank);
    if(!combo || !canBeat(previous,combo,levelRank))return;
    const key=[combo.type,combo.rank,combo.size,combo.meta?.pair,combo.meta?.low,cards.filter(c=>isWild(c,levelRank)).length].join(':');
    if(seen.has(key))return;seen.add(key);results.push(combo);
  };
  for(const c of hand)add([c]);
  // Natural and wild-assisted pairs/triples and bombs of every available size.
  for(const [rank,pool] of Object.entries(byRank)) {
    const allowed=rank==='SJ' || rank==='BJ' ? [] : wilds;
    for(let count=2;count<=pool.length+allowed.length;count++) {
      for(let useWild=0;useWild<=Math.min(allowed.length,count-1);useWild++) {
        const take=count-useWild;
        if(take<=pool.length)add([...pool.slice(0,take),...allowed.slice(0,useWild)]);
      }
    }
  }
  for(let count=2;count<=wilds.length;count++)add(wilds.slice(0,count));
  const jokers=hand.filter(c=>c.isJoker);if(jokers.length>=4)add(jokers.slice(0,4));
  // Full houses with any available wildcard distribution.
  for(const tr of RANKS)for(const pr of RANKS) {
    if(tr===pr)continue;
    const tc=byRank[tr] || [],pc=byRank[pr] || [];
    for(let t=1;t<=Math.min(3,tc.length);t++)for(let p=1;p<=Math.min(2,pc.length);p++) {
      const need=5-t-p;
      if(need<=wilds.length)add([...tc.slice(0,t),...pc.slice(0,p),...wilds.slice(0,need)]);
    }
  }
  const straightWindows=[['A','2','3','4','5'],...Array.from({length:RANKS.length-4},(_,i)=>RANKS.slice(i,i+5))];
  const buildRun=(window,count,suit=null)=>{
    const cards=[];let missing=0;
    for(const rank of window) {
      const pool=(byRank[rank] || []).filter(c=>suit==null || c.suit===suit);
      cards.push(...pool.slice(0,count));missing+=Math.max(0,count-pool.length);
    }
    if(missing>wilds.length)return;
    const candidate=[...cards,...wilds.slice(0,missing)];add(candidate);
    // A plain straight must not be accidentally hidden by a same-suit first candidate.
    if(count===1 && suit==null) {
      for(let i=0;i<cards.length;i++)for(const replacement of byRank[cards[i].rank] || []) {
        if(replacement.suit===cards[i].suit)continue;
        const alternate=candidate.slice();alternate[i]=replacement;add(alternate);
      }
    }
  };
  for(const window of straightWindows) {
    buildRun(window,1);for(const suit of SUITS)buildRun(window,1,suit);
  }
  // All legal consecutive-pair sizes, and plates, without exponential subset brute force.
  for(let count=3;count<=Math.min(13,Math.floor(hand.length/2));count++) {
    if(previous && previous.type!==COMBO.CONSEC_PAIRS)continue;
    if(previous && previous.size!==count*2)continue;
    for(let i=0;i<=RANKS.length-count;i++)buildRun(RANKS.slice(i,i+count),2);
  }
  for(let i=0;i<RANKS.length-1;i++)buildRun(RANKS.slice(i,i+2),3);
  const rank=r=>r==='BJ'?100:r==='SJ'?90:(RANK_VALUE[r] ?? 0);
  const score=combo=>{
    const finisher=combo.size===hand.length;
    const wildCost=combo.cards.filter(c=>isWild(c,levelRank)).length;
    const strength=[COMBO.SINGLE,COMBO.PAIR].includes(combo.type) ? singleStrength(combo.rank,levelRank,combo.meta?.isLevel) : rank(combo.rank);
    if(finisher)return -20000+combo.power+strength;
    if(combo.power>0)return 10000+combo.power*20+rank(combo.rank)+wildCost*2;
    if(previous)return strength*10+wildCost*50;
    return -combo.size*20+strength+wildCost*40;
  };
  return results.sort((a,b)=>score(a)-score(b));
}
export const createHintCycle=()=>({key:null,index:-1});
export function nextLegalHint(hand, previous, levelRank, ctx={}, cycle=createHintCycle()) {
  const key=[handSignature(hand),levelRank,ctx.seat,ctx.lastComboSeat,ctx.turnKey,
    previous?.type,previous?.rank,previous?.size,previous?.power].join('|');
  if(cycle.key!==key){cycle.key=key;cycle.index=-1;}
  const plays=findLegalHints(hand,previous,levelRank);
  if(!plays.length)return {action:'pass',total:0,onlyBombs:false,label:'没有合法可压的牌'};
  cycle.index=(cycle.index+1)%plays.length;
  const combo=plays[cycle.index];
  return {action:'play',combo,cards:combo.cards,label:comboLabel(combo),index:cycle.index+1,total:plays.length,
    onlyBombs:plays.every(p=>p.power>0),teammateWinning:!!previous && ctx.lastComboSeat!=null && ctx.seat!==ctx.lastComboSeat && ctx.seat%2===ctx.lastComboSeat%2};
}
