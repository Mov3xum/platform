// Kalkylblad (§ 70): adresser i A1-form. Ren modul utan beroenden.
//
// Rutnätet räknas 0-baserat internt: rad 0 är bladets rubrikrad
// (kolumnernas etiketter, "rad 1" i Excel) och rad r ≥ 1 är `rows[r - 1]`.
// Kolumn 0 är "A".

/** Fler kolumner än så här ryms inte i ett blad (A–BH). */
export const MAX_SHEET_COLS = 60;
/** Datarader per blad (rubrikraden oräknad). */
export const MAX_SHEET_ROWS = 5000;
/** Rutnätets rader: rubrikraden + dataraderna. */
export const MAX_GRID_ROWS = MAX_SHEET_ROWS + 1;

export interface CellPos {
  r: number;
  c: number;
}

export interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function colName(c: number): string {
  let n = Math.floor(c) + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** "A" → 0, "AA" → 26. Ogiltigt → -1. */
export function colIndex(name: string): number {
  const s = name.toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) return -1;
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1;
}

/** (0, 0) → "A1". */
export function cellKey(r: number, c: number): string {
  return `${colName(c)}${r + 1}`;
}

/** "B3" eller "$B$3" → { r: 2, c: 1 }. Ogiltigt → null. */
export function parseCellKey(key: string): CellPos | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(key).trim());
  if (!m) return null;
  const c = colIndex(m[1]);
  const r = Number(m[2]) - 1;
  if (c < 0 || r < 0) return null;
  return { r, c };
}

export function normalizeRange(a: CellPos, b: CellPos): CellRange {
  return { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
}

/**
 * "A1", "A1:C5", "B:D" (hela kolumner) eller "2:4" (hela rader). Öppna ändar
 * fylls ut till `bounds` (rader × kolumner). Ogiltigt → null.
 */
export function parseRangeKey(key: string, bounds: { rows: number; cols: number }): CellRange | null {
  const text = String(key ?? '').trim().replace(/\$/g, '');
  if (!text) return null;
  const [a, b = a] = text.split(':');
  if (text.split(':').length > 2) return null;
  const lastRow = Math.max(0, bounds.rows - 1);
  const lastCol = Math.max(0, bounds.cols - 1);
  const end = (part: string): { r: number | null; c: number | null } | null => {
    const cell = parseCellKey(part);
    if (cell) return cell;
    if (/^[A-Za-z]{1,3}$/.test(part)) {
      const c = colIndex(part);
      return c >= 0 ? { r: null, c } : null;
    }
    if (/^\d{1,7}$/.test(part)) {
      const r = Number(part) - 1;
      return r >= 0 ? { r, c: null } : null;
    }
    return null;
  };
  const ea = end(a);
  const eb = end(b);
  if (!ea || !eb) return null;
  // Båda ändarna måste vara av samma sort: cell, kolumn eller rad.
  if ((ea.r === null) !== (eb.r === null) || (ea.c === null) !== (eb.c === null)) return null;
  const r1 = ea.r ?? 0;
  const r2 = eb.r ?? lastRow;
  const c1 = ea.c ?? 0;
  const c2 = eb.c ?? lastCol;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}

/** { r1: 0, c1: 0, r2: 2, c2: 1 } → "A1:B3"; en enda cell → "A1". */
export function rangeKey(range: CellRange): string {
  const a = cellKey(range.r1, range.c1);
  if (range.r1 === range.r2 && range.c1 === range.c2) return a;
  return `${a}:${cellKey(range.r2, range.c2)}`;
}

export function inRange(range: CellRange, r: number, c: number): boolean {
  return r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
}

export function rangeSize(range: CellRange): { rows: number; cols: number; cells: number } {
  const rows = range.r2 - range.r1 + 1;
  const cols = range.c2 - range.c1 + 1;
  return { rows, cols, cells: rows * cols };
}

/**
 * Bladnamn som Excel godtar: högst 31 tecken, inga av tecknen [ ] : * ? / \
 * och ingen apostrof först eller sist.
 */
export function cleanSheetName(raw: unknown, fallback: string): string {
  const name = String(raw ?? '')
    .replace(/[\[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .slice(0, 31)
    .trim();
  return name || fallback;
}

/** Gör namnen unika (skiftlägesokänsligt), som Excel kräver: "Blad", "Blad (2)". */
export function uniqueSheetNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((raw) => {
    let name = raw;
    let n = 2;
    while (seen.has(name.toLowerCase())) {
      const suffix = ` (${n++})`;
      name = raw.slice(0, 31 - suffix.length) + suffix;
    }
    seen.add(name.toLowerCase());
    return name;
  });
}
