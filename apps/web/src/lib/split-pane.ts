// Delad yta med dragbar avdelare (chatten | dokumentpanelen, § 64.6). Ren
// modul: bredden lagras som ANDEL av ytan så att den följer fönstret, och
// kläms mot minsta bredd i pixlar på båda sidor. Enhetstestad.

export interface SplitLimits {
  /** Minsta bredd för den första ytan (px). */
  minFirst: number;
  /** Minsta bredd för den andra ytan (px). */
  minSecond: number;
}

/** Chatten bredvid ett dokument: båda ska gå att använda på sin minsta bredd. */
export const CHAT_DOC_SPLIT: SplitLimits = { minFirst: 300, minSecond: 420 };
/** Standardbredden tills användaren dragit i avdelaren: 38 %, högst 460 px. */
export const CHAT_DOC_SPLIT_DEFAULT_CSS = 'min(38%, 460px)';
export const CHAT_DOC_SPLIT_KEY = 'movexum-chat-doc-split';
/** Steg per piltangent (andel av ytan). */
export const SPLIT_KEY_STEP = 0.02;

/**
 * Klämmer andelen så att båda ytorna får sin minsta bredd. Ryms inte båda
 * (smal yta) delas utrymmet i förhållande till minimibredderna.
 */
export function clampSplit(fraction: number, total: number, limits: SplitLimits): number {
  const f = Number.isFinite(fraction) ? fraction : 0.5;
  if (!(total > 0)) return Math.min(0.9, Math.max(0.1, f));
  const { minFirst, minSecond } = limits;
  if (minFirst + minSecond >= total) return minFirst / (minFirst + minSecond);
  const lo = minFirst / total;
  const hi = 1 - minSecond / total;
  return Math.min(hi, Math.max(lo, f));
}

/** Andelen när avdelaren står på `x` (px från ytans vänsterkant). */
export function splitFromPointer(x: number, total: number, limits: SplitLimits): number {
  if (!(total > 0)) return 0.5;
  return clampSplit(x / total, total, limits);
}

/** Tolkar ett sparat värde (localStorage). Saknat eller ogiltigt ⇒ null (standardbredden gäller). */
export function parseStoredSplit(raw: string | null | undefined): number | null {
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0.05 && n < 0.95 ? n : null;
}
