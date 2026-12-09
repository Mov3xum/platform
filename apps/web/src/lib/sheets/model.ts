import { movexumPalette } from '@platform/shared';
import type { CellFormatKind, CellStyle, CellType, SheetColumn, SheetFormat, SheetSpec } from '../documents/types';
import {
  MAX_GRID_ROWS,
  MAX_SHEET_COLS,
  MAX_SHEET_ROWS,
  cellKey,
  cleanSheetName,
  colName,
  parseRangeKey,
  rangeKey,
  uniqueSheetNames,
  type CellRange
} from './a1';
import { canonicalizeFormula, errorLabel, isFormula } from './formula';

// Kalkylblad (§ 70): bladets modell — validering, cellformat och visning av
// värden. Ren modul (ingen IO), delas av validatorn, Excel-renderaren,
// chattverktygen och rutnätet i dokumentpanelen. Enhetstestad i model.test.ts.

export const MAX_CELL_TEXT = 2000;
export const DEFAULT_COL_WIDTH = 110;
export const MIN_COL_WIDTH = 40;
export const MAX_COL_WIDTH = 600;
export const MAX_FORMAT_ENTRIES = 2000;
/** Så många formaterade celler hålls i minnet per blad (skydd mot jätteområden). */
export const MAX_STYLED_CELLS = 120_000;
/** Högst så här många cellskrivningar när ett blads formatområden vecklas ut. */
export const MAX_FORMAT_CELL_WRITES = MAX_STYLED_CELLS * 3;
export const MAX_FREEZE_COLUMNS = 3;

// ── Färger ────────────────────────────────────────────────────────────────
// Celler färgas bara ur Movexums palett (§ 2.2) plus dokumentens egen gråskala
// (samma värden som BRAND.muted/border/paper i documents/brand.ts och
// --color-canvas-muted, § 3.2) — ingen fri hex sparas.

export interface SheetColor {
  hex: string;
  label: string;
}

export const SHEET_COLORS: SheetColor[] = [
  { hex: '#121212', label: 'Svart' },
  { hex: '#6b6b72', label: 'Grå' }, // BRAND.muted
  { hex: '#e6e6ea', label: 'Ljusgrå' }, // BRAND.border
  { hex: '#f4f4f5', label: 'Papper' }, // --color-canvas-muted
  { hex: '#ffffff', label: 'Vit' }, // dokumentets yta (BRAND.paper)
  { hex: movexumPalette.morkbla, label: 'Mörkblå' },
  { hex: movexumPalette.djupbla, label: 'Djupblå' },
  { hex: movexumPalette.bla, label: 'Movexum blå' },
  { hex: movexumPalette.pastellBla, label: 'Pastell blå' },
  { hex: movexumPalette.morklila, label: 'Mörklila' },
  { hex: movexumPalette.lila, label: 'Movexum lila' },
  { hex: movexumPalette.ljuslila, label: 'Ljuslila' },
  { hex: movexumPalette.pastellLila, label: 'Pastell lila' },
  { hex: movexumPalette.morkgron, label: 'Mörkgrön' },
  { hex: movexumPalette.gron, label: 'Movexum grön' },
  { hex: movexumPalette.ljusgron, label: 'Ljusgrön' },
  { hex: movexumPalette.pastellGron, label: 'Pastell grön' },
  { hex: movexumPalette.morkorange, label: 'Mörkorange' },
  { hex: movexumPalette.orange, label: 'Movexum orange' },
  { hex: movexumPalette.pastellOrange, label: 'Pastell orange' },
  { hex: movexumPalette.morkgul, label: 'Mörkgul' },
  { hex: movexumPalette.gul, label: 'Movexum gul' },
  { hex: movexumPalette.pastellGul, label: 'Pastell gul' }
];

const COLOR_SET = new Set(SHEET_COLORS.map((c) => c.hex));

/** Godtar bara färger ur paletten ("#RRGGBB", skiftlägesokänsligt, med eller utan #). */
export function sheetColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const hex = `#${raw.trim().replace(/^#/, '').toLowerCase()}`;
  return COLOR_SET.has(hex) ? hex : undefined;
}

// ── Format ────────────────────────────────────────────────────────────────

export const CELL_FORMATS: CellFormatKind[] = ['general', 'number', 'currency', 'percent', 'date', 'text'];

export const CELL_FORMAT_LABEL: Record<CellFormatKind, string> = {
  general: 'Allmänt',
  number: 'Tal',
  currency: 'Valuta (kr)',
  percent: 'Procent',
  date: 'Datum',
  text: 'Text'
};

const STYLE_KEYS: Array<keyof CellStyle> = [
  'bold',
  'italic',
  'underline',
  'strike',
  'color',
  'fill',
  'align',
  'wrap',
  'format',
  'decimals',
  'border'
];

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function cleanBorder(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.toLowerCase();
  if (text === 'all' || text === 'alla') return 'tblr';
  const out = ['t', 'b', 'l', 'r'].filter((s) => text.includes(s)).join('');
  return out || undefined;
}

/** Tvättar ett format: bara kända fält, bara giltiga värden. Tomt → undefined. */
export function sanitizeStyle(raw: unknown): CellStyle | undefined {
  const o = obj(raw);
  const out: CellStyle = {};
  if (o.bold === true) out.bold = true;
  if (o.italic === true) out.italic = true;
  if (o.underline === true) out.underline = true;
  if (o.strike === true) out.strike = true;
  const color = sheetColor(o.color);
  if (color) out.color = color;
  const fill = sheetColor(o.fill);
  if (fill) out.fill = fill;
  if (o.align === 'left' || o.align === 'center' || o.align === 'right') out.align = o.align;
  if (o.wrap === true) out.wrap = true;
  if (typeof o.format === 'string' && (CELL_FORMATS as string[]).includes(o.format)) out.format = o.format as CellFormatKind;
  const dec = Number(o.decimals);
  if (o.decimals !== undefined && o.decimals !== null && o.decimals !== '' && Number.isInteger(dec) && dec >= 0 && dec <= 6) {
    out.decimals = dec;
  }
  const border = cleanBorder(o.border);
  if (border) out.border = border;
  return Object.keys(out).length ? out : undefined;
}

/** Lägger `patch` ovanpå `base`. Ett fält som är `null`/`false`/'' i patchen TAS BORT. */
export function patchStyle(base: CellStyle | undefined, patch: Record<string, unknown>): CellStyle | undefined {
  const next: Record<string, unknown> = { ...(base ?? {}) };
  for (const k of STYLE_KEYS) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v === null || v === false || v === '' || v === undefined) delete next[k];
    else next[k] = v;
  }
  return sanitizeStyle(next);
}

function mergeStyle(a: CellStyle | undefined, b: CellStyle | undefined): CellStyle | undefined {
  if (!a) return b;
  if (!b) return a;
  return { ...a, ...b };
}

function styleSignature(s: CellStyle): string {
  return STYLE_KEYS.filter((k) => s[k] !== undefined)
    .map((k) => `${k}=${String(s[k])}`)
    .join('|');
}

// ── Rutnätet ──────────────────────────────────────────────────────────────

/** Rutnätets rader: rubrikraden (rad 0) + dataraderna. */
export function gridRowCount(sheet: SheetSpec): number {
  return sheet.rows.length + 1;
}

export function gridColCount(sheet: SheetSpec): number {
  return sheet.columns.length;
}

export function sheetBounds(sheet: SheetSpec): { rows: number; cols: number } {
  return { rows: gridRowCount(sheet), cols: gridColCount(sheet) };
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * Cellens råa innehåll: rad 0 är kolumnens etikett, rad r är rows[r - 1].
 * Etiketter lagras som text; i ett blad UTAN rubrikrad är rad 1 en vanlig rad,
 * så en etikett som är ett tal läses som tal.
 */
export function rawAt(sheet: SheetSpec, r: number, c: number): string | number {
  if (r === 0) {
    const label = sheet.columns[c]?.label ?? '';
    return sheet.header === false && PLAIN_NUMBER.test(label) ? Number(label) : label;
  }
  return sheet.rows[r - 1]?.[c] ?? '';
}

export function hasHeader(sheet: SheetSpec): boolean {
  return sheet.header !== false;
}

/** Hela rutnätet som matris (rad 0 = etiketterna). */
export function toMatrix(sheet: SheetSpec): Array<Array<string | number>> {
  const cols = sheet.columns.length;
  const pad = (row: Array<string | number>) => {
    const out = row.slice(0, cols);
    while (out.length < cols) out.push('');
    return out;
  };
  return [sheet.columns.map((_c, i) => rawAt(sheet, 0, i)), ...sheet.rows.map(pad)];
}

// ── Cellformat som karta ──────────────────────────────────────────────────

const KEY_COLS = 128;

export function styleKey(r: number, c: number): number {
  return r * KEY_COLS + c;
}

export function styleKeyPos(key: number): { r: number; c: number } {
  return { r: Math.floor(key / KEY_COLS), c: key % KEY_COLS };
}

export type StyleMap = Map<number, CellStyle>;

/** Områdesformaten som en karta per cell (senare poster vinner, fält för fält). */
export function expandFormats(formats: SheetFormat[] | undefined, bounds: { rows: number; cols: number }): StyleMap {
  const map: StyleMap = new Map();
  if (!formats) return map;
  const b = { rows: Math.min(MAX_GRID_ROWS, Math.max(1, bounds.rows)), cols: Math.min(MAX_SHEET_COLS, Math.max(1, bounds.cols)) };
  // Arbetsbudget: poster som skriver över samma celler om och om igen skapar
  // inga nya nycklar och stoppas därför inte av MAX_STYLED_CELLS (§ 70.6).
  let writes = 0;
  for (const f of formats) {
    const range = parseRangeKey(f.range, b);
    if (!range) continue;
    const { range: _range, ...rest } = f;
    void _range;
    const style = sanitizeStyle(rest);
    if (!style) continue;
    const r2 = Math.min(range.r2, MAX_GRID_ROWS - 1);
    const c2 = Math.min(range.c2, MAX_SHEET_COLS - 1);
    for (let r = range.r1; r <= r2; r++) {
      for (let c = range.c1; c <= c2; c++) {
        const k = styleKey(r, c);
        if (++writes > MAX_FORMAT_CELL_WRITES) return map;
        if (!map.has(k) && map.size >= MAX_STYLED_CELLS) return map;
        map.set(k, { ...(map.get(k) ?? {}), ...style });
      }
    }
  }
  return map;
}

/** Kartan tillbaka till så få områden som möjligt (lika format slås ihop till rektanglar). */
export function compressFormats(map: StyleMap): SheetFormat[] {
  const groups = new Map<string, { style: CellStyle; cells: Array<{ r: number; c: number }> }>();
  for (const [k, style] of map) {
    const sig = styleSignature(style);
    if (!sig) continue;
    let g = groups.get(sig);
    if (!g) groups.set(sig, (g = { style, cells: [] }));
    g.cells.push(styleKeyPos(k));
  }
  const out: Array<SheetFormat & { _r: number; _c: number }> = [];
  for (const g of groups.values()) {
    // Lodräta sträckor per kolumn …
    const byCol = new Map<number, number[]>();
    for (const cell of g.cells) {
      let rows = byCol.get(cell.c);
      if (!rows) byCol.set(cell.c, (rows = []));
      rows.push(cell.r);
    }
    const runs = new Map<string, number[]>();
    for (const [c, rows] of byCol) {
      rows.sort((a, b) => a - b);
      let start = rows[0];
      let prev = rows[0];
      const flush = () => {
        const key = `${start}:${prev}`;
        let cols = runs.get(key);
        if (!cols) runs.set(key, (cols = []));
        cols.push(c);
      };
      for (let i = 1; i < rows.length; i++) {
        if (rows[i] === prev + 1) {
          prev = rows[i];
          continue;
        }
        flush();
        start = rows[i];
        prev = rows[i];
      }
      flush();
    }
    // … som slås ihop vågrätt när grannkolumnen har samma sträcka.
    for (const [key, cols] of runs) {
      const [r1, r2] = key.split(':').map(Number);
      cols.sort((a, b) => a - b);
      let c1 = cols[0];
      let prev = cols[0];
      const flush = () => out.push({ range: rangeKey({ r1, c1, r2, c2: prev }), ...g.style, _r: r1, _c: c1 });
      for (let i = 1; i < cols.length; i++) {
        if (cols[i] === prev + 1) {
          prev = cols[i];
          continue;
        }
        flush();
        c1 = cols[i];
        prev = cols[i];
      }
      flush();
    }
  }
  out.sort((a, b) => a._r - b._r || a._c - b._c);
  return out.slice(0, MAX_FORMAT_ENTRIES).map(({ _r, _c, ...f }) => {
    void _r;
    void _c;
    return f;
  });
}

/** Cellens sammanlagda format: kolumnens format, sedan cellens eget. */
export function resolveStyle(sheet: SheetSpec, styles: StyleMap, r: number, c: number): CellStyle | undefined {
  return mergeStyle(sheet.columns[c]?.style, styles.get(styleKey(r, c)));
}

export interface ResolvedFormat {
  format: CellFormatKind;
  decimals?: number;
}

/** Vilket talformat gäller cellen? Cellens eget, annars kolumnens typ. Rubrikraden är alltid text. */
export function resolveFormat(sheet: SheetSpec, style: CellStyle | undefined, r: number, c: number): ResolvedFormat {
  if (r === 0 && hasHeader(sheet)) return { format: 'general' };
  const type = sheet.columns[c]?.type;
  const format: CellFormatKind = style?.format ?? (type && type !== 'text' ? type : 'general');
  return { format, ...(style?.decimals !== undefined ? { decimals: style.decimals } : {}) };
}

// ── Tal och datum ─────────────────────────────────────────────────────────

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
/** Excels datumnummer för 1970-01-01. */
const EPOCH_SERIAL = 25569;

/** "2026-12-09" → Excels datumnummer. Ogiltigt datum → null. */
export function isoDateToSerial(text: string): number | null {
  const m = ISO_DATE.exec(text);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms / DAY_MS + EPOCH_SERIAL;
}

export function dateSerial(y: number, month: number, day: number): number {
  return Date.UTC(y, month - 1, day) / DAY_MS + EPOCH_SERIAL;
}

export function serialToDate(serial: number): Date {
  return new Date(Math.round((serial - EPOCH_SERIAL) * DAY_MS));
}

export function serialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  return serialToDate(Math.floor(serial)).toISOString().slice(0, 10);
}

/** Avrundar halvor bort från noll, som Excel (1,005 → 1,01). */
export function roundHalfAway(n: number, decimals: number): number {
  const f = 10 ** decimals;
  const x = Math.abs(n) * f;
  // Flyttalsfel (1,005 × 100 = 100,49999…) får inte avrunda en halva nedåt.
  const rounded = Math.round(x + x * Number.EPSILON * 4);
  return (Math.sign(n) * rounded) / f;
}

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
}

function fixed(n: number, decimals: number, grouped: boolean): string {
  const r = roundHalfAway(n, decimals);
  const [i, d] = Math.abs(r).toFixed(decimals).split('.');
  const sign = r < 0 ? '-' : '';
  return `${sign}${grouped ? group(i) : i}${d ? `,${d}` : ''}`;
}

/** Allmänt format: som talet skrevs, decimalkomma, högst tio värdesiffror. */
export function formatGeneral(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-9)) return n.toExponential(4).replace('.', ',').replace('e', 'E');
  return String(Number(n.toPrecision(10))).replace('.', ',');
}

function isWhole(n: number): boolean {
  return Math.abs(n - Math.round(n)) < 1e-9 * Math.max(1, Math.abs(n));
}

/** Decimalerna som visas när inget antal är valt: heltal utan, annars två (procent: en). */
export function autoDecimals(format: CellFormatKind, n: number): number {
  if (format === 'percent') return isWhole(roundHalfAway(n * 100, 6)) ? 0 : 1;
  return isWhole(n) ? 0 : 2;
}

/** Talet som det visas i cellen. */
export function formatNumber(n: number, fmt: ResolvedFormat): string {
  switch (fmt.format) {
    case 'number':
      return fixed(n, fmt.decimals ?? autoDecimals('number', n), true);
    case 'currency':
      return `${fixed(n, fmt.decimals ?? autoDecimals('currency', n), true)} kr`;
    case 'percent':
      return `${fixed(n * 100, fmt.decimals ?? autoDecimals('percent', n), false)} %`;
    case 'date':
      return serialToIso(n) ?? formatGeneral(n);
    default:
      return fmt.decimals !== undefined ? fixed(n, fmt.decimals, false) : formatGeneral(n);
  }
}

/** Excels formatkod för samma visning. undefined = Allmänt. */
export function excelNumFmt(fmt: ResolvedFormat, value: number | null): string | undefined {
  const dec = (auto: number) => {
    const d = fmt.decimals ?? auto;
    return d > 0 ? `.${'0'.repeat(d)}` : '';
  };
  const n = value ?? 0;
  switch (fmt.format) {
    case 'number':
      return `#,##0${dec(autoDecimals('number', n))}`;
    case 'currency':
      return `#,##0${dec(autoDecimals('currency', n))} "kr"`;
    case 'percent':
      return `0${dec(autoDecimals('percent', n))} %`;
    case 'date':
      return 'yyyy-mm-dd';
    case 'text':
      return '@';
    default:
      return fmt.decimals !== undefined ? `0${dec(0)}` : undefined;
  }
}

export interface ParsedNumber {
  value: number;
  hint?: 'percent' | 'currency';
}

/** Tolkar ett tal som det skrivs på svenska: "1 240,5", "12 %", "1 200 kr", "-3.5". Annars null. */
export function parseNumberText(raw: string): ParsedNumber | null {
  let text = raw.replace(/[\u00a0\u202f]/g, ' ').trim();
  if (!text) return null;
  let hint: ParsedNumber['hint'];
  if (/%$/.test(text)) {
    hint = 'percent';
    text = text.slice(0, -1).trim();
  } else if (/\s?(kr|sek)$/i.test(text)) {
    hint = 'currency';
    text = text.replace(/\s?(kr|sek)$/i, '').trim();
  }
  if (!/^[-+−]?(\d{1,3}( \d{3})+|\d+)([.,]\d+)?$/.test(text)) return null;
  const n = Number(text.replace(/ /g, '').replace('−', '-').replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return { value: hint === 'percent' ? n / 100 : n, ...(hint ? { hint } : {}) };
}

export interface CellInput {
  value: string | number;
  /** Format som cellen bör få om den inte redan har ett ("12 %" → procent). */
  hint?: CellFormatKind;
}

/** Det användaren skrev i en cell → värdet som lagras. Formler görs om till kanonisk form. */
export function parseCellText(raw: string): CellInput {
  const text = raw.replace(/[\u00a0\u202f]/g, ' ');
  if (isFormula(text.trim())) return { value: canonicalizeFormula(text.trim()).slice(0, MAX_CELL_TEXT) };
  // En inledande apostrof tvingar text, som i Excel ('0123 behåller nollan).
  if (text.startsWith("'")) return { value: text.slice(1).slice(0, MAX_CELL_TEXT), hint: 'text' };
  const trimmed = text.trim();
  const num = parseNumberText(trimmed);
  if (num) return { value: num.value, ...(num.hint ? { hint: num.hint } : {}) };
  if (isoDateToSerial(trimmed) !== null) return { value: trimmed, hint: 'date' };
  return { value: text.slice(0, MAX_CELL_TEXT) };
}

/** Ett beräknat värde: tal, text, sant/falskt, tomt eller fel. */
export interface CellError {
  err: string;
}
export type Scalar = number | string | boolean | null | CellError;

export function isCellError(v: unknown): v is CellError {
  return !!v && typeof v === 'object' && typeof (v as CellError).err === 'string';
}

/** Värdet som text i cellen. */
export function formatScalar(v: Scalar, fmt: ResolvedFormat): string {
  if (v === null) return '';
  if (typeof v === 'number') return fmt.format === 'text' ? formatGeneral(v) : formatNumber(v, fmt);
  if (typeof v === 'boolean') return v ? 'SANT' : 'FALSKT';
  if (typeof v === 'string') return v;
  return errorLabel(v.err);
}

// ── Validering ────────────────────────────────────────────────────────────

const CELL_TYPES: CellType[] = ['text', 'number', 'currency', 'percent', 'date'];

function cleanCell(v: unknown): string | number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  if (typeof v === 'boolean') return v ? 'SANT' : 'FALSKT';
  if (v === null || v === undefined) return '';
  const text = String(v).slice(0, MAX_CELL_TEXT);
  return isFormula(text) ? canonicalizeFormula(text).slice(0, MAX_CELL_TEXT) : text;
}

function cleanColumn(raw: unknown, index: number): SheetColumn {
  const o = typeof raw === 'string' ? { label: raw } : obj(raw);
  const key = String(o.key ?? '').slice(0, 100) || `c${index + 1}`;
  // Etiketten är cellen på rad 1 — den kan vara en formel när bladet saknar rubrikrad.
  const rawLabel = String(o.label === undefined || o.label === null ? (o.key ?? '') : o.label);
  const label = rawLabel.startsWith('=') && rawLabel.length > 1 ? canonicalizeFormula(rawLabel).slice(0, MAX_CELL_TEXT) : rawLabel.slice(0, 100);
  const out: SheetColumn = { key, label };
  if (typeof o.type === 'string' && (CELL_TYPES as string[]).includes(o.type) && o.type !== 'text') out.type = o.type as CellType;
  const width = Number(o.width);
  if (Number.isFinite(width) && width > 0) out.width = Math.round(Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, width)));
  const style = sanitizeStyle(o.style);
  if (style) out.style = style;
  return out;
}

function blankColumn(index: number): SheetColumn {
  return { key: `c${index + 1}`, label: '' };
}

function isEmptyRow(row: Array<string | number>): boolean {
  return row.every((v) => v === '');
}

function columnSum(rows: Array<Array<string | number>>, c: number): { sum: number; count: number } {
  let sum = 0;
  let count = 0;
  for (const r of rows) {
    if (typeof r[c] === 'number') {
      sum += r[c] as number;
      count += 1;
    }
  }
  return { sum, count };
}

/**
 * Tvättar ett blad till den form som lagras och renderas. Idempotent.
 * - Kolumner och rader kapas till bladets tak; rader bredare än kolumnerna
 *   får tomma kolumner.
 * - Formler görs om till kanonisk form; talsträngar i talkolumner blir tal.
 * - En äldre `totals`-rad läggs sist som en vanlig rad, med SUM-formel där
 *   talet var kolumnens summa.
 * - Format tvättas och packas till så få områden som möjligt.
 */
export function normalizeSheet(raw: unknown, index: number): SheetSpec {
  const o = obj(raw);
  let columns = (Array.isArray(o.columns) ? o.columns.slice(0, MAX_SHEET_COLS) : []).map(cleanColumn);
  let rows: Array<Array<string | number>> = (Array.isArray(o.rows) ? o.rows.slice(0, MAX_SHEET_ROWS) : []).map((r) =>
    Array.isArray(r) ? r.slice(0, MAX_SHEET_COLS).map(cleanCell) : []
  );
  const totals = Array.isArray(o.totals) ? o.totals.slice(0, MAX_SHEET_COLS).map(cleanCell) : [];
  const widest = Math.max(columns.length, totals.length, ...rows.map((r) => r.length), 1);
  while (columns.length < widest) columns.push(blankColumn(columns.length));

  // Talsträngar i talkolumner blir tal ("1 200" → 1200) — modellen skickar ibland text.
  rows = rows.map((row) =>
    row.map((v, c) => {
      const type = columns[c]?.type;
      if (typeof v !== 'string' || !v || isFormula(v) || !type || type === 'date') return v;
      const n = parseNumberText(v);
      return n ? n.value : v;
    })
  );

  while (rows.length && isEmptyRow(rows[rows.length - 1])) rows.pop();

  const formats: SheetFormat[] = [];
  if (Array.isArray(o.formats)) {
    for (const f of o.formats.slice(0, MAX_FORMAT_ENTRIES * 2)) {
      const fo = obj(f);
      if (typeof fo.range !== 'string') continue;
      const style = sanitizeStyle(fo);
      if (style) formats.push({ range: fo.range.slice(0, 40), ...style });
    }
  }

  if (totals.some((t) => t !== '')) {
    if (rows.length >= MAX_SHEET_ROWS) rows = rows.slice(0, MAX_SHEET_ROWS - 1);
    const last = rows.length + 1; // sista dataradens radnummer i Excel
    const sumRow = totals.map((t, c) => {
      if (typeof t !== 'number' || rows.length === 0) return t;
      const { sum, count } = columnSum(rows, c);
      const same = count > 0 && Math.abs(sum - t) <= 1e-6 * Math.max(1, Math.abs(t));
      return same ? `=SUM(${colName(c)}2:${colName(c)}${last})` : t;
    });
    while (sumRow.length < columns.length) sumRow.push('');
    rows.push(sumRow);
    formats.push({ range: `${cellKey(rows.length, 0)}:${cellKey(rows.length, columns.length - 1)}`, bold: true, border: 't' });
  }

  // Tomma kolumner sist (utan etikett, data, bredd eller format) behövs inte.
  const used = (c: number) =>
    columns[c].label !== '' || columns[c].width !== undefined || columns[c].style !== undefined || columns[c].type !== undefined || rows.some((r) => (r[c] ?? '') !== '');
  while (columns.length > 1 && !used(columns.length - 1)) columns = columns.slice(0, -1);
  rows = rows.map((r) => {
    const out = r.slice(0, columns.length);
    while (out.length && out[out.length - 1] === '') out.pop();
    return out;
  });

  const bounds = { rows: rows.length + 1, cols: columns.length };
  const packed = formats.length ? compressFormats(expandFormats(formats, bounds)) : [];

  const freeze = Number(o.freeze_columns);
  const out: SheetSpec = {
    name: cleanSheetName(o.name, `Blad ${index + 1}`),
    columns,
    rows
  };
  // Nyckeltalen följer med orörda — dokumentvalidatorn tvättar dem.
  if (Array.isArray(o.kpis) && o.kpis.length) out.kpis = o.kpis as SheetSpec['kpis'];
  if (packed.length) out.formats = packed;
  if (o.header === false) out.header = false;
  if (Number.isInteger(freeze) && freeze > 0) out.freeze_columns = Math.min(MAX_FREEZE_COLUMNS, freeze, columns.length);
  return out;
}

/** Tvättar alla blad och gör bladnamnen unika (formler pekar på blad vid namn). */
export function normalizeSheets(raw: unknown, maxSheets: number): SheetSpec[] {
  if (!Array.isArray(raw)) return [];
  const sheets = raw.slice(0, maxSheets).map((s, i) => normalizeSheet(s, i));
  const names = uniqueSheetNames(sheets.map((s) => s.name));
  return sheets.map((s, i) => (s.name === names[i] ? s : { ...s, name: names[i] }));
}

/** Området som täcker hela bladet. */
export function wholeSheetRange(sheet: SheetSpec): CellRange {
  return { r1: 0, c1: 0, r2: gridRowCount(sheet) - 1, c2: Math.max(0, gridColCount(sheet) - 1) };
}
