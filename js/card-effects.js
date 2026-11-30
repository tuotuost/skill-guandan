/** Non-blocking visual demonstrations; hand state always remains authoritative. */
export function newCardEffects(previous, next, seen=new Set()) {
  const sameHand=previous.roomId===next.roomId && previous.localSeat===next.localSeat &&
    previous.skills?.pickDeadline===next.skills?.pickDeadline;
  const events=next.skills?.effects || [];
  if(!sameHand) {
    seen.clear();for(const effect of events)seen.add(effect.id);return [];
  }
  // Seed existing history: reconnects do not replay it, but the opening gift still animates.
  for(const effect of previous.skills?.effects || [])seen.add(effect.id);
  const fresh=events.filter(effect=>!seen.has(effect.id));
  seen.clear();for(const effect of events)seen.add(effect.id);
  return fresh;
}
export function incomingEffectIds(effect, seat) {
  if((effect.kind==='gain' && effect.seat===seat) || (effect.kind==='transfer' && effect.targetSeat===seat)) {
    return effect.cards.filter(c=>!c.hidden).map(c=>c.id);
  }
  return [];
}
export function captureCardPositions(doc=globalThis.document) {
  const positions=new Map();
  for(const el of doc?.querySelectorAll?.('#hand-groups .card[data-id]') || []) {
    const r=el.getBoundingClientRect();positions.set(el.dataset.id,{x:r.left+r.width/2,y:r.top+r.height/2});
  }
  return positions;
}
export function createCardEffectsRenderer({renderCard,onUpdate,doc=globalThis.document,reducedMotion}={}) {
  const seen=new Set(),runningAnimations=new Set();let queue=[],active=null,generation=0,layer=null,currentUi=null;
  function pending(ui) {
    ui.pendingGainIds=new Set([...(active?[active]:[]),...queue].flatMap(item=>incomingEffectIds(item.effect,item.state.localSeat)));
  }
  function reset(ui) {
    generation++;queue=[];active=null;seen.clear();
    for(const animation of runningAnimations)animation.cancel();
    runningAnimations.clear();
    if(layer){layer.remove();layer=null;}
    currentUi=ui;if(ui){ui.pendingGainIds=new Set();ui.recentGainIds=new Map();}
  }
  function ingest(previous,next,ui,positions=captureCardPositions(doc)) {
    const oldKey=previous.roomId+':'+previous.skills?.pickDeadline;
    const newKey=next.roomId+':'+next.skills?.pickDeadline;
    if(oldKey!==newKey || previous.localSeat!==next.localSeat || !['play','tribute','return_tribute','settle'].includes(next.phase))reset(ui);
    const fresh=newCardEffects(previous,next,seen);
    for(const effect of fresh)queue.push({effect,state:next,positions});
    currentUi=ui;pending(ui);
    return fresh;
  }
  const center=rect=>({x:rect.left+rect.width/2,y:rect.top+rect.height/2});
  function anchor(state,seat) {
    const relative=(seat-state.localSeat+4)%4;
    const pos=['bottom','right','top','left'][relative];
    const el=doc.querySelector(relative===0?'#hand-groups':'.seat[data-pos="'+pos+'"] .player-badge');
    const rect=el?.getBoundingClientRect?.();
    if(rect?.width && rect?.height)return center(rect);
    const felt=doc.querySelector('#felt')?.getBoundingClientRect?.() || {left:0,top:0,width:800,height:600};
    const offsets=[[0.5,0.86],[0.88,0.5],[0.5,0.14],[0.12,0.5]][relative];
    return {x:felt.left+felt.width*offsets[0],y:felt.top+felt.height*offsets[1]};
  }
  function makeLayer() {
    if(layer)return layer;
    layer=doc.createElement('div');layer.className='card-effects-layer';layer.setAttribute('aria-hidden','true');
    doc.body.appendChild(layer);return layer;
  }
  async function demonstrate(item,token) {
    const {effect,state,positions}=item;
    const felt=doc.querySelector('#felt')?.getBoundingClientRect?.() || {left:0,top:0,width:800,height:600};
    const mid={x:felt.left+felt.width/2,y:felt.top+felt.height*0.42};
    const host=makeLayer(),label=doc.createElement('div');label.className='card-effect-label';
    const person=state.seats[effect.seat]?.name || '玩家';
    label.textContent=person+' · '+effect.label;
    label.style.left=mid.x+'px';label.style.top=(mid.y-64)+'px';host.appendChild(label);
    const elements=[label],animations=[];
    const reduced=reducedMotion ?? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    for(let index=0;index<effect.cards.length;index++) {
      const card=effect.cards[index];const el=renderCard(card,{levelRank:state.bankLevel});el.classList.add('card-effect-fly');
      const spread=(index-(effect.cards.length-1)/2)*58;
      const stage={x:mid.x+spread,y:mid.y};
      const from=effect.kind==='gain'?stage:(positions.get(card.id) || anchor(state,effect.seat));
      const to=effect.kind==='discard'?{x:mid.x+spread,y:mid.y-105}:anchor(state,effect.kind==='transfer'?effect.targetSeat:effect.seat);
      el.style.left=from.x+'px';el.style.top=from.y+'px';host.appendChild(el);elements.push(el);
      const transform=(x,y,scale)=>'translate(calc(-50% + '+x+'px), calc(-50% + '+y+'px)) scale('+scale+')';
      const midTransform=transform(stage.x-from.x,stage.y-from.y,1.12);
      const frames=[
        {transform:transform(0,0,0.9),opacity:0,offset:0},
        {transform:midTransform,opacity:1,offset:0.25},
        {transform:midTransform,opacity:1,offset:0.58},
        {transform:transform(to.x-from.x,to.y-from.y,0.55),opacity:0,offset:1},
      ];
      if(el.animate) {
        const animation=el.animate(reduced?[{opacity:1},{opacity:0}]:frames,
          {duration:reduced?180:1350,delay:reduced?0:index*70,easing:'cubic-bezier(.2,.7,.2,1)',fill:'forwards'});
        runningAnimations.add(animation);
        animations.push(animation.finished.catch(()=>{}).finally(()=>runningAnimations.delete(animation)));
      }
    }
    if(animations.length)await Promise.all(animations);
    else await new Promise(resolve=>setTimeout(resolve,reduced?180:1000));
    for(const el of elements)el.remove();
    if(token!==generation)return;
  }
  async function play(ui=currentUi) {
    if(active || !queue.length || !ui || !doc)return;
    const token=generation;
    active=queue.shift();pending(ui);
    try {await demonstrate(active,token);} catch {
      // An unsupported/failed visual effect must never leave the real hand hidden.
      if(token===generation && layer){layer.remove();layer=null;}
    } finally {
      if(token===generation) {
        ui.recentGainIds ||= new Map();
        for(const [id,until] of ui.recentGainIds)if(until<=Date.now())ui.recentGainIds.delete(id);
        for (const id of incomingEffectIds(active.effect, active.state.localSeat)) ui.recentGainIds.set(id, Date.now() + 1400);
        active=null;pending(ui);onUpdate?.();
        if(queue.length)void play(ui);else if(layer){layer.remove();layer=null;}
      }
    }
  }
  return {ingest,play,reset,getPending:()=>queue.length+(active?1:0)};
}
