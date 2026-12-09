import type { CellFormatKind, CellStyle, SheetColumn, SheetSpec } from '../documents/types';
import {
  MAX_GRID_ROWS,
  MAX_SHEET_COLS,
  cellKey,
  cleanSheetName,
  colName,
  rangeSize,
  uniqueSheetNames,
  type CellPos,
  type CellRange
} from './a1';
import {
  adjustFormula,
  dropSheetInFormula,
  isFormula,
  parseFormula,
  renameSheetInFormula,
  shiftFormula,
  walkFormula
} from './formula';
import {
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  compressFormats,
  expandFormats,
  gridColCount,
  gridRowCount,
  hasHeader,
  isCellError,
  isoDateToSerial,
  patchStyle,
  rawAt,
  resolveFormat,
  resolveStyle,
  serialToIso,
  sheetBounds,
  styleKey,
  styleKeyPos,
  toMatrix,
  type Scalar,
  type StyleMap
} from './model';

// Kalkylblad (§ 70): ändringar i ett blad — skriva celler, infoga och ta bort
// rader/kolumner, sortera, fylla, klistra in, formatera, hantera blad. Ren
// modul: varje funktion lämnar ett NYTT blad (eller en ny bladlista när
// formler i andra blad berörs). Delas av rutnätet i dokumentpanelen och av
// chattens ändringar (doc-edit.ts). Enhetstestad i ops.test.ts.

type Cell = string | number;
type Grid = Cell[][];

function blankColumn(index: number): SheetColumn {
  return { key: `c${index + 1}`, label: '' };
}

/** Bygger bladet ur en matris (rad 0 = etiketterna) och en kolumnlista. */
function fromMatrix(sheet: SheetSpec, matrix: Grid, columns: SheetColumn[]): SheetSpec {
  const head = matrix[0] ?? [];
  const cols = columns.map((c, i) => ({ ...c, label: String(head[i] ?? '') }));
  const rows = matrix.slice(1).map((r) => {
    const out = r.slice(0, cols.length);
    while (out.length && out[out.length - 1] === '') out.pop();
    return out;
  });
  while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
  return { ...sheet, columns: cols.length ? cols : [blankColumn(0)], rows };
}

function withStyles(sheet: SheetSpec, map: StyleMap): SheetSpec {
  const formats = compressFormats(map);
  const { formats: _old, ...rest } = sheet;
  void _old;
  return formats.length ? { ...rest, formats } : rest;
}

function stylesOf(sheet: SheetSpec): StyleMap {
  return expandFormats(sheet.formats, sheetBounds(sheet));
}

function mapFormulas(sheet: SheetSpec, fn: (text: string, r: number, c: number) => string): SheetSpec {
  let changed = false;
  const columns = sheet.columns.map((col, c) => {
    if (!isFormula(col.label)) return col;
    const next = fn(col.label, 0, c);
    if (next === col.label) return col;
    changed = true;
    return { ...col, label: next };
  });
  const rows = sheet.rows.map((row, i) => {
    let out: Cell[] | null = null;
    for (let c = 0; c < row.length; c++) {
      const v = row[c];
      if (!isFormula(v)) continue;
      const next = fn(v, i + 1, c);
      if (next === v) continue;
      if (!out) out = [...row];
      out[c] = next;
    }
    if (out) changed = true;
    return out ?? row;
  });
  return changed ? { ...sheet, columns, rows } : sheet;
}

// ── Skriva celler ─────────────────────────────────────────────────────────

export interface CellWrite {
  r: number;
  c: number;
  value: Cell;
  /** Format som cellen får om den inte redan har ett eget ("12 %" → procent). */
  hint?: CellFormatKind;
}

/** Skriver celler. Bladet växer vid behov (inom taket); skrivningar utanför taket hoppas över. */
export function setCells(sheet: SheetSpec, writes: CellWrite[]): SheetSpec {
  if (!writes.length) return sheet;
  let columns = sheet.columns;
  const rows = [...sheet.rows];
  const touched = new Set<number>();
  const hints: CellWrite[] = [];
  let changed = false;
  for (const w of writes) {
    if (w.r < 0 || w.c < 0 || w.r >= MAX_GRID_ROWS || w.c >= MAX_SHEET_COLS) continue;
    const empty = w.value === '';
    if (w.c >= columns.length) {
      if (empty) continue;
      columns = [...columns];
      while (columns.length <= w.c) columns.push(blankColumn(columns.length));
    }
    if (w.r === 0) {
      if (columns === sheet.columns) columns = [...columns];
      columns[w.c] = { ...columns[w.c], label: String(w.value) };
    } else {
      const i = w.r - 1;
      if (i >= rows.length) {
        if (empty) continue;
        while (rows.length <= i) rows.push([]);
      }
      if (!touched.has(i)) {
        rows[i] = [...rows[i]];
        touched.add(i);
      }
      const row = rows[i];
      while (row.length <= w.c) row.push('');
      row[w.c] = w.value;
    }
    changed = true;
    if (w.hint && !empty) hints.push(w);
  }
  if (!changed) return sheet;
  for (const i of touched) {
    const row = rows[i];
    while (row.length && row[row.length - 1] === '') row.pop();
  }
  while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
  let next: SheetSpec = { ...sheet, columns, rows };
  if (hints.length) {
    const map = stylesOf(next);
    let dirty = false;
    for (const w of hints) {
      const current = resolveFormat(next, resolveStyle(next, map, w.r, w.c), w.r, w.c).format;
      if (current !== 'general' || w.hint === 'general') continue;
      if (w.r === 0 && hasHeader(next)) continue;
      const k = styleKey(w.r, w.c);
      map.set(k, { ...(map.get(k) ?? {}), format: w.hint });
      dirty = true;
    }
    if (dirty) next = withStyles(next, map);
  }
  return next;
}

/** Tömmer ett område: bara värdena, bara formaten eller båda. */
export function clearRange(sheet: SheetSpec, range: CellRange, what: 'values' | 'formats' | 'all' = 'values'): SheetSpec {
  let next = sheet;
  if (what !== 'formats') {
    const writes: CellWrite[] = [];
    const r2 = Math.min(range.r2, gridRowCount(sheet) - 1);
    const c2 = Math.min(range.c2, gridColCount(sheet) - 1);
    for (let r = range.r1; r <= r2; r++) {
      for (let c = range.c1; c <= c2; c++) {
        if (rawAt(sheet, r, c) !== '') writes.push({ r, c, value: '' });
      }
    }
    next = setCells(next, writes);
  }
  if (what !== 'values') {
    const map = stylesOf(next);
    for (const k of Array.from(map.keys())) {
      const p = styleKeyPos(k);
      if (p.r >= range.r1 && p.r <= range.r2 && p.c >= range.c1 && p.c <= range.c2) map.delete(k);
    }
    next = withStyles(next, map);
  }
  return next;
}

// ── Format ────────────────────────────────────────────────────────────────

/**
 * Lägger ett format på ett område. Fält som är `null`/`false` i `patch` tas
 * bort. Med `wholeColumns` sätts formatet på KOLUMNERNA (gäller även rader
 * som läggs till senare) och motsvarande cellformat i kolumnerna rensas.
 */
export function styleRange(
  sheet: SheetSpec,
  range: CellRange,
  patch: Record<string, unknown>,
  opts: { wholeColumns?: boolean } = {}
): SheetSpec {
  const bounds = sheetBounds(sheet);
  const c2 = Math.min(range.c2, MAX_SHEET_COLS - 1);
  let next = sheet;
  // Bladet växer så att formatet har kolumner att sitta på.
  if (c2 >= next.columns.length) {
    const columns = [...next.columns];
    while (columns.length <= c2) columns.push(blankColumn(columns.length));
    next = { ...next, columns };
  }
  const map = expandFormats(next.formats, { rows: Math.max(bounds.rows, range.r2 + 1), cols: next.columns.length });
  if (opts.wholeColumns) {
    const columns = next.columns.map((col, c) => {
      if (c < range.c1 || c > c2) return col;
      const style = patchStyle(col.style, patch);
      const { style: _old, ...rest } = col;
      void _old;
      return style ? { ...rest, style } : rest;
    });
    const drop: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) drop[k] = null;
    for (const [k, style] of Array.from(map.entries())) {
      const p = styleKeyPos(k);
      if (p.c < range.c1 || p.c > c2) continue;
      const cleaned = patchStyle(style, drop);
      if (cleaned) map.set(k, cleaned);
      else map.delete(k);
    }
    return withStyles({ ...next, columns }, map);
  }
  const r2 = Math.min(range.r2, MAX_GRID_ROWS - 1);
  for (let r = range.r1; r <= r2; r++) {
    for (let c = range.c1; c <= c2; c++) {
      const k = styleKey(r, c);
      const style = patchStyle(map.get(k), patch);
      if (style) map.set(k, style);
      else map.delete(k);
    }
  }
  return withStyles(next, map);
}

export type BorderMode = 'all' | 'outer' | 'top' | 'bottom' | 'none';

function addEdges(current: string | undefined, edges: string): string {
  return ['t', 'b', 'l', 'r'].filter((e) => (current ?? '').includes(e) || edges.includes(e)).join('');
}

/** Kantlinjer på ett område: alla, ytterkant, övre, nedre eller inga. */
export function borderRange(sheet: SheetSpec, range: CellRange, mode: BorderMode): SheetSpec {
  const map = expandFormats(sheet.formats, { rows: Math.max(gridRowCount(sheet), range.r2 + 1), cols: Math.max(gridColCount(sheet), range.c2 + 1) });
  const r2 = Math.min(range.r2, MAX_GRID_ROWS - 1);
  const c2 = Math.min(range.c2, MAX_SHEET_COLS - 1);
  for (let r = range.r1; r <= r2; r++) {
    for (let c = range.c1; c <= c2; c++) {
      const k = styleKey(r, c);
      const cur = map.get(k);
      let border: string | null;
      if (mode === 'none') border = null;
      else if (mode === 'all') border = 'tblr';
      else {
        let edges = '';
        if ((mode === 'outer' || mode === 'top') && r === range.r1) edges += 't';
        if ((mode === 'outer' || mode === 'bottom') && r === r2) edges += 'b';
        if (mode === 'outer' && c === range.c1) edges += 'l';
        if (mode === 'outer' && c === c2) edges += 'r';
        if (!edges) continue;
        border = addEdges(cur?.border, edges);
      }
      const style = patchStyle(cur, { border });
      if (style) map.set(k, style);
      else map.delete(k);
    }
  }
  let next = sheet;
  if (c2 >= next.columns.length) {
    const columns = [...next.columns];
    while (columns.length <= c2) columns.push(blankColumn(columns.length));
    next = { ...next, columns };
  }
  return withStyles(next, map);
}

export function setColumnWidth(sheet: SheetSpec, c: number, width: number): SheetSpec {
  if (c < 0 || c >= MAX_SHEET_COLS) return sheet;
  const columns = [...sheet.columns];
  while (columns.length <= c) columns.push(blankColumn(columns.length));
  columns[c] = { ...columns[c], width: Math.round(Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, width))) };
  return { ...sheet, columns };
}

// ── Rader och kolumner ────────────────────────────────────────────────────

function restyle(sheet: SheetSpec, move: (r: number, c: number) => CellPos | null, extra?: (map: StyleMap, old: StyleMap) => void): StyleMap {
  const old = stylesOf(sheet);
  const map: StyleMap = new Map();
  for (const [k, style] of old) {
    const p = styleKeyPos(k);
    const to = move(p.r, p.c);
    if (to && to.r >= 0 && to.c >= 0 && to.r < MAX_GRID_ROWS && to.c < MAX_SHEET_COLS) map.set(styleKey(to.r, to.c), style);
  }
  extra?.(map, old);
  return map;
}

function adjustAll(sheets: SheetSpec[], si: number, axis: 'row' | 'col', at: number, count: number): SheetSpec[] {
  const name = sheets[si].name.toLowerCase();
  return sheets.map((sheet, sj) =>
    mapFormulas(sheet, (text, r, c) =>
      adjustFormula(text, {
        axis,
        at,
        count,
        targets: (ref) => (ref ? ref.toLowerCase() === name : sj === si),
        ...(sj === si ? { host: { r, c } } : {})
      })
    )
  );
}

/** Infogar `count` tomma rader före rad `at` (0 = före rubrikraden). Formler i alla blad följer med. */
export function insertRows(sheets: SheetSpec[], si: number, at: number, count: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet || count < 1) return sheets;
  const total = gridRowCount(sheet);
  const pos = Math.max(0, Math.min(at, total));
  const n = Math.min(count, MAX_GRID_ROWS - total);
  if (n < 1) return sheets;
  // Formlerna skrivs om i de GAMLA koordinaterna, sedan flyttas raderna.
  const adjusted = adjustAll(sheets, si, 'row', pos, n);
  const cur = adjusted[si];
  const matrix = toMatrix(cur);
  const blank = () => cur.columns.map(() => '' as Cell);
  matrix.splice(pos, 0, ...Array.from({ length: n }, blank));
  // Nya rader ärver formatet från raden ovanför (inte från rubrikraden).
  const inheritFrom = pos - 1 >= (hasHeader(cur) ? 1 : 0) ? pos - 1 : -1;
  const map = restyle(
    cur,
    (r, c) => ({ r: r >= pos ? r + n : r, c }),
    (next, old) => {
      if (inheritFrom < 0) return;
      for (let c = 0; c < cur.columns.length; c++) {
        const style = old.get(styleKey(inheritFrom, c));
        if (!style) continue;
        for (let i = 0; i < n; i++) next.set(styleKey(pos + i, c), style);
      }
    }
  );
  const out = [...adjusted];
  out[si] = withStyles(fromMatrix(cur, matrix, cur.columns), map);
  return out;
}

/** Tar bort `count` rader från rad `at`. Referenser till borttagna celler blir #REF!. */
export function deleteRows(sheets: SheetSpec[], si: number, at: number, count: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet || count < 1) return sheets;
  const total = gridRowCount(sheet);
  if (at < 0 || at >= total) return sheets;
  const n = Math.min(count, total - at);
  const adjusted = adjustAll(sheets, si, 'row', at, -n);
  const cur = adjusted[si];
  const matrix = toMatrix(cur);
  matrix.splice(at, n);
  if (!matrix.length) matrix.push(cur.columns.map(() => ''));
  const map = restyle(cur, (r, c) => (r >= at && r < at + n ? null : { r: r >= at + n ? r - n : r, c }));
  const out = [...adjusted];
  out[si] = withStyles(fromMatrix(cur, matrix, cur.columns), map);
  return out;
}

export function insertCols(sheets: SheetSpec[], si: number, at: number, count: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet || count < 1) return sheets;
  const total = gridColCount(sheet);
  const pos = Math.max(0, Math.min(at, total));
  const n = Math.min(count, MAX_SHEET_COLS - total);
  if (n < 1) return sheets;
  const adjusted = adjustAll(sheets, si, 'col', pos, n);
  const cur = adjusted[si];
  const columns = [...cur.columns];
  columns.splice(pos, 0, ...Array.from({ length: n }, (_x, i) => blankColumn(total + i)));
  const rows = cur.rows.map((row) => {
    if (row.length <= pos) return row;
    const next = [...row];
    next.splice(pos, 0, ...Array.from({ length: n }, () => '' as Cell));
    return next;
  });
  const map = restyle(cur, (r, c) => ({ r, c: c >= pos ? c + n : c }));
  const out = [...adjusted];
  out[si] = withStyles({ ...cur, columns, rows }, map);
  return out;
}

export function deleteCols(sheets: SheetSpec[], si: number, at: number, count: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet || count < 1) return sheets;
  const total = gridColCount(sheet);
  if (at < 0 || at >= total) return sheets;
  const n = Math.min(count, total - at);
  const adjusted = adjustAll(sheets, si, 'col', at, -n);
  const cur = adjusted[si];
  let columns = cur.columns.filter((_c, i) => i < at || i >= at + n);
  if (!columns.length) columns = [blankColumn(0)];
  const rows = cur.rows.map((row) => {
    if (row.length <= at) return row;
    const next = [...row];
    next.splice(at, n);
    while (next.length && next[next.length - 1] === '') next.pop();
    return next;
  });
  while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
  const map = restyle(cur, (r, c) => (c >= at && c < at + n ? null : { r, c: c >= at + n ? c - n : c }));
  const freeze = cur.freeze_columns ? Math.min(cur.freeze_columns, columns.length) : undefined;
  const out = [...adjusted];
  out[si] = withStyles({ ...cur, columns, rows, ...(freeze !== undefined ? { freeze_columns: freeze } : {}) }, map);
  return out;
}

// ── Sortera ───────────────────────────────────────────────────────────────

/**
 * Är raden en summarad? Ja om någon cell är en formel som räknar på ett
 * område som ligger helt ovanför raden. En sådan rad sorteras inte med.
 */
export function isSummaryRow(sheet: SheetSpec, r: number): boolean {
  const row = r === 0 ? sheet.columns.map((c) => c.label) : (sheet.rows[r - 1] ?? []);
  for (const v of row) {
    if (!isFormula(v)) continue;
    const parsed = parseFormula(v.slice(1), 'en');
    if (!parsed.ok) continue;
    let hit = false;
    walkFormula(parsed.ast, (n) => {
      if (n.t !== 'ref' || !n.b || n.sheet) return;
      const top = n.a.r === null ? 0 : Math.min(n.a.r, n.b.r ?? n.a.r);
      const bottom = n.a.r === null || n.b.r === null ? MAX_GRID_ROWS : Math.max(n.a.r, n.b.r);
      if (bottom < r && bottom > top) hit = true;
    });
    if (hit) return true;
  }
  return false;
}

function isBlankRow(sheet: SheetSpec, r: number): boolean {
  if (r === 0) return sheet.columns.every((c) => c.label === '');
  const row = sheet.rows[r - 1];
  return !row || row.every((v) => v === '');
}

/**
 * Dataområdet som sorteras och filtreras: de sammanhängande raderna kring rad
 * `around` (default: första dataraden), utan rubrikraden. En tom rad eller en
 * summarad avgränsar området — så en summa under tabellen, eller en annan
 * tabell längre ned, sorteras aldrig in bland raderna. null = färre än två rader.
 */
export function sortableRows(sheet: SheetSpec, around?: number): { r1: number; r2: number } | null {
  const first = hasHeader(sheet) ? 1 : 0;
  const last = gridRowCount(sheet) - 1;
  const boundary = (r: number) => isBlankRow(sheet, r) || isSummaryRow(sheet, r);
  let r = around === undefined ? first : Math.max(first, Math.min(around, last));
  if (r > last) return null;
  if (boundary(r)) {
    if (around !== undefined) return null;
    while (r <= last && boundary(r)) r += 1;
    if (r > last) return null;
  }
  let r1 = r;
  let r2 = r;
  while (r1 - 1 >= first && !boundary(r1 - 1)) r1 -= 1;
  while (r2 + 1 <= last && !boundary(r2 + 1)) r2 += 1;
  return r2 > r1 ? { r1, r2 } : null;
}

function sortRank(v: Scalar): number {
  if (v === null || v === '') return 5;
  if (typeof v === 'number') return 0;
  if (typeof v === 'string') return 1;
  if (typeof v === 'boolean') return 2;
  return 3;
}

/** Jämför två cellvärden för sortering: tal, text, sant/falskt, fel — tomma alltid sist. */
export function compareForSort(a: Scalar, b: Scalar, desc: boolean): number {
  const ra = sortRank(a);
  const rb = sortRank(b);
  if (ra === 5 || rb === 5) return ra - rb;
  if (ra !== rb) return desc ? rb - ra : ra - rb;
  let cmp = 0;
  if (typeof a === 'number') cmp = a - (b as number);
  else if (typeof a === 'string') cmp = a.localeCompare(b as string, 'sv', { sensitivity: 'base', numeric: true });
  else if (typeof a === 'boolean') cmp = Number(a) - Number(b);
  else if (isCellError(a) && isCellError(b)) cmp = a.err.localeCompare(b.err);
  return desc ? -cmp : cmp;
}

/**
 * Sorterar bladets datarader på en kolumn. `valueAt` ger cellernas BERÄKNADE
 * värden. Formler i rader som flyttas följer med (relativa referenser flyttas
 * lika många rader), liksom radernas format.
 */
export function sortRows(
  sheet: SheetSpec,
  col: number,
  desc: boolean,
  valueAt: (r: number, c: number) => Scalar,
  span?: { r1: number; r2: number }
): SheetSpec {
  const rows = span ?? sortableRows(sheet);
  if (!rows) return sheet;
  const matrix = toMatrix(sheet);
  const idx: number[] = [];
  for (let r = rows.r1; r <= Math.min(rows.r2, matrix.length - 1); r++) idx.push(r);
  const keyed = idx.map((r) => ({ r, v: valueAt(r, col) }));
  keyed.sort((x, y) => compareForSort(x.v, y.v, desc) || x.r - y.r);
  if (keyed.every((k, i) => k.r === idx[i])) return sheet;
  const moved = new Map<number, number>(); // gammal rad → ny rad
  const next = matrix.map((r) => r);
  keyed.forEach((k, i) => {
    const to = idx[i];
    moved.set(k.r, to);
    next[to] = matrix[k.r].map((v) => (isFormula(v) ? shiftFormula(v, to - k.r, 0) : v));
  });
  const map = restyle(sheet, (r, c) => ({ r: moved.get(r) ?? r, c }));
  return withStyles(fromMatrix(sheet, next, sheet.columns), map);
}

// ── Fylla (fyllningshandtaget) ────────────────────────────────────────────

const TRAILING_NUMBER = /^(.*?)(\d+)$/s;

function uniformStep(values: number[]): number | null {
  if (values.length < 2) return null;
  const step = values[1] - values[0];
  for (let i = 2; i < values.length; i++) {
    if (Math.abs(values[i] - values[i - 1] - step) > 1e-9 * Math.max(1, Math.abs(step))) return null;
  }
  return step;
}

/** Nästa värden i en serie. `k` = 1 för första cellen efter källan (negativt = före). */
function seriesValue(source: Cell[], k: number): Cell | null {
  const n = source.length;
  if (source.some((v) => v === '' || isFormula(v))) return null;
  const edge = k > 0 ? source[n - 1] : source[0];
  if (source.every((v) => typeof v === 'number')) {
    const step = uniformStep(source as number[]);
    if (step === null) return null;
    return Math.round(((edge as number) + step * k) * 1e10) / 1e10;
  }
  if (source.every((v) => typeof v === 'string' && isoDateToSerial(v) !== null)) {
    const serials = (source as string[]).map((v) => isoDateToSerial(v) as number);
    const step = n === 1 ? 1 : uniformStep(serials);
    if (step === null) return null;
    return serialToIso((isoDateToSerial(edge as string) as number) + step * k);
  }
  if (source.every((v) => typeof v === 'string' && TRAILING_NUMBER.test(v))) {
    const parts = (source as string[]).map((v) => TRAILING_NUMBER.exec(v) as RegExpExecArray);
    if (!parts.every((p) => p[1] === parts[0][1])) return null;
    const step = n === 1 ? 1 : uniformStep(parts.map((p) => Number(p[2])));
    if (step === null) return null;
    const edgePart = k > 0 ? parts[n - 1] : parts[0];
    const value = Number(edgePart[2]) + step * k;
    if (value < 0 || !Number.isInteger(value)) return null;
    return `${edgePart[1]}${String(value).padStart(/^0\d/.test(edgePart[2]) ? edgePart[2].length : 0, '0')}`;
  }
  return null;
}

/**
 * Fyller `target` utifrån `source` (som när man drar i fyllningshandtaget).
 * `target` ska innehålla `source` och sträcka sig åt ETT håll. Tal i jämna
 * steg, datum och text som slutar på ett tal fortsätter serien; formler får
 * sina relativa referenser flyttade; övrigt upprepas.
 */
export function fillRange(sheet: SheetSpec, source: CellRange, target: CellRange): SheetSpec {
  const vertical = target.r1 < source.r1 || target.r2 > source.r2;
  const writes: CellWrite[] = [];
  const styles = stylesOf(sheet);
  const styleWrites: Array<{ r: number; c: number; style: CellStyle | undefined }> = [];
  const lines = vertical ? rangeSize(source).cols : rangeSize(source).rows;
  const len = vertical ? rangeSize(source).rows : rangeSize(source).cols;
  for (let line = 0; line < lines; line++) {
    const cells: Cell[] = [];
    for (let i = 0; i < len; i++) {
      cells.push(vertical ? rawAt(sheet, source.r1 + i, source.c1 + line) : rawAt(sheet, source.r1 + line, source.c1 + i));
    }
    const from = vertical ? target.r1 : target.c1;
    const to = vertical ? target.r2 : target.c2;
    const srcFrom = vertical ? source.r1 : source.c1;
    const srcTo = vertical ? source.r2 : source.c2;
    for (let p = from; p <= to; p++) {
      if (p >= srcFrom && p <= srcTo) continue;
      const k = p > srcTo ? p - srcTo : p - srcFrom; // steg bort från källans kant
      const offset = (((p - srcFrom) % len) + len) % len; // vilken källcell som upprepas
      const srcPos = srcFrom + offset;
      const pattern = cells[offset];
      let value: Cell;
      const serial = seriesValue(cells, k);
      if (serial !== null) value = serial;
      else if (isFormula(pattern)) value = vertical ? shiftFormula(pattern, p - srcPos, 0) : shiftFormula(pattern, 0, p - srcPos);
      else value = pattern;
      const r = vertical ? p : source.r1 + line;
      const c = vertical ? source.c1 + line : p;
      const sr = vertical ? srcPos : source.r1 + line;
      const sc = vertical ? source.c1 + line : srcPos;
      writes.push({ r, c, value });
      styleWrites.push({ r, c, style: styles.get(styleKey(sr, sc)) });
    }
  }
  let next = setCells(sheet, writes);
  const map = stylesOf(next);
  let dirty = false;
  for (const w of styleWrites) {
    const k = styleKey(w.r, w.c);
    if (w.style) {
      map.set(k, w.style);
      dirty = true;
    } else if (map.delete(k)) dirty = true;
  }
  if (dirty) next = withStyles(next, map);
  return next;
}

// ── Klistra in ────────────────────────────────────────────────────────────

export interface PasteOptions {
  /** Cellernas format (samma form som värdena) — vid kopiering inom bladet. */
  styles?: Array<Array<CellStyle | undefined>>;
  /** Varifrån värdena kopierades — då flyttas formlernas relativa referenser. */
  from?: CellPos;
}

/** Klistrar in en matris med värden med övre vänstra hörnet i `at`. */
export function pasteCells(sheet: SheetSpec, at: CellPos, cells: Grid, opts: PasteOptions = {}): SheetSpec {
  const writes: CellWrite[] = [];
  const dr = opts.from ? at.r - opts.from.r : 0;
  const dc = opts.from ? at.c - opts.from.c : 0;
  cells.forEach((row, i) =>
    row.forEach((v, j) => {
      const value = opts.from && isFormula(v) ? shiftFormula(v, dr, dc) : v;
      writes.push({ r: at.r + i, c: at.c + j, value });
    })
  );
  let next = setCells(sheet, writes);
  if (opts.styles) {
    const map = expandFormats(next.formats, { rows: Math.max(gridRowCount(next), at.r + cells.length), cols: MAX_SHEET_COLS });
    opts.styles.forEach((row, i) =>
      row.forEach((style, j) => {
        const r = at.r + i;
        const c = at.c + j;
        if (r >= MAX_GRID_ROWS || c >= MAX_SHEET_COLS) return;
        if (style) map.set(styleKey(r, c), style);
        else map.delete(styleKey(r, c));
      })
    );
    next = withStyles(next, map);
  }
  return next;
}

/** Text från urklipp (tabbar mellan celler, radbrytning mellan rader) → matris med text. */
export function parseClipboardText(text: string): string[][] {
  const norm = text.replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const atCellStart = () => cell === '';
  while (i < norm.length) {
    const ch = norm[i];
    if (quoted) {
      if (ch === '"') {
        if (norm[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && atCellStart()) {
      quoted = true;
    } else if (ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.slice(0, MAX_GRID_ROWS).map((r) => r.slice(0, MAX_SHEET_COLS));
}

/** Ett område som text för urklipp (det som visas i cellerna). */
export function rangeToClipboardText(display: (r: number, c: number) => string, range: CellRange): string {
  const lines: string[] = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const cells: string[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      const text = display(r, c);
      cells.push(/[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

// ── Autosumma ─────────────────────────────────────────────────────────────

/**
 * Formeln som Σ-knappen föreslår för en cell: summan av talen direkt ovanför,
 * annars talen direkt till vänster. null = inga tal intill.
 */
export function autoSumFormula(sheet: SheetSpec, at: CellPos, isNumber: (r: number, c: number) => boolean): string | null {
  const first = hasHeader(sheet) ? 1 : 0;
  let r = at.r - 1;
  while (r >= first && isNumber(r, at.c)) r -= 1;
  if (r < at.r - 1) return `=SUM(${cellKey(r + 1, at.c)}:${cellKey(at.r - 1, at.c)})`;
  let c = at.c - 1;
  while (c >= 0 && isNumber(at.r, c)) c -= 1;
  if (c < at.c - 1) return `=SUM(${cellKey(at.r, c + 1)}:${cellKey(at.r, at.c - 1)})`;
  return null;
}

// ── Blad ──────────────────────────────────────────────────────────────────

export function blankSheet(name: string): SheetSpec {
  return { name, columns: [blankColumn(0)], rows: [], header: false };
}

/** Lägger till ett tomt blad sist, med ett ledigt namn ("Blad 2"). */
export function addSheet(sheets: SheetSpec[]): SheetSpec[] {
  const taken = new Set(sheets.map((s) => s.name.toLowerCase()));
  let n = sheets.length + 1;
  while (taken.has(`blad ${n}`)) n += 1;
  return [...sheets, blankSheet(`Blad ${n}`)];
}

/** Byter namn på ett blad och skriver om formler som pekar på det. */
export function renameSheet(sheets: SheetSpec[], si: number, rawName: string): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet) return sheets;
  const cleaned = cleanSheetName(rawName, sheet.name);
  const others = sheets.filter((_s, i) => i !== si).map((s) => s.name);
  const name = uniqueSheetNames([...others, cleaned])[others.length];
  if (name === sheet.name) return sheets;
  return sheets.map((s, i) => {
    const next = mapFormulas(s, (text) => renameSheetInFormula(text, sheet.name, name));
    return i === si ? { ...next, name } : next;
  });
}

/** Tar bort ett blad (minst ett måste finnas kvar). Formler som pekade på det får #REF!. */
export function removeSheet(sheets: SheetSpec[], si: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet || sheets.length < 2) return sheets;
  return sheets.filter((_s, i) => i !== si).map((s) => mapFormulas(s, (text) => dropSheetInFormula(text, sheet.name)));
}

export function duplicateSheet(sheets: SheetSpec[], si: number): SheetSpec[] {
  const sheet = sheets[si];
  if (!sheet) return sheets;
  const name = uniqueSheetNames([...sheets.map((s) => s.name), cleanSheetName(`${sheet.name} (kopia)`, sheet.name)])[sheets.length];
  const copy: SheetSpec = { ...sheet, name, columns: sheet.columns.map((c) => ({ ...c })), rows: sheet.rows.map((r) => [...r]) };
  const out = [...sheets];
  out.splice(si + 1, 0, copy);
  return out;
}

export function moveSheet(sheets: SheetSpec[], from: number, to: number): SheetSpec[] {
  if (from === to || from < 0 || to < 0 || from >= sheets.length || to >= sheets.length) return sheets;
  const out = [...sheets];
  const [s] = out.splice(from, 1);
  out.splice(to, 0, s);
  return out;
}

/** Kolumnens bokstav och etikett, för listor och menyer: "B – Omsättning". */
export function columnTitle(sheet: SheetSpec, c: number): string {
  const label = hasHeader(sheet) ? String(sheet.columns[c]?.label ?? '').trim() : '';
  return label ? `${colName(c)} – ${label}` : colName(c);
}
