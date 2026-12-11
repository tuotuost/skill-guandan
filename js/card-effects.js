/** Non-blocking visual demonstrations; hand state always remains authoritative. */
import {CARD_EFFECT_DURATION_MS, CARD_EFFECT_STAGGER_MS, CARD_EFFECT_FALLBACK_MS, CARD_EFFECT_REDUCED_MS} from './card-animation-timing.js';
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
  // Different recipients can overlap at 5x duration without a permanently growing global queue.
  // Ordinary plays are instant: no flight lane, no table cards held back while something falls.
  const lane = effect => 'skill:' + (effect.kind === 'transfer' ? effect.targetSeat : effect.seat);
  function pending(ui) {
    const items = [...active.values(), ...queue], seat = latestState?.localSeat;
    const handIds = new Set((latestState?.hands?.[seat] || []).map(c => c.id));
    // 已经飞完（视觉消失）的牌立刻放行，不再等整批 stagger 结束才一起出现。
    ui.pendingGainIds = new Set(items.flatMap(item =>
      incomingEffectIds(item.effect, seat).filter(id => !item.released?.has(id))
    ).filter(id => handIds.has(id)));
  }
  function cancel(item) {
    item.cancelled = true;
    for (const animation of item.animations || []) animation.cancel();
    item.releaseFallback?.();item.host?.remove();item.labelEl?.remove();
  }
  function reset(ui) {
    generation++;for (const item of active.values()) cancel(item);
    active.clear();queue = [];seen.clear();latestState = null;
    if (layer) {layer.remove();layer = null;}
    currentUi = ui;
    if (ui) {ui.pendingGainIds = new Set();ui.recentGainIds = new Map();}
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
    // A play is already on the felt for everyone the moment the state arrives.
    for (const effect of fresh.filter(effect => effect.kind !== 'play')) {
      const item = {effect, state:next, positions, animations:new Set(), released:new Set()};
      if (!obsoleteIncoming(item)) queue.push(item);
    }
    pending(ui);
    if (!active.size && !queue.length && layer) {layer.remove();layer = null;}
    return fresh;
  }
  const center = rect => ({x:rect.left+rect.width/2, y:rect.top+rect.height/2});
  const relative = (state, seat) => (seat-state.localSeat+4)%4;
  function feltRect() {return doc.querySelector('#felt')?.getBoundingClientRect?.() || {left:0,top:0,width:800,height:600};}
  function anchor(state, seat) {
    const rel = relative(state, seat), pos = ['bottom','right','top','left'][rel];
    const selector = rel === 0 ? '#hand-groups' : '.seat[data-pos="' + pos + '"] .player-badge';
    const rect = doc.querySelector(selector)?.getBoundingClientRect?.();
    if (rect?.width && rect?.height) return center(rect);
    const felt = feltRect(), offsets = [[.5,.86],[.88,.5],[.5,.14],[.12,.5]];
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
    // The demo layer is deliberately below the HUD (z-index 2); the skill hint
    // is a message, so it joins .prompt-stack: same adaptive weak-tip plate as
    // .center-prompt, always directly below it and never behind the action buttons.
    label.style.left = mid.x + 'px';label.style.top = (mid.y-64) + 'px';
    const stack = doc.querySelector('#prompt-stack') || doc.body;
    stack.appendChild(label);item.labelEl = label;
    const animations = [], reduced = reducedMotion ?? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const duration = reduced ? CARD_EFFECT_REDUCED_MS : CARD_EFFECT_DURATION_MS;
    const stagger = CARD_EFFECT_STAGGER_MS;
    const fallback = reduced ? duration : CARD_EFFECT_FALLBACK_MS;
    const gap = Math.min(58, felt.width*.6/Math.max(1,effect.cards.length-1));
    const seat = latestState?.localSeat;
    const ownIncoming = (effect.kind === 'gain' && effect.seat === seat) ||
      (effect.kind === 'transfer' && effect.targetSeat === seat);
    for (let index = 0; index < effect.cards.length; index++) {
      const card = effect.cards[index], el = renderCard(card, {levelRank:state.bankLevel});el.classList.add('card-effect-fly');
      const spread = (index-(effect.cards.length-1)/2)*gap, stage = {x:mid.x+spread, y:mid.y};
      const from = effect.kind === 'gain' ? stage : (positions.get(card.id) || anchor(state,effect.seat));
      const to = effect.kind === 'discard' ? discardAnchor() : anchor(state, effect.kind === 'transfer' ? effect.targetSeat : effect.seat);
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
        animations.push(animation.finished.catch(() => {}).finally(() => {
          item.animations.delete(animation);
          // 这张牌的飞行演示刚消失 —— 同一瞬间就把它渲染进手牌，
          // 不等整批 stagger 或 fallback 定时器走完。
          if (ownIncoming && !item.cancelled) {
            item.released.add(card.id);
            if (currentUi) {
              const held = new Set((latestState.hands[seat] || []).map(c => c.id));
              if (held.has(card.id)) {
                currentUi.recentGainIds ||= new Map();
                currentUi.recentGainIds.set(card.id, Date.now() + 1400);
              }
              pending(currentUi);onUpdate?.();
            }
          }
        }));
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
      if (active.has(key)) {i++;continue;}
      queue.splice(i,1);active.set(key,item);pending(ui);
      starts.push((async () => {
        try {await demonstrate(item);} catch {cancel(item);} finally {
          item.host?.remove();item.labelEl?.remove();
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
