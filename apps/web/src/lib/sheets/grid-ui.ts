import type { CellStyle } from '../documents/types';
import { type CellPos, type CellRange } from './a1';
import { localizeFormula, isFormula } from './formula';
import { DEFAULT_COL_WIDTH, MAX_COL_WIDTH, MIN_COL_WIDTH, formatGeneral, roundHalfAway, type ResolvedFormat } from './model';

// Kalkylblad (§ 70): rena hjälpare för rutnätet i dokumentpanelen — texten
// man redigerar, hopp till kanten av ett dataområde, när ett klick ska ge en
// cellreferens i en formel. Ingen DOM, enhetstestad i grid-ui.test.ts.

/** Texten som visas när en cell redigeras: formeln på svenska, tal med decimalkomma, procent som "25%". */
export function editText(raw: string | number, fmt: ResolvedFormat): string {
  if (typeof raw === 'number') {
    if (fmt.format === 'percent') return `${formatGeneral(roundHalfAway(raw * 100, 10))}%`;
    return formatGeneral(raw);
  }
  return isFormula(raw) ? localizeFormula(raw) : raw;
}

/**
 * Ctrl+pil: hoppa till kanten av dataområdet. Från en ifylld cell med ifylld
 * granne: till sista ifyllda i sträckan; annars till nästa ifyllda cell, eller
 * till bladets kant om ingen finns.
 */
export function jumpToEdge(
  filled: (r: number, c: number) => boolean,
  from: CellPos,
  dr: number,
  dc: number,
  bounds: { rows: number; cols: number }
): CellPos {
  const inside = (p: CellPos) => p.r >= 0 && p.c >= 0 && p.r < bounds.rows && p.c < bounds.cols;
  const step = (p: CellPos): CellPos => ({ r: p.r + dr, c: p.c + dc });
  let cur = from;
  const next = step(cur);
  if (!inside(next)) return cur;
  if (filled(cur.r, cur.c) && filled(next.r, next.c)) {
    while (inside(step(cur)) && filled(step(cur).r, step(cur).c)) cur = step(cur);
    return cur;
  }
  cur = next;
  while (inside(step(cur)) && !filled(cur.r, cur.c)) cur = step(cur);
  return cur;
}

/** Får ett klick på en cell ge en referens här? Ja i en formel, direkt efter en operator, parentes eller avgränsare. */
export function canPointAt(textBeforeCaret: string): boolean {
  return /^=/.test(textBeforeCaret) && /[=+\-*/^(,;:&<>]\s*$/.test(textBeforeCaret);
}

/** Funktionsnamnet som håller på att skrivas vid markören ("=SUM" → "SUM"). Tomt = inget. */
export function functionPrefixAt(textBeforeCaret: string): string {
  if (!textBeforeCaret.startsWith('=')) return '';
  const m = /(?:^=|[=+\-*/^(,;:&<>\s])([A-Za-zÅÄÖåäö][A-Za-zÅÄÖåäö.]*)$/.exec(textBeforeCaret);
  return m ? m[1] : '';
}

/** Funktionen vars argument man står i ("=OM(A1>2;" → "OM"). Tomt = ingen. */
export function enclosingFunction(textBeforeCaret: string): string {
  if (!textBeforeCaret.startsWith('=')) return '';
  let depth = 0;
  let inStr = false;
  for (let i = textBeforeCaret.length - 1; i >= 0; i--) {
    const ch = textBeforeCaret[i];
    if (ch === '"') inStr = !inStr;
    if (inStr) continue;
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      if (depth === 0) {
        const m = /([A-Za-zÅÄÖåäö][A-Za-zÅÄÖåäö0-9.]*)$/.exec(textBeforeCaret.slice(0, i));
        return m ? m[1].toUpperCase() : '';
      }
      depth -= 1;
    }
  }
  return '';
}

/** Kolumnbredd som rymmer det längsta innehållet (dubbelklick på kolumnkanten). */
export function fitColumnWidth(lengths: number[]): number {
  const longest = lengths.reduce((a, b) => Math.max(a, b), 0);
  if (!longest) return DEFAULT_COL_WIDTH;
  return Math.round(Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH + 20, longest * 7.4 + 22)));
}

/**
 * Hur många gånger ett urklipp ska upprepas när ett större område är
 * markerat: bara när området är en jämn multipel av urklippets storlek.
 */
export function pasteTiles(selection: CellRange, rows: number, cols: number): { rows: number; cols: number } {
  const selRows = selection.r2 - selection.r1 + 1;
  const selCols = selection.c2 - selection.c1 + 1;
  if (rows < 1 || cols < 1) return { rows: 1, cols: 1 };
  const tr = selRows % rows === 0 ? selRows / rows : 1;
  const tc = selCols % cols === 0 ? selCols / cols : 1;
  return selRows >= rows && selCols >= cols ? { rows: tr, cols: tc } : { rows: 1, cols: 1 };
}

/** Inline-stil för en cell ur dess format (färger är redan tvättade mot paletten). */
export function cellCss(style: CellStyle | undefined): Record<string, string> {
  if (!style) return {};
  const css: Record<string, string> = {};
  if (style.bold) css.fontWeight = '700';
  if (style.italic) css.fontStyle = 'italic';
  const deco = [style.underline ? 'underline' : '', style.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (deco) css.textDecoration = deco;
  if (style.color) css.color = style.color;
  if (style.fill) css.backgroundColor = style.fill;
  if (style.align) css.textAlign = style.align;
  if (style.wrap) {
    css.whiteSpace = 'pre-wrap';
    css.overflowWrap = 'anywhere';
  }
  if (style.border?.includes('b')) css.borderBottomColor = '#121212';
  if (style.border?.includes('r')) css.borderRightColor = '#121212';
  return css;
}
