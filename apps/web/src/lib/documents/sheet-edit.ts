import type { SheetSpec } from './types';
import { cellKey, colIndex, colName, parseCellKey, parseRangeKey, MAX_GRID_ROWS, MAX_SHEET_COLS } from '../sheets/a1';
import { SheetCalc, type FormulaIssue } from '../sheets/calc';
import { isFormula } from '../sheets/formula';
import { gridColCount, gridRowCount, hasHeader, normalizeSheets, parseCellText, sheetBounds } from '../sheets/model';
import {
  borderRange,
  deleteCols,
  deleteRows,
  fillRange,
  insertCols,
  insertRows,
  renameSheet,
  setCells,
  sortRows,
  sortableRows,
  styleRange,
  type BorderMode,
  type CellWrite
} from '../sheets/ops';

// Kalkylblad i chatten (§ 70.5): ändringar på CELLNIVÅ från chatten — skriva
// celler, fylla en formel nedåt, formatera, infoga/ta bort rader och kolumner,
// sortera, byta bladnamn — samt bladet i den form chatten får läsa. Ren modul;
// används av doc-edit.ts (applyDocumentOps, documentForModel).

export const SHEET_OPS = [
  'set_cells',
  'fill',
  'format_cells',
  'insert_rows',
  'append_rows',
  'delete_rows',
  'insert_columns',
  'delete_columns',
  'sort_rows',
  'rename_sheet'
] as const;

export type SheetOpName = (typeof SHEET_OPS)[number];

export function isSheetOp(name: string): name is SheetOpName {
  return (SHEET_OPS as readonly string[]).includes(name);
}

const MAX_CELLS_PER_OP = 6000;
const MAX_SHEETS = 20;

export type SheetOpResult = { ok: true; sheets: SheetSpec[]; summary: string } | { ok: false; error: string };

function fail(error: string): SheetOpResult {
  return { ok: false, error };
}

function int(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
}

/** Värdet chatten skickade → cellens innehåll. Text tolkas som när en människa skriver den. */
function toWrite(r: number, c: number, raw: unknown): CellWrite {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { r, c, value: raw };
  if (typeof raw === 'boolean') return { r, c, value: raw ? 'SANT' : 'FALSKT' };
  if (raw === null || raw === undefined) return { r, c, value: '' };
  const parsed = parseCellText(String(raw));
  return { r, c, value: parsed.value, ...(parsed.hint ? { hint: parsed.hint } : {}) };
}

function sheetIndexOf(sheets: SheetSpec[], op: Record<string, unknown>): number | string {
  if (typeof op.sheet_name === 'string' && op.sheet_name.trim()) {
    const i = sheets.findIndex((s) => s.name.toLowerCase() === String(op.sheet_name).trim().toLowerCase());
    return i >= 0 ? i : `bladet "${op.sheet_name}" finns inte (blad: ${sheets.map((s) => s.name).join(', ')}).`;
  }
  if (op.position === undefined || op.position === null) {
    return sheets.length === 1 ? 0 : 'ange position (bladets plats, 1 = första bladet) eller sheet_name.';
  }
  const p = int(op.position);
  return p !== null && p >= 1 && p <= sheets.length ? p - 1 : `position ${op.position} finns inte (1–${sheets.length}).`;
}

function grid(values: unknown): unknown[][] | null {
  if (!Array.isArray(values) || !values.length) return null;
  return values.map((row) => (Array.isArray(row) ? row : [row]));
}

/** Excel-radnummer (1-baserat) → rutnätets rad. Rubrikraden får inte flyttas av chatten. */
function rowAt(sheet: SheetSpec, raw: unknown, allowEnd: boolean): number | string {
  const n = int(raw);
  const total = gridRowCount(sheet);
  const first = hasHeader(sheet) ? 2 : 1;
  const last = total + (allowEnd ? 1 : 0);
  if (n === null || n < first || n > last) {
    return `at måste vara ett radnummer ${first}–${last}${hasHeader(sheet) ? ' (rad 1 är rubrikraden)' : ''}.`;
  }
  return n - 1;
}

function colAt(sheet: SheetSpec, raw: unknown, allowEnd: boolean): number | string {
  const c = typeof raw === 'string' ? colIndex(raw.trim()) : -1;
  const total = gridColCount(sheet);
  const last = total - 1 + (allowEnd ? 1 : 0);
  if (c < 0 || c > last || c >= MAX_SHEET_COLS) return `at måste vara en kolumnbokstav A–${colName(Math.max(0, last))}.`;
  return c;
}

/**
 * Tillämpar EN celländring på bladen. `sheets` tvättas först, så en post som
 * lagts till tidigare i samma lista ändringar går att skriva i.
 */
export function applySheetOp(rawSheets: unknown[], op: Record<string, unknown>): SheetOpResult {
  let sheets = normalizeSheets(rawSheets, MAX_SHEETS);
  if (!sheets.length) return fail('dokumentet har inga blad.');
  const name = String(op.op) as SheetOpName;
  const where = sheetIndexOf(sheets, op);
  if (typeof where === 'string') return fail(where);
  const si = where;
  const sheet = sheets[si];
  const label = sheets.length > 1 ? ` i "${sheet.name}"` : '';
  const put = (next: SheetSpec, summary: string): SheetOpResult => {
    sheets = sheets.map((s, i) => (i === si ? next : s));
    return { ok: true, sheets, summary };
  };

  switch (name) {
    case 'set_cells': {
      const writes: CellWrite[] = [];
      if (op.cells && typeof op.cells === 'object' && !Array.isArray(op.cells)) {
        for (const [key, value] of Object.entries(op.cells as Record<string, unknown>)) {
          const pos = parseCellKey(key);
          if (!pos) return fail(`"${key}" är ingen cell (skriv t.ex. "B2").`);
          writes.push(toWrite(pos.r, pos.c, value));
        }
      }
      const values = grid(op.values);
      if (values) {
        const start = parseCellKey(String(op.range ?? '').split(':')[0]);
        if (!start) return fail('range krävs tillsammans med values: övre vänstra cellen, t.ex. "A2".');
        values.forEach((row, i) => row.forEach((v, j) => writes.push(toWrite(start.r + i, start.c + j, v))));
      }
      if (!writes.length) return fail('ange cells ({"B2": 10, "C2": "=B2*2"}) eller range + values.');
      if (writes.length > MAX_CELLS_PER_OP) return fail(`för många celler i en ändring (max ${MAX_CELLS_PER_OP}).`);
      if (writes.some((w) => w.r >= MAX_GRID_ROWS || w.c >= MAX_SHEET_COLS)) return fail('en cell ligger utanför bladets största storlek.');
      return put(setCells(sheet, writes), `skrev ${writes.length} ${writes.length === 1 ? 'cell' : 'celler'}${label}`);
    }
    case 'fill': {
      const bounds = { rows: MAX_GRID_ROWS, cols: MAX_SHEET_COLS };
      const from = parseRangeKey(String(op.source ?? ''), bounds);
      const to = parseRangeKey(String(op.target ?? ''), bounds);
      if (!from || !to) return fail('source och target krävs, t.ex. source "D2" och target "D2:D40".');
      const contains = to.r1 <= from.r1 && to.r2 >= from.r2 && to.c1 <= from.c1 && to.c2 >= from.c2;
      const rowsGrow = to.r1 < from.r1 || to.r2 > from.r2;
      const colsGrow = to.c1 < from.c1 || to.c2 > from.c2;
      if (!contains || rowsGrow === colsGrow) return fail('target ska innehålla source och sträcka sig åt ETT håll (nedåt eller åt höger).');
      if ((to.r2 - to.r1 + 1) * (to.c2 - to.c1 + 1) > MAX_CELLS_PER_OP * 5) return fail('området är för stort att fylla i en ändring.');
      return put(fillRange(sheet, from, to), `fyllde ${String(op.target)}${label}`);
    }
    case 'format_cells': {
      const key = String(op.range ?? '').trim();
      const wholeColumns = /^\$?[A-Za-z]{1,3}(:\$?[A-Za-z]{1,3})?$/.test(key);
      const range = parseRangeKey(key, wholeColumns ? sheetBounds(sheet) : { rows: MAX_GRID_ROWS, cols: MAX_SHEET_COLS });
      if (!range) return fail('range krävs, t.ex. "A1:D1", "B2" eller "C:C" för en hel kolumn.');
      const style = op.style && typeof op.style === 'object' ? (op.style as Record<string, unknown>) : {};
      const borders = typeof op.borders === 'string' ? op.borders : '';
      if (!Object.keys(style).length && !borders) return fail('ange style (t.ex. {"bold": true, "format": "percent"}) eller borders.');
      let next = Object.keys(style).length ? styleRange(sheet, range, style, { wholeColumns }) : sheet;
      if (borders) {
        if (!['all', 'outer', 'top', 'bottom', 'none'].includes(borders)) return fail('borders ska vara all, outer, top, bottom eller none.');
        next = borderRange(next, range, borders as BorderMode);
      }
      return put(next, `formaterade ${key}${label}`);
    }
    case 'insert_rows':
    case 'append_rows': {
      const values = grid(op.values);
      const count = int(op.count) ?? values?.length ?? 1;
      if (count < 1 || count > 2000) return fail('count ska vara 1–2000.');
      let at: number;
      if (name === 'append_rows') {
        // Efter sista dataraden — men före en summarad, så att summan följer med.
        const span = sortableRows(sheet);
        at = span ? span.r2 + 1 : gridRowCount(sheet);
      } else {
        const r = rowAt(sheet, op.at, true);
        if (typeof r === 'string') return fail(r);
        at = r;
      }
      if (gridRowCount(sheet) + count > MAX_GRID_ROWS) return fail('bladet rymmer inte fler rader.');
      sheets = insertRows(sheets, si, at, count);
      if (values) {
        const writes: CellWrite[] = [];
        values.slice(0, count).forEach((row, i) => row.forEach((v, j) => writes.push(toWrite(at + i, j, v))));
        if (writes.length > MAX_CELLS_PER_OP) return fail(`för många celler i en ändring (max ${MAX_CELLS_PER_OP}).`);
        sheets = sheets.map((s, i) => (i === si ? setCells(s, writes) : s));
      }
      return { ok: true, sheets, summary: `la till ${count} ${count === 1 ? 'rad' : 'rader'} på rad ${at + 1}${label}` };
    }
    case 'delete_rows': {
      const r = rowAt(sheet, op.at, false);
      if (typeof r === 'string') return fail(r);
      const count = int(op.count) ?? 1;
      if (count < 1) return fail('count ska vara minst 1.');
      return { ok: true, sheets: deleteRows(sheets, si, r, count), summary: `tog bort ${count} ${count === 1 ? 'rad' : 'rader'} från rad ${r + 1}${label}` };
    }
    case 'insert_columns': {
      const c = colAt(sheet, op.at, true);
      if (typeof c === 'string') return fail(c);
      const labels = Array.isArray(op.labels) ? op.labels.map((x) => String(x ?? '')) : [];
      const count = int(op.count) ?? Math.max(1, labels.length);
      if (count < 1 || count > 30) return fail('count ska vara 1–30.');
      if (gridColCount(sheet) + count > MAX_SHEET_COLS) return fail(`bladet rymmer högst ${MAX_SHEET_COLS} kolumner.`);
      sheets = insertCols(sheets, si, c, count);
      if (labels.length) {
        sheets = sheets.map((s, i) => (i === si ? setCells(s, labels.slice(0, count).map((text, j) => ({ r: 0, c: c + j, value: text }))) : s));
      }
      return { ok: true, sheets, summary: `la till ${count} ${count === 1 ? 'kolumn' : 'kolumner'} vid ${colName(c)}${label}` };
    }
    case 'delete_columns': {
      const c = colAt(sheet, op.at, false);
      if (typeof c === 'string') return fail(c);
      const count = int(op.count) ?? 1;
      if (count < 1) return fail('count ska vara minst 1.');
      if (count >= gridColCount(sheet) && c === 0) return fail('bladet måste ha minst en kolumn.');
      return { ok: true, sheets: deleteCols(sheets, si, c, count), summary: `tog bort ${count} ${count === 1 ? 'kolumn' : 'kolumner'} från ${colName(c)}${label}` };
    }
    case 'sort_rows': {
      const c = colAt(sheet, op.column, false);
      if (typeof c === 'string') return fail(c.replace('at måste', 'column måste'));
      const calc = new SheetCalc(sheets);
      const desc = op.descending === true;
      return put(
        sortRows(sheet, c, desc, (r, col) => calc.value(si, r, col)),
        `sorterade på kolumn ${colName(c)} (${desc ? 'fallande' : 'stigande'})${label}`
      );
    }
    case 'rename_sheet': {
      const next = String(op.name ?? '').trim();
      if (!next) return fail('name krävs (bladets nya namn).');
      const renamed = renameSheet(sheets, si, next);
      return { ok: true, sheets: renamed, summary: `bytte namn på bladet till "${renamed[si].name}"` };
    }
  }
}

// ── Bladet som chatten läser det ──────────────────────────────────────────

export const MODEL_SHEET_ROW_CAP = 40;
const MODEL_RESULT_CAP = 80;
const MODEL_FORMAT_CAP = 40;

/**
 * Ett blad i den form chatten får läsa: kolumnerna med bokstav, ett fönster
 * av raderna (formler som text), vad formlerna i fönstret ger, formaten och
 * de formler som ger fel. `rowStart` är Excel-radnumret fönstret börjar på.
 */
export function sheetForModel(calc: SheetCalc, si: number, position: number, rowStart = 2): Record<string, unknown> {
  const sheet = calc.sheets[si];
  const first = Math.max(2, Math.floor(rowStart));
  const window = sheet.rows.slice(first - 2, first - 2 + MODEL_SHEET_ROW_CAP);
  const results: Record<string, string> = {};
  let n = 0;
  const note = (r: number, c: number, raw: unknown) => {
    if (n >= MODEL_RESULT_CAP || !isFormula(raw)) return;
    results[cellKey(r, c)] = calc.display(si, r, c);
    n += 1;
  };
  if (!hasHeader(sheet)) sheet.columns.forEach((col, c) => note(0, c, col.label));
  window.forEach((row, i) => row.forEach((v, c) => note(first - 1 + i, c, v)));
  const errors = calc.issues(40).filter((e: FormulaIssue) => e.sheet === sheet.name).slice(0, 12);
  return {
    position,
    name: sheet.name,
    ...(sheet.header === false ? { header: false } : {}),
    ...(sheet.freeze_columns ? { freeze_columns: sheet.freeze_columns } : {}),
    ...(sheet.kpis?.length ? { kpis: sheet.kpis } : {}),
    columns: sheet.columns.map((col, c) => ({
      letter: colName(c),
      label: col.label,
      ...(col.type ? { type: col.type } : {}),
      ...(col.style ? { style: col.style } : {})
    })),
    first_row: first,
    rows: window,
    rows_total: sheet.rows.length,
    ...(sheet.rows.length > first - 2 + window.length || first > 2 ? { rows_truncated: true } : {}),
    ...(sheet.formats?.length ? { formats: sheet.formats.slice(0, MODEL_FORMAT_CAP) } : {}),
    ...(n ? { formula_results: results } : {}),
    ...(errors.length ? { formula_errors: errors.map((e) => ({ cell: e.cell, error: e.error })) } : {})
  };
}

/** Formler som ger fel i ett kalkylblad (för verktygssvaret efter en ändring). */
export function sheetFormulaErrors(sheets: SheetSpec[] | undefined, limit = 12): FormulaIssue[] {
  if (!sheets?.length) return [];
  return new SheetCalc(sheets).issues(limit);
}
