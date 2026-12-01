/** Presentation only: no changes to game deadlines or AI thinking delays. */
export const CARD_ANIMATION_MULTIPLIER = 5;
export const CARD_EFFECT_DURATION_MS = 1350 * CARD_ANIMATION_MULTIPLIER;
export const CARD_EFFECT_STAGGER_MS = 70 * CARD_ANIMATION_MULTIPLIER;
export const CARD_EFFECT_FALLBACK_MS = 1000 * CARD_ANIMATION_MULTIPLIER;
// Accessibility mode keeps a fade rather than spatial motion, also slowed by the same factor.
export const CARD_EFFECT_REDUCED_MS = 180 * CARD_ANIMATION_MULTIPLIER;
// Playing a hand happens on every turn: fly those cards at twice the speed of skill demos.
export const CARD_PLAY_SPEED_MULTIPLIER = 2;
export const CARD_PLAY_DURATION_MS = CARD_EFFECT_DURATION_MS / CARD_PLAY_SPEED_MULTIPLIER;
export const CARD_PLAY_STAGGER_MS = CARD_EFFECT_STAGGER_MS / CARD_PLAY_SPEED_MULTIPLIER;
export const CARD_PLAY_FALLBACK_MS = CARD_EFFECT_FALLBACK_MS / CARD_PLAY_SPEED_MULTIPLIER;
export const CARD_PLAY_REDUCED_MS = CARD_EFFECT_REDUCED_MS / CARD_PLAY_SPEED_MULTIPLIER;
