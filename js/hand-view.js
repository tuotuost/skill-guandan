/** Reconcile real hand identity, not just length: playing two and gaining two is still a change. */
import {autoArrangeKeepingManual, defaultArrange, normalizeGroups, kindFromCombo} from './arrange.js';
import {analyzeCombo, comboLabel} from './rules.js';
export const handSignature = hand => (hand || []).map(c => [c.id,c.rank,c.suit,c.hidden?1:0].join('/')).sort().join('|');
export function handChanged(before, after) {return handSignature(before) !== handSignature(after);}
export function handDelta(before, after) {
  const oldIds=new Set((before || []).map(c=>c.id)),newIds=new Set((after || []).map(c=>c.id));
  return {gained:(after || []).filter(c=>!oldIds.has(c.id)),removed:(before || []).filter(c=>!newIds.has(c.id))};
}
export function reconcileHandGroups(hand, levelRank, mode='none', groups=[]) {
  if(mode==='auto')return autoArrangeKeepingManual(groups,hand,levelRank);
  if(mode!=='manual')return defaultArrange(hand,levelRank);
  const byId=new Map(hand.map(c=>[c.id,c])),used=new Set(),out=[];
  for(const g of groups || []) {
    const cards=g.cards.map(c=>byId.get(c.id)).filter(c=>c && !used.has(c.id));
    cards.forEach(c=>used.add(c.id));
    if(!cards.length)continue;
    if(cards.length===g.cards.length)out.push({...g,cards});
    else {
      const combo=analyzeCombo(cards,levelRank);
      out.push(combo && cards.length>1 ? {label:comboLabel(combo),kind:kindFromCombo(combo),cards} : {label:'',kind:'singles',cards});
    }
  }
  const missing=hand.filter(c=>!used.has(c.id));
  if(missing.length)out.push({label:'',kind:'singles',cards:missing});
  return normalizeGroups(out,levelRank);
}
/** Shared by local state updates and every multiplayer broadcast. */
export function syncHandView(before, after, ui) {
  const seat=after.localSeat;
  const hand=after.hands?.[seat] || [];
  const newHand=before.roomId!==after.roomId || before.localSeat!==seat || before.skills?.pickDeadline!==after.skills?.pickDeadline;
  const changed=newHand || before.bankLevel!==after.bankLevel || handChanged(before.hands?.[before.localSeat],hand);
  if(newHand){ui.arrangeMode='auto';ui.groups=null;ui.oneClickDone=false;}
  if(changed || !ui.groups)ui.groups=reconcileHandGroups(hand,after.bankLevel,ui.arrangeMode,ui.groups);
  const ids=new Set(hand.map(c=>c.id));
  ui.selected=new Set([...(ui.selected || [])].filter(id=>ids.has(id)));
  return changed;
}
