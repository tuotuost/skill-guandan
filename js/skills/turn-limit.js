/** Authoritative play-turn identity, shared by local play, AI and the server. */
export function beginPlayTurn(state, seat) {
  // Cards stay on the felt for a whole round: clear a seat's own cards only when
  // the turn comes back to it, so everyone can still see the opening play.
  if (Array.isArray(state.played)) state.played[seat] = [];
  state.currentSeat = seat;
  state.turnSerial = (state.turnSerial ?? 0) + 1;
  return state;
}
export function activeUsedThisTurn(state, seat) {
  const used = state.skills?.activeUsedTurn?.[seat];
  return used != null && used === (state.turnSerial ?? 0);
}
/** Called only after a skill successfully resolves; inspection/cancellation does not spend it. */
export function markActiveUsed(state, seat) {
  state.skills.activeUsedTurn ||= [null, null, null, null];
  state.skills.activeUsedTurn[seat] = state.turnSerial ?? 0;
}
