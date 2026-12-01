/** Non-blocking visual demonstrations; hand state always remains authoritative. */
import {CARD_EFFECT_DURATION_MS, CARD_EFFECT_STAGGER_MS, CARD_EFFECT_FALLBACK_MS, CARD_EFFECT_REDUCED_MS, CARD_PLAY_DURATION_MS, CARD_PLAY_STAGGER_MS, CARD_PLAY_FALLBACK_MS, CARD_PLAY_REDUCED_MS} from './card-animation-timing.js';
export function newCardEffects(previous, next, seen = new Set()) {
  const sameHand = previous.roomId === next.roomId && previous.localSeat === next.localSeat &&
    previous.skills?.pickDeadline === next.skills?.pickDeadline;
  const events = next.skills?.effects || [];
  if (!sameHand) {
    seen.clear();for (const effect of events) seen.add(effect.id);return [];
  }
  for (const effect of previous.skills?.effects || []) seen.add(effect.id);
  const fresh = events.filter(effect => !seen.has(effect.id));
  seen.clear();for (const effect of events) seen.add(effect.id);
  return fresh;
}
export function incomingEffectIds(effect, seat) {
  if ((effect.kind === 'gain' && effect.seat === seat) || (effect.kind === 'transfer' && effect.targetSeat === seat)) {
    return effect.cards.filter(c => !c.hidden).map(c => c.id);
  }
  return [];
}
export function captureCardPositions(doc = globalThis.document) {
  const positions = new Map();
  for (const el of doc?.querySelectorAll?.('#hand-groups .card[data-id]') || []) {
    const r = el.getBoundingClientRect();positions.set(el.dataset.id, {x:r.left+r.width/2, y:r.top+r.height/2});
  }
  return positions;
}
export function createCardEffectsRenderer({renderCard, onUpdate, doc = globalThis.document, reducedMotion} = {}) {
  const seen = new Set(), active = new Map();
  let queue = [], generation = 0, layer = null, currentUi = null, latestState = null;
  // Different seats/actions can overlap at 5x duration without a permanently growing global queue.
  // Rewards for one recipient remain ordered (pair A, then wild); plays use an independent lane.
  const lane = effect => effect.kind === 'play' ? 'play:' + effect.seat : 'skill:' + (effect.kind === 'transfer' ? effect.targetSeat : effect.seat);
  function pending(ui) {
    const items = [...active.values(), ...queue], seat = latestState?.localSeat;
    const handIds = new Set((latestState?.hands?.[seat] || []).map(c => c.id));
    ui.pendingGainIds = new Set(items.flatMap(item => incomingEffectIds(item.effect, seat)).filter(id => handIds.has(id)));
    const tableIds = new Set((latestState?.played || []).flat().map(c => c.id));
    ui.pendingPlayIds = new Set(items.filter(item => item.effect.kind === 'play').flatMap(item => item.effect.cards.map(c => c.id)).filter(id => tableIds.has(id)));
  }
  function cancel(item) {
    for (const animation of item.animations || []) animation.cancel();
    item.releaseFallback?.();item.host?.remove();
  }
  function reset(ui) {
    generation++;for (const item of active.values()) cancel(item);
    active.clear();queue = [];seen.clear();latestState = null;
    if (layer) {layer.remove();layer = null;}
    currentUi = ui;
    if (ui) {ui.pendingGainIds = new Set();ui.pendingPlayIds = new Set();ui.recentGainIds = new Map();}
  }
  function obsoleteIncoming(item) {
    const ids = incomingEffectIds(item.effect, latestState.localSeat);
    const held = new Set((latestState.hands[latestState.localSeat] || []).map(c => c.id));
    return ids.some(id => !held.has(id));
  }
  function ingest(previous, next, ui, positions = captureCardPositions(doc)) {
    const oldKey = previous.roomId + ':' + previous.skills?.pickDeadline;
    const newKey = next.roomId + ':' + next.skills?.pickDeadline;
    if (oldKey !== newKey || previous.localSeat !== next.localSeat || !['play','tribute','return_tribute','settle'].includes(next.phase)) reset(ui);
    latestState = next;currentUi = ui;
    for (const [key, item] of active) if (obsoleteIncoming(item)) {cancel(item);active.delete(key);}
    queue = queue.filter(item => !obsoleteIncoming(item));
    const fresh = newCardEffects(previous, next, seen);
    for (const effect of fresh) {
      const key = lane(effect);
      if (effect.kind === 'play') {
        // A subsequent play by this seat supersedes its old flight instead of waiting behind it.
        if (active.has(key)) {cancel(active.get(key));active.delete(key);}
        queue = queue.filter(item => lane(item.effect) !== key);
      }
      const afterPlay = fresh.filter(prior => prior.kind === 'play' && prior.seat === effect.seat && prior.sequence < effect.sequence).map(prior => prior.id);
      const item = {effect, state:next, positions, animations:new Set(), afterPlay};
      if (!obsoleteIncoming(item)) queue.push(item);
    }
    pending(ui);
    if (!active.size && !queue.length && layer) {layer.remove();layer = null;}
    return fresh;
  }
  const center = rect => ({x:rect.left+rect.width/2, y:rect.top+rect.height/2});
  const relative = (state, seat) => (seat-state.localSeat+4)%4;
  function feltRect() {return doc.querySelector('#felt')?.getBoundingClientRect?.() || {left:0,top:0,width:800,height:600};}
  function anchor(state, seat, played = false) {
    const rel = relative(state, seat), pos = ['bottom','right','top','left'][rel];
    const selector = played ? '.seat[data-pos="' + pos + '"] .played-area' : rel === 0 ? '#hand-groups' : '.seat[data-pos="' + pos + '"] .player-badge';
    const rect = doc.querySelector(selector)?.getBoundingClientRect?.();
    if (rect?.width && rect?.height) return center(rect);
    const felt = feltRect(), offsets = played ? [[.5,.69],[.73,.5],[.5,.32],[.27,.5]] : [[.5,.86],[.88,.5],[.5,.14],[.12,.5]];
    return {x:felt.left+felt.width*offsets[rel][0], y:felt.top+felt.height*offsets[rel][1]};
  }
  function discardAnchor() {
    const rect = doc.querySelector('#discard-pile')?.getBoundingClientRect?.();
    if (rect?.width && rect?.height) return center(rect);
    const felt = feltRect();return {x:felt.left+felt.width*.82, y:felt.top+felt.height*.69};
  }
  function makeLayer() {
    if (layer) return layer;
    layer = doc.createElement('div');layer.className = 'card-effects-layer';layer.setAttribute('aria-hidden','true');
    doc.body.appendChild(layer);return layer;
  }
  /** On a phone, side seats hug the middle of the felt; stage demos in the free centre gap. */
  function demoStage(state, effect, felt) {
    if (felt.width < 700) return {x: felt.left + felt.width * .5, y: felt.top + felt.height * .36};
    const offsets = [[.5,.42],[.72,.38],[.5,.26],[.28,.38]][relative(state, effect.seat)];
    return {x: felt.left + felt.width * offsets[0], y: felt.top + felt.height * offsets[1]};
  }
  async function demonstrate(item) {
    const {effect, state, positions} = item, felt = feltRect();
    const mid = demoStage(state, effect, felt);
    const host = doc.createElement('div');host.className = 'card-effect-batch';makeLayer().appendChild(host);item.host = host;
    const label = doc.createElement('div');label.className = 'card-effect-label';
    label.textContent = (state.seats[effect.seat]?.name || '玩家') + ' · ' + effect.label;
    label.style.left = mid.x + 'px';label.style.top = (mid.y-64) + 'px';host.appendChild(label);
    const animations = [], reduced = reducedMotion ?? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const isPlay = effect.kind === 'play';
    const duration = reduced ? (isPlay ? CARD_PLAY_REDUCED_MS : CARD_EFFECT_REDUCED_MS) : (isPlay ? CARD_PLAY_DURATION_MS : CARD_EFFECT_DURATION_MS);
    const stagger = isPlay ? CARD_PLAY_STAGGER_MS : CARD_EFFECT_STAGGER_MS;
    const fallback = reduced ? duration : (isPlay ? CARD_PLAY_FALLBACK_MS : CARD_EFFECT_FALLBACK_MS);
    const gap = Math.min(58, felt.width*.6/Math.max(1,effect.cards.length-1));
    for (let index = 0; index < effect.cards.length; index++) {
      const card = effect.cards[index], el = renderCard(card, {levelRank:state.bankLevel});el.classList.add('card-effect-fly');
      const spread = (index-(effect.cards.length-1)/2)*gap, stage = {x:mid.x+spread, y:mid.y};
      const from = effect.kind === 'gain' ? stage : (positions.get(card.id) || anchor(state,effect.seat));
      let to = effect.kind === 'discard' ? discardAnchor() : effect.kind === 'play' ? anchor(state,effect.seat,true) : anchor(state,effect.kind === 'transfer' ? effect.targetSeat : effect.seat);
      if (effect.kind === 'play') to = {...to,x:to.x+spread*.35};
      el.style.left = from.x + 'px';el.style.top = from.y + 'px';host.appendChild(el);
      const transform = (x,y,scale) => 'translate(calc(-50% + ' + x + 'px), calc(-50% + ' + y + 'px)) scale(' + scale + ')';
      const stageTransform = transform(stage.x-from.x,stage.y-from.y,1.12);
      const frames = [
        {transform:transform(0,0,.9),opacity:effect.kind === 'gain' ? 0 : 1,offset:0},
        {transform:stageTransform,opacity:1,offset:.25},
        {transform:stageTransform,opacity:1,offset:.58},
        {transform:transform(to.x-from.x,to.y-from.y,.55),opacity:0,offset:1},
      ];
      if (el.animate) {
        const animation = el.animate(reduced ? [{opacity:1},{opacity:0}] : frames,
          {duration, delay:reduced ? 0 : index*stagger, easing:'cubic-bezier(.2,.7,.2,1)',fill:'forwards'});
        item.animations.add(animation);
        animations.push(animation.finished.catch(() => {}).finally(() => item.animations.delete(animation)));
      }
    }
    if (animations.length) await Promise.all(animations);
    else await new Promise(resolve => {
      const timer = setTimeout(resolve,fallback);
      item.releaseFallback = () => {clearTimeout(timer);resolve();};
    });
  }
  async function play(ui = currentUi) {
    if (!queue.length || !ui || !doc) return;
    const token = generation, starts = [];
    for (let i = 0; i < queue.length;) {
      const item = queue[i], key = lane(item.effect);
      const waitingForPlay = item.afterPlay?.some(id => [...active.values(), ...queue].some(other => other.effect.id === id && other !== item));
      if (active.has(key) || waitingForPlay) {i++;continue;}
      queue.splice(i,1);active.set(key,item);pending(ui);
      starts.push((async () => {
        try {await demonstrate(item);} catch {cancel(item);} finally {
          item.host?.remove();
          if (token === generation && active.get(key) === item) {
            active.delete(key);ui.recentGainIds ||= new Map();
            for (const [id,until] of ui.recentGainIds) if (until <= Date.now()) ui.recentGainIds.delete(id);
            const held = new Set((latestState.hands[latestState.localSeat] || []).map(c => c.id));
            for (const id of incomingEffectIds(item.effect,latestState.localSeat)) if (held.has(id)) ui.recentGainIds.set(id,Date.now()+1400);
            pending(ui);onUpdate?.();
            if (queue.length) void play(ui);
            else if (!active.size && layer) {layer.remove();layer = null;}
          }
        }
      })());
    }
    await Promise.all(starts);
  }
  return {ingest,play,reset,getPending:() => queue.length+active.size};
}
