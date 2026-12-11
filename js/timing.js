/** Shared timing policy for local and authoritative multiplayer games. */
export const TURN_SECONDS = 30;
export const PICK_SECONDS = 30;
/** 开局牌局预览（淡入 0.5s + 停留 5s + 淡出 0.5s + 选择页淡入 0.5s 取 6s 余量），
 *  这段时间不计入玩家的 30 秒选技能时间，截止时刻整体顺延。 */
export const PICK_PREVIEW_SECONDS = 6;
export const PROMPT_SECONDS = 30;
export const AI_MIN_SECONDS = 3;
export const AI_MAX_SECONDS = 10;

/** Uniform integer seconds, including both endpoints; choose once per turn. */
export function randomAITurnDelay(rng = Math.random) {
  return (AI_MIN_SECONDS + Math.floor(rng() * (AI_MAX_SECONDS - AI_MIN_SECONDS + 1))) * 1000;
}
export const createTurnClock = () => ({key: null, deadline: null, paused: false, remaining: TURN_SECONDS * 1000});
export function turnKey(state) {
  return [state.roomId, state.skills?.pickDeadline, state.history?.length || 0, state.currentSeat, state.turnSerial ?? 0].join(':');
}
/** Skill confirmations have their own 30s; pause the normal turn clock, don't reset it on card gain. */
export function syncTurnClock(state, clock, now = Date.now()) {
  if (state.phase !== 'play') {
    Object.assign(clock, createTurnClock());
    state.turnDeadline = null;
    return;
  }
  const key = turnKey(state);
  if (clock.key !== key) Object.assign(clock, {key, deadline: now + TURN_SECONDS * 1000, paused: false, remaining: TURN_SECONDS * 1000});
  if (state.skills?.prompt) {
    if (!clock.paused) clock.remaining = Math.max(0, clock.deadline - now);
    clock.paused = true;
    state.turnDeadline = null;
  } else {
    if (clock.paused) clock.deadline = now + clock.remaining;
    clock.paused = false;
    state.turnDeadline = clock.deadline;
  }
}
export const createAIClock = () => ({key: null, due: null});
/** Rescheduling UI/room updates cannot sample a new delay or postpone the same AI turn. */
export function aiWaitForState(state, clock, now = Date.now(), rng = Math.random) {
  let key = null;
  let delay = null;
  if (state.phase === 'skill_pick' && state.seats.some((p,i) => p?.isAI && !state.skills.chosen[i])) {
    key = 'pick:' + state.skills.pickDeadline; delay = 400;
  } else if (state.phase === 'play' && state.skills?.prompt && state.seats[state.skills.prompt.seat]?.isAI) {
    key = 'prompt:' + state.skills.prompt.skillId + ':' + state.skills.prompt.deadline; delay = 500;
  } else if (['tribute','return_tribute'].includes(state.phase)) {
    const steps = state.phase === 'tribute' ? state.tributeState?.steps : state.tributeState?.returnSteps;
    if (steps?.some(step => !step.card && state.seats[step.from]?.isAI)) {
      key = state.phase + ':' + steps.filter(step => step.card).length; delay = 600;
    }
  } else if (state.phase === 'play' && !state.skills?.prompt && state.seats[state.currentSeat]?.isAI && !state.finished[state.currentSeat]) {
    key = 'play:' + turnKey(state);
  }
  if (!key) {Object.assign(clock, createAIClock()); return null;}
  if (clock.key !== key) {
    clock.key = key;
    clock.due = now + (delay ?? randomAITurnDelay(rng));
  }
  return Math.max(0, clock.due - now);
}
