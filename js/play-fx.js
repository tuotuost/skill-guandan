/**
 * 出牌后的牌型效果（Figma「牌型动画规范」1-2）。
 * 每种大牌型各选一套 Default 特效，出牌位置参考 2060:32981（桌面中央）。
 *
 * This is a display-only overlay. It never touches `state.played`, never
 * renders or removes a card, and has `pointer-events: none`, so the actual
 * cards played on the felt stay exactly where the authoritative state put them.
 */
import {analyzeCombo, COMBO} from './rules.js';

export const PLAY_FX_DURATION_MS = 1600;

/** 七套牌型动画组件集（Default），与 COMBO 一一对应。小牌型规范里没有特效。 */
export const PLAY_FX_BY_COMBO = {
  [COMBO.STRAIGHT]: 'assets/components/fx/fx-straight-default.png',
  [COMBO.STRAIGHT_FLUSH]: 'assets/components/fx/fx-sf-default.png',
  [COMBO.BOMB]: 'assets/components/fx/fx-bomb-default.png',
  [COMBO.JOKER_BOMB]: 'assets/components/fx/fx-superbomb-default.png',
  [COMBO.FULLHOUSE]: 'assets/components/fx/fx-fullhouse-default.png',
  [COMBO.PLATE]: 'assets/components/fx/fx-plate-default.png',
  [COMBO.CONSEC_PAIRS]: 'assets/components/fx/fx-consec-default.png',
};

/** A fresh `kind: 'play'` effect means somebody just played real cards. */
export function shouldShowPlayFx(effects) {
  return Array.isArray(effects) && effects.some((e) => e && e.kind === 'play');
}

/** Resolve the art for the latest real play, or null for 单张/对子/三张. */
export function playFxAsset(effects, levelRank) {
  if (!shouldShowPlayFx(effects)) return null;
  const plays = effects.filter((e) => e && e.kind === 'play');
  const last = plays[plays.length - 1];
  const combo = analyzeCombo(last.cards || [], levelRank);
  return combo ? (PLAY_FX_BY_COMBO[combo.type] || null) : null;
}

export function createPlayFx({ doc = globalThis.document, duration = PLAY_FX_DURATION_MS } = {}) {
  let timer = null;
  const el = () => doc?.querySelector?.('#play-fx');
  return {
    /** Feed the fresh effects returned by cardEffects.ingest(). */
    ingest(effects, levelRank) {
      const asset = playFxAsset(effects, levelRank);
      if (!asset) return false;
      return this.show(asset);
    },
    show(asset) {
      const node = el();
      if (!node?.classList) return false;
      if (asset && node.style) node.style.backgroundImage = `url('${asset}')`;
      node.classList.remove('show');
      // Force a reflow so rapid consecutive plays restart the animation.
      void node.offsetWidth;
      node.classList.add('show');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => node.classList.remove('show'), duration);
      return true;
    },
    reset() {
      if (timer) { clearTimeout(timer); timer = null; }
      el()?.classList?.remove('show');
    },
  };
}
