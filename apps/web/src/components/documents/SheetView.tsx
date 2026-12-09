'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CellFormatKind, CellStyle, DocumentSpec, SheetSpec } from '@/lib/documents/types';
import {
  MAX_GRID_ROWS,
  MAX_SHEET_COLS,
  cellKey,
  colName,
  inRange,
  normalizeRange,
  parseRangeKey,
  rangeKey,
  type CellPos,
  type CellRange
} from '@/lib/sheets/a1';
import { SheetCalc } from '@/lib/sheets/calc';
import { canonicalFunction, functionInfo, suggestFunctions, type FunctionInfo } from '@/lib/sheets/function-names';
import { formulaRefs, isFormula, localizeFormula } from '@/lib/sheets/formula';
import { canPointAt, cellCss, editText, enclosingFunction, fitColumnWidth, functionPrefixAt, jumpToEdge, pasteTiles } from '@/lib/sheets/grid-ui';
import {
  DEFAULT_COL_WIDTH,
  autoDecimals,
  formatGeneral,
  gridColCount,
  gridRowCount,
  hasHeader,
  parseCellText,
  rawAt
} from '@/lib/sheets/model';
import {
  addSheet,
  autoSumFormula,
  borderRange,
  clearRange,
  columnTitle,
  deleteCols,
  deleteRows,
  duplicateSheet,
  fillRange,
  insertCols,
  insertRows,
  moveSheet,
  parseClipboardText,
  pasteCells,
  rangeToClipboardText,
  removeSheet,
  renameSheet,
  setCells,
  setColumnWidth,
  sortRows,
  sortableRows,
  styleRange,
  type BorderMode,
  type CellWrite
} from '@/lib/sheets/ops';
import { Icon } from '@/components/proto/Icon';
import { KpiRow } from './DocBlocks';
import { AppearanceBar } from './DeckView';
import { SheetToolbar, type ToolbarActions } from './sheet/SheetToolbar';
import { SheetTabs } from './sheet/SheetTabs';

// Kalkylblad i dokumentpanelen (§ 70): ett rutnät som i Excel. Celler markeras
// med mus och tangentbord, formler skrivs i cellen eller i formelfältet och
// räknas direkt, och det man ser är det som hamnar i Excel-filen (cell A1 här
// är cell A1 där). All logik som ändrar bladet ligger i lib/sheets (ren,
// enhetstestad) — den här filen ritar och tolkar tangenter och mus.

const ROW_H = 26;
const HEAD_H = 24;
const ROWHEAD_W = 46;
const OVERSCAN = 14;
const VIRTUAL_FROM = 160;
const MAX_PASTE_CELLS = 120_000;
const EMPTY_SHEETS: SheetSpec[] = [];

type SelKind = 'cells' | 'cols' | 'rows' | 'all';
interface Sel {
  a: CellPos;
  f: CellPos;
  kind: SelKind;
}
interface Edit {
  r: number;
  c: number;
  text: string;
  /** Var man skriver: i cellen eller i formelfältet. */
  via: 'cell' | 'bar';
  /** 'enter' = började skriva (pilarna flyttar markeringen), 'edit' = F2/dubbelklick (pilarna flyttar markören). */
  mode: 'enter' | 'edit';
}
interface Clip {
  si: number;
  range: CellRange;
  text: string;
  cells: Array<Array<string | number>>;
  styles: Array<Array<CellStyle | undefined>>;
  cut: boolean;
}
type Drag =
  | { mode: 'select' | 'cols' | 'rows' }
  | { mode: 'fill'; source: CellRange }
  | { mode: 'resize'; c: number; startX: number; startW: number }
  | { mode: 'point'; start: CellPos; at: number; len: number };

interface Menu {
  x: number;
  y: number;
}

const START: Sel = { a: { r: 0, c: 0 }, f: { r: 0, c: 0 }, kind: 'cells' };

/** Tal i statusraden: tusental grupperade, högst två decimaler. */
function sv(n: number): string {
  const [int, dec] = formatGeneral(Math.round(n * 100) / 100).split(',');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')}${dec ? `,${dec}` : ''}`;
}

export function SheetView({
  spec,
  onChange,
  epoch = 0
}: {
  spec: DocumentSpec;
  onChange?: (next: DocumentSpec, opts?: { discrete?: boolean }) => void;
  /** Ökar när dokumentet byts utifrån (ångra, ny version) — pågående redigering avbryts. */
  epoch?: number;
}) {
  const sheets = spec.sheets ?? EMPTY_SHEETS;
  const [tab, setTab] = useState(0);
  const si = Math.max(0, Math.min(tab, sheets.length - 1));
  const sheet = sheets[si];
  const editable = !!onChange;
  const calc = useMemo(() => new SheetCalc(sheets), [sheets]);

  const [sel, setSel] = useState<Sel>(START);
  const [edit, setEditState] = useState<Edit | null>(null);
  const [caret, setCaret] = useState(0);
  const [clip, setClip] = useState<Clip | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [notice, setNotice] = useState('');
  const [filterOn, setFilterOn] = useState(false);
  const [filters, setFilters] = useState<Record<number, string[]>>({});
  const [filterMenu, setFilterMenu] = useState<{ c: number; left: number; top: number } | null>(null);
  const [fillTarget, setFillTarget] = useState<CellRange | null>(null);
  const [resizing, setResizing] = useState<{ c: number; w: number } | null>(null);
  const [win, setWin] = useState({ start: 0, height: 640 });
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  const cellInput = useRef<HTMLInputElement>(null);
  const barInput = useRef<HTMLInputElement>(null);
  const editRef = useRef<Edit | null>(null);
  const drag = useRef<Drag | null>(null);
  const pointRef = useRef<{ at: number; len: number } | null>(null);
  /** Var markören ska stå när texten vi själva satte har ritats (en referens eller funktion som fogats in). */
  const caretAfterRender = useRef<number | null>(null);

  const setEdit = (next: Edit | null) => {
    editRef.current = next;
    if (!next) pointRef.current = null;
    setEditState(next);
  };

  // Direkt efter att React ritat om: ställ markören efter det infogade. (Inte
  // i en senare bildruta — då hinner nästa tangent komma emellan.)
  useLayoutEffect(() => {
    const at = caretAfterRender.current;
    if (at === null) return;
    caretAfterRender.current = null;
    const input = editRef.current?.via === 'bar' ? barInput.current : cellInput.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(at, at);
  });

  // Dokumentet byttes utifrån: avbryt redigering, behåll markeringen inom bladet.
  useEffect(() => {
    setEdit(null);
    setFillTarget(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const header = sheet ? hasHeader(sheet) : false;
  const usedRows = sheet ? gridRowCount(sheet) : 1;
  const usedCols = sheet ? gridColCount(sheet) : 1;
  const range = normalizeRange(sel.a, sel.f);
  const viewRows = Math.min(MAX_GRID_ROWS, Math.max(usedRows + 20, 40, sel.kind === 'cells' || sel.kind === 'rows' ? range.r2 + 2 : 0));
  const viewCols = Math.min(MAX_SHEET_COLS, Math.max(usedCols + 3, 10, sel.kind === 'cells' || sel.kind === 'cols' ? range.c2 + 2 : 0));
  const freeze = Math.min(sheet?.freeze_columns ?? 0, viewCols);

  const widths = useMemo(() => {
    const out: number[] = [];
    for (let c = 0; c < viewCols; c++) out.push(resizing?.c === c ? resizing.w : (sheet?.columns[c]?.width ?? DEFAULT_COL_WIDTH));
    return out;
  }, [sheet, viewCols, resizing]);
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = ROWHEAD_W;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    return out;
  }, [widths]);

  // Raderna som visas: alla, eller de som klarar filtren (summarader står alltid kvar).
  const activeFilters = filterOn && header ? Object.keys(filters).map(Number) : [];
  const filterKey = activeFilters.map((c) => `${c}:${filters[c].join('\u0001')}`).join('\u0002');
  const rowList = useMemo(() => {
    const list: number[] = [];
    if (!sheet) return list;
    const span = activeFilters.length ? sortableRows(sheet) : null;
    const allowed = activeFilters.map((c) => ({ c, set: new Set(filters[c]) }));
    for (let r = header ? 1 : 0; r < viewRows; r++) {
      if (span && r >= span.r1 && r <= span.r2 && !allowed.every((f) => f.set.has(calc.display(si, r, f.c)))) continue;
      list.push(r);
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, viewRows, header, filterKey, calc, si]);
  const rowIndex = useMemo(() => {
    const map = new Map<number, number>();
    rowList.forEach((r, i) => map.set(r, i));
    return map;
  }, [rowList]);

  const virtual = rowList.length > VIRTUAL_FROM;
  const count = Math.ceil(win.height / ROW_H) + OVERSCAN * 2;
  const first = virtual ? Math.min(win.start, Math.max(0, rowList.length - count)) : 0;
  const last = virtual ? Math.min(rowList.length, first + count) : rowList.length;
  const shownRows = rowList.slice(first, last);

  // ── Ändringar ───────────────────────────────────────────────────────────

  const commitSheets = (next: SheetSpec[]) => {
    if (next === sheets) return;
    onChange?.({ ...spec, sheets: next }, { discrete: true });
  };
  const commitSheet = (next: SheetSpec) => {
    if (!sheet || next === sheet) return;
    commitSheets(sheets.map((s, i) => (i === si ? next : s)));
  };

  /** Det markerade, klippt till bladets använda yta (för kopiering, statistik, rensning). */
  const usedRange = (): CellRange => ({
    r1: range.r1,
    c1: range.c1,
    r2: Math.max(range.r1, Math.min(range.r2, usedRows - 1)),
    c2: Math.max(range.c1, Math.min(range.c2, usedCols - 1))
  });
  const wholeColumns = sel.kind === 'cols' || sel.kind === 'all';

  const focusGrid = () => scroller.current?.focus({ preventScroll: true });

  const select = (a: CellPos, f: CellPos = a, kind: SelKind = 'cells') => setSel({ a, f, kind });

  // ── Redigering ──────────────────────────────────────────────────────────

  const startEdit = (pos: CellPos, initial: string | null, mode: Edit['mode'], via: Edit['via'] = 'cell') => {
    if (!editable || !sheet) return;
    const text = initial ?? editText(rawAt(sheet, pos.r, pos.c), calc.format(si, pos.r, pos.c));
    setEdit({ r: pos.r, c: pos.c, text, via, mode });
    setCaret(text.length);
  };

  const commitEdit = (move?: { dr: number; dc: number }): void => {
    const e = editRef.current;
    if (!e || !sheet) return;
    setEdit(null);
    const before = rawAt(sheet, e.r, e.c);
    const parsed = parseCellText(e.text);
    // Rubrikraden är alltid text ("2024" ska stå kvar som rubrik, inte bli ett tal).
    const isHead = e.r === 0 && header;
    const write: CellWrite = isHead
      ? { r: e.r, c: e.c, value: typeof parsed.value === 'number' ? e.text.trim() : parsed.value }
      : { r: e.r, c: e.c, value: parsed.value, ...(parsed.hint ? { hint: parsed.hint } : {}) };
    if (write.value !== before) {
      commitSheet(setCells(sheet, [write]));
      // Som i Excel: markeringen runt det kopierade släcks när man skriver något nytt.
      if (clip && !clip.cut) setClip(null);
    }
    if (move) moveSel(move.dr, move.dc, false, false, { r: e.r, c: e.c });
    focusGrid();
  };

  const cancelEdit = () => {
    setEdit(null);
    focusGrid();
  };

  // ── Förflyttning ────────────────────────────────────────────────────────

  const stepRow = (r: number, dr: number): number => {
    if (!dr) return r;
    if (!activeFilters.length) return Math.max(0, Math.min(MAX_GRID_ROWS - 1, r + dr));
    const visible = header ? [0, ...rowList] : rowList;
    const i = visible.indexOf(r);
    if (i < 0) return r;
    return visible[Math.max(0, Math.min(visible.length - 1, i + dr))];
  };

  const moveSel = (dr: number, dc: number, extend: boolean, jump: boolean, from?: CellPos) => {
    if (!sheet) return;
    const origin = from ?? (extend ? sel.f : sel.a);
    let target: CellPos;
    if (jump) {
      target = jumpToEdge((r, c) => rawAt(sheet, r, c) !== '', origin, Math.sign(dr), Math.sign(dc), { rows: Math.max(usedRows, origin.r + 1), cols: Math.max(usedCols, origin.c + 1) });
    } else {
      target = { r: stepRow(origin.r, dr), c: Math.max(0, Math.min(MAX_SHEET_COLS - 1, origin.c + dc)) };
    }
    if (extend) setSel({ a: sel.a, f: target, kind: 'cells' });
    else select(target);
  };

  const ensureVisible = (r: number, c: number) => {
    const el = scroller.current;
    if (!el) return;
    const stickyTop = HEAD_H + (header ? ROW_H : 0);
    if (header && r === 0) {
      // Rubrikraden är låst överst — gå till bladets början.
      el.scrollTop = 0;
    } else {
      const i = rowIndex.get(r);
      if (i !== undefined) {
        const y = i * ROW_H;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + ROW_H > el.scrollTop + el.clientHeight - stickyTop) el.scrollTop = y + ROW_H - (el.clientHeight - stickyTop) + 2;
      }
    }
    if (c >= freeze && c < lefts.length) {
      const stickyLeft = freeze ? lefts[freeze - 1] + widths[freeze - 1] : ROWHEAD_W;
      const x = lefts[c];
      if (x < el.scrollLeft + stickyLeft) el.scrollLeft = x - stickyLeft;
      else if (x + widths[c] > el.scrollLeft + el.clientWidth) el.scrollLeft = x + widths[c] - el.clientWidth + 2;
    }
  };

  useLayoutEffect(() => {
    if (sel.kind === 'cells') ensureVisible(sel.f.r, sel.f.c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel.f.r, sel.f.c, sel.kind]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setWin((w) => (Math.abs(w.height - el.clientHeight) > 4 ? { ...w, height: el.clientHeight } : w));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const start = Math.max(0, Math.floor(el.scrollTop / ROW_H / 6) * 6 - OVERSCAN);
    setWin((w) => (w.start === start ? w : { ...w, start }));
  };

  // ── Format och struktur ─────────────────────────────────────────────────

  const activeStyle = (sheet ? calc.style(si, sel.a.r, sel.a.c) : undefined) ?? {};
  const activeFormat = sheet ? calc.format(si, sel.a.r, sel.a.c) : { format: 'general' as CellFormatKind };

  const applyStyle = (patch: Record<string, unknown>) => {
    if (!sheet) return;
    commitSheet(styleRange(sheet, wholeColumns ? range : usedOrSelected(), patch, { wholeColumns }));
  };
  /** Formatering gäller hela det markerade — även tomma celler man tänker fylla i. */
  const usedOrSelected = (): CellRange => (sel.kind === 'rows' ? { ...range, c2: Math.max(range.c1, usedCols - 1) } : range);

  const rowSpan = (): { at: number; count: number } => {
    const at = Math.max(range.r1, 0);
    return { at, count: Math.min(range.r2, usedRows - 1 + 200) - at + 1 };
  };

  const actions: ToolbarActions = {
    toggle: (key) => applyStyle({ [key]: activeStyle[key] ? null : true }),
    align: (value) => applyStyle({ align: activeStyle.align === value ? null : value }),
    color: (key, hex) => applyStyle({ [key]: hex }),
    format: (value) => {
      applyStyle({ format: value, decimals: null });
      focusGrid();
    },
    decimals: (delta) => {
      if (!sheet) return;
      const v = calc.value(si, sel.a.r, sel.a.c);
      const kind = activeFormat.format === 'general' || activeFormat.format === 'text' || activeFormat.format === 'date' ? 'number' : activeFormat.format;
      const current = activeFormat.decimals ?? (typeof v === 'number' ? (activeFormat.format === 'general' ? (Number.isInteger(v) ? 0 : 2) : autoDecimals(kind, v)) : 0);
      applyStyle({ decimals: Math.max(0, Math.min(6, current + delta)) });
    },
    borders: (mode: BorderMode) => sheet && commitSheet(borderRange(sheet, usedOrSelected(), mode)),
    insert: (what) => {
      if (!sheet) return;
      if (what === 'row-above' || what === 'row-below') {
        const n = range.r2 - range.r1 + 1;
        // Ovanför rubrikraden infogas inget — då hamnar raden direkt under den.
        const at = what === 'row-above' ? Math.max(range.r1, header ? 1 : 0) : range.r2 + 1;
        commitSheets(insertRows(sheets, si, Math.min(at, usedRows), Math.min(n, 500)));
      } else {
        const n = range.c2 - range.c1 + 1;
        const at = what === 'col-left' ? range.c1 : range.c2 + 1;
        if (usedCols + n > MAX_SHEET_COLS) return setNotice(`Bladet rymmer högst ${MAX_SHEET_COLS} kolumner.`);
        commitSheets(insertCols(sheets, si, Math.min(at, usedCols), n));
      }
    },
    remove: (what) => {
      if (!sheet) return;
      if (what === 'rows') {
        const at = Math.max(range.r1, header ? 1 : 0);
        const n = Math.min(range.r2, usedRows - 1) - at + 1;
        if (n < 1) return setNotice(header && range.r1 === 0 ? 'Rubrikraden tas inte bort — stäng av Rubrikrad om rad 1 ska vara en vanlig rad.' : 'Raderna är redan tomma.');
        commitSheets(deleteRows(sheets, si, at, n));
        select({ r: Math.min(at, Math.max(0, usedRows - n - 1)), c: sel.a.c });
      } else {
        const n = Math.min(range.c2, usedCols - 1) - range.c1 + 1;
        if (n < 1) return setNotice('Kolumnerna är redan tomma.');
        commitSheets(deleteCols(sheets, si, range.c1, n));
        select({ r: sel.a.r, c: Math.min(range.c1, Math.max(0, usedCols - n - 1)) });
      }
    },
    clear: (what) => sheet && commitSheet(clearRange(sheet, usedRange(), what)),
    sort: (desc) => {
      if (!sheet) return;
      // Sorterar tabellen som den aktiva cellen står i (till närmaste tomma rad eller summarad).
      const span = sortableRows(sheet, Math.max(sel.a.r, header ? 1 : 0)) ?? sortableRows(sheet);
      if (!span) return setNotice('Det finns inga rader att sortera här.');
      const next = sortRows(sheet, sel.a.c, desc, (r, c) => calc.value(si, r, c), span);
      if (next === sheet) setNotice('Raderna står redan i den ordningen.');
      else commitSheet(next);
    },
    autoSum: () => {
      if (!sheet) return;
      const f = autoSumFormula(sheet, sel.a, (r, c) => calc.kind(si, r, c) === 'number');
      if (!f) return setNotice('Inga tal ovanför eller till vänster om cellen att summera.');
      startEdit(sel.a, localizeFormula(f), 'edit');
    },
    toggleHeader: () => {
      if (!sheet) return;
      const { header: _h, ...rest } = sheet;
      void _h;
      commitSheet(header ? { ...rest, header: false } : rest);
    },
    toggleFreeze: () => {
      if (!sheet) return;
      const { freeze_columns: _f, ...rest } = sheet;
      void _f;
      commitSheet(freeze ? rest : { ...rest, freeze_columns: 1 });
    },
    toggleFilter: () => {
      setFilterOn((v) => !v);
      setFilters({});
      setFilterMenu(null);
    }
  };
  void rowSpan;

  // ── Urklipp ─────────────────────────────────────────────────────────────

  const copySelection = (cut: boolean): string => {
    if (!sheet) return '';
    const r = usedRange();
    const cells: Array<Array<string | number>> = [];
    const styles: Array<Array<CellStyle | undefined>> = [];
    const map = calc.styles(si);
    for (let row = r.r1; row <= r.r2; row++) {
      const line: Array<string | number> = [];
      const sline: Array<CellStyle | undefined> = [];
      for (let c = r.c1; c <= r.c2; c++) {
        line.push(rawAt(sheet, row, c));
        sline.push(map.get(row * 128 + c));
      }
      cells.push(line);
      styles.push(sline);
    }
    const text = rangeToClipboardText((row, c) => calc.display(si, row, c), r);
    setClip({ si, range: r, text, cells, styles, cut });
    return text;
  };

  const pasteText = (text: string) => {
    if (!sheet || !editable) return;
    const internal = clip && clip.text === text ? clip : null;
    const grid: Array<Array<string | number>> = internal ? internal.cells : [];
    const writes: CellWrite[] = [];
    if (!internal) {
      const rows = parseClipboardText(text);
      if (!rows.length) return;
      rows.forEach((row) => grid.push(row.map((t) => t)));
    }
    const rows = grid.length;
    const cols = Math.max(...grid.map((g) => g.length), 1);
    const tiles = pasteTiles(range, rows, cols);
    if (rows * cols * tiles.rows * tiles.cols > MAX_PASTE_CELLS) return setNotice('Urklippet är för stort att klistra in på en gång.');
    let next = sheet;
    if (internal) {
      for (let tr = 0; tr < tiles.rows; tr++) {
        for (let tc = 0; tc < tiles.cols; tc++) {
          next = pasteCells(next, { r: range.r1 + tr * rows, c: range.c1 + tc * cols }, internal.cells, {
            styles: internal.styles,
            from: internal.si === si ? { r: internal.range.r1, c: internal.range.c1 } : undefined
          });
        }
      }
      if (internal.cut && internal.si === si) {
        // Klipp ut: källan töms — utom där det inklistrade hamnade.
        const src = internal.range;
        const dst = { r1: range.r1, c1: range.c1, r2: range.r1 + rows - 1, c2: range.c1 + cols - 1 };
        const clear: CellWrite[] = [];
        for (let r = src.r1; r <= src.r2; r++) {
          for (let c = src.c1; c <= src.c2; c++) {
            if (!inRange(dst, r, c)) clear.push({ r, c, value: '' });
          }
        }
        next = setCells(next, clear);
        setClip(null);
      }
    } else {
      for (let tr = 0; tr < tiles.rows; tr++) {
        for (let tc = 0; tc < tiles.cols; tc++) {
          grid.forEach((row, i) =>
            row.forEach((t, j) => {
              const r = range.r1 + tr * rows + i;
              const c = range.c1 + tc * cols + j;
              const parsed = parseCellText(String(t));
              const isHead = r === 0 && header;
              writes.push(
                isHead
                  ? { r, c, value: typeof parsed.value === 'number' ? String(t).trim() : parsed.value }
                  : { r, c, value: parsed.value, ...(parsed.hint ? { hint: parsed.hint } : {}) }
              );
            })
          );
        }
      }
      next = setCells(next, writes);
    }
    commitSheet(next);
    select({ r: range.r1, c: range.c1 }, { r: Math.min(MAX_GRID_ROWS - 1, range.r1 + rows * tiles.rows - 1), c: Math.min(MAX_SHEET_COLS - 1, range.c1 + cols * tiles.cols - 1) });
  };

  // ── Tangentbord ─────────────────────────────────────────────────────────

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (editRef.current || !sheet) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key;
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[key]) {
      e.preventDefault();
      moveSel(arrows[key][0], arrows[key][1], e.shiftKey, mod);
      return;
    }
    if (key === 'Tab') {
      e.preventDefault();
      moveSel(0, e.shiftKey ? -1 : 1, false, false);
      return;
    }
    if (key === 'Enter') {
      e.preventDefault();
      moveSel(e.shiftKey ? -1 : 1, 0, false, false);
      return;
    }
    if (key === 'Home') {
      e.preventDefault();
      select(mod ? { r: 0, c: 0 } : { r: sel.a.r, c: 0 });
      return;
    }
    if (key === 'End' && mod) {
      e.preventDefault();
      select({ r: Math.max(0, usedRows - 1), c: Math.max(0, usedCols - 1) });
      return;
    }
    if (key === 'PageDown' || key === 'PageUp') {
      e.preventDefault();
      const page = Math.max(1, Math.floor(win.height / ROW_H) - 2);
      moveSel(key === 'PageDown' ? page : -page, 0, e.shiftKey, false);
      return;
    }
    if (key === 'Escape') {
      setClip(null);
      setMenu(null);
      return;
    }
    if (!editable) {
      if (mod && key.toLowerCase() === 'a') {
        e.preventDefault();
        setSel({ a: { r: 0, c: 0 }, f: { r: MAX_GRID_ROWS - 1, c: MAX_SHEET_COLS - 1 }, kind: 'all' });
      }
      return;
    }
    if (key === 'F2') {
      e.preventDefault();
      startEdit(sel.a, null, 'edit');
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      commitSheet(clearRange(sheet, usedRange(), 'values'));
      return;
    }
    if (mod) {
      const k = key.toLowerCase();
      if (k === 'a') {
        e.preventDefault();
        setSel({ a: { r: 0, c: 0 }, f: { r: MAX_GRID_ROWS - 1, c: MAX_SHEET_COLS - 1 }, kind: 'all' });
      } else if (k === 'b' || k === 'i' || k === 'u') {
        e.preventDefault();
        actions.toggle(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline');
      } else if ((k === 'd' || k === 'r') && (k === 'd' ? range.r2 > range.r1 : range.c2 > range.c1)) {
        // Ctrl+D fyller nedåt från översta raden, Ctrl+R åt höger från första kolumnen.
        e.preventDefault();
        const r = usedOrSelected();
        commitSheet(fillRange(sheet, k === 'd' ? { ...r, r2: r.r1 } : { ...r, c2: r.c1 }, r));
      }
      return;
    }
    if (key.length === 1 && !e.altKey) {
      // Ett tecken börjar skriva i cellen (och ersätter det som stod där).
      e.preventDefault();
      startEdit(sel.a, key, 'enter');
    }
  };

  const acceptSuggestion = (f: FunctionInfo) => {
    const e = editRef.current;
    if (!e) return;
    const pos = (e.via === 'bar' ? barInput.current : cellInput.current)?.selectionStart ?? e.text.length;
    const prefix = functionPrefixAt(e.text.slice(0, pos));
    const text = `${e.text.slice(0, pos - prefix.length)}${f.sv}(${e.text.slice(pos)}`;
    const at = pos - prefix.length + f.sv.length + 1;
    caretAfterRender.current = at;
    setEdit({ ...e, text });
    setCaret(at);
  };

  const editBefore = edit ? edit.text.slice(0, Math.min(caret, edit.text.length)) : '';
  const prefix = edit ? functionPrefixAt(editBefore) : '';
  const suggestions = prefix ? suggestFunctions(prefix) : [];
  const inFunction = edit && !suggestions.length ? enclosingFunction(editBefore) : '';
  const fnInfo = inFunction ? functionInfo(canonicalFunction(inFunction) ?? '') : undefined;

  const onEditKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const cur = editRef.current;
    if (!cur) return;
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit(cur.via === 'bar' ? undefined : { dr: e.shiftKey ? -1 : 1, dc: 0 });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (suggestions.length) acceptSuggestion(suggestions[0]);
      else commitEdit({ dr: 0, dc: e.shiftKey ? -1 : 1 });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    } else if (cur.via === 'cell' && cur.mode === 'enter' && !cur.text.startsWith('=')) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        commitEdit({ dr: e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0, dc: e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0 });
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      commitEdit({ dr: e.key === 'ArrowUp' ? -1 : 1, dc: 0 });
    }
  };

  const onEditChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const cur = editRef.current;
    if (!cur) return;
    pointRef.current = null;
    setEdit({ ...cur, text: e.target.value });
    setCaret(e.target.selectionStart ?? e.target.value.length);
  };

  // ── Peka ut celler i en formel ──────────────────────────────────────────

  const tryPoint = (cell: CellPos): boolean => {
    const cur = editRef.current;
    if (!cur) return false;
    const input = cur.via === 'bar' ? barInput.current : cellInput.current;
    if (!input) return false;
    const pos = input.selectionStart ?? cur.text.length;
    const pending = pointRef.current;
    const replacing = pending && pos === pending.at + pending.len;
    const at = replacing ? pending.at : pos;
    if (!canPointAt(cur.text.slice(0, at))) return false;
    const ref = cellKey(cell.r, cell.c);
    const text = cur.text.slice(0, at) + ref + cur.text.slice(replacing ? pending.at + pending.len : (input.selectionEnd ?? pos));
    pointRef.current = { at, len: ref.length };
    editRef.current = { ...cur, text };
    setEditState(editRef.current);
    setCaret(at + ref.length);
    drag.current = { mode: 'point', start: cell, at, len: ref.length };
    caretAfterRender.current = at + ref.length;
    return true;
  };

  const extendPoint = (cell: CellPos) => {
    const d = drag.current;
    const cur = editRef.current;
    if (!d || d.mode !== 'point' || !cur) return;
    const ref = rangeKey(normalizeRange(d.start, cell));
    const text = cur.text.slice(0, d.at) + ref + cur.text.slice(d.at + d.len);
    d.len = ref.length;
    pointRef.current = { at: d.at, len: ref.length };
    editRef.current = { ...cur, text };
    setEditState(editRef.current);
    setCaret(d.at + ref.length);
    caretAfterRender.current = d.at + ref.length;
  };

  // ── Mus ─────────────────────────────────────────────────────────────────

  const cellOf = (target: EventTarget | null): CellPos | null => {
    const td = (target as HTMLElement | null)?.closest?.('[data-r]') as HTMLElement | null;
    if (!td) return null;
    return { r: Number(td.dataset.r), c: Number(td.dataset.c) };
  };

  const fillRangeFor = (source: CellRange, cell: CellPos): CellRange => {
    const dv = cell.r > source.r2 ? cell.r - source.r2 : cell.r < source.r1 ? source.r1 - cell.r : 0;
    const dh = cell.c > source.c2 ? cell.c - source.c2 : cell.c < source.c1 ? source.c1 - cell.c : 0;
    if (!dv && !dh) return source;
    if (dv >= dh) return { ...source, r1: Math.min(source.r1, cell.r), r2: Math.max(source.r2, cell.r) };
    return { ...source, c1: Math.min(source.c1, cell.c), c2: Math.max(source.c2, cell.c) };
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (!sheet) return;
    const t = e.target as HTMLElement;
    setMenu(null);
    setFilterMenu(null);
    if (t.closest('[data-filter]')) return;
    const resize = t.closest('[data-resize]') as HTMLElement | null;
    if (resize && editable) {
      e.preventDefault();
      const c = Number(resize.dataset.resize);
      drag.current = { mode: 'resize', c, startX: e.clientX, startW: widths[c] };
      return;
    }
    if (t.closest('[data-fill]') && editable) {
      e.preventDefault();
      if (editRef.current) commitEdit();
      drag.current = { mode: 'fill', source: usedOrSelected() };
      return;
    }
    const colHead = t.closest('[data-colhead]') as HTMLElement | null;
    if (colHead) {
      if (editRef.current) commitEdit();
      const c = Number(colHead.dataset.colhead);
      if (e.button === 2 && sel.kind === 'cols' && c >= range.c1 && c <= range.c2) return;
      setSel({ a: { r: 0, c: e.shiftKey ? sel.a.c : c }, f: { r: MAX_GRID_ROWS - 1, c }, kind: 'cols' });
      drag.current = { mode: 'cols' };
      focusGrid();
      return;
    }
    const rowHead = t.closest('[data-rowhead]') as HTMLElement | null;
    if (rowHead) {
      if (editRef.current) commitEdit();
      const r = Number(rowHead.dataset.rowhead);
      if (e.button === 2 && sel.kind === 'rows' && r >= range.r1 && r <= range.r2) return;
      setSel({ a: { r: e.shiftKey ? sel.a.r : r, c: 0 }, f: { r, c: MAX_SHEET_COLS - 1 }, kind: 'rows' });
      drag.current = { mode: 'rows' };
      focusGrid();
      return;
    }
    if (t.closest('[data-corner]')) {
      if (editRef.current) commitEdit();
      setSel({ a: { r: 0, c: 0 }, f: { r: MAX_GRID_ROWS - 1, c: MAX_SHEET_COLS - 1 }, kind: 'all' });
      focusGrid();
      return;
    }
    const cell = cellOf(t);
    if (!cell) return;
    if (t.tagName === 'INPUT') return;
    if (e.button === 2) {
      if (!inRange(range, cell.r, cell.c)) select(cell);
      return;
    }
    if (editRef.current) {
      if (cell.r === editRef.current.r && cell.c === editRef.current.c) return;
      if (tryPoint(cell)) {
        e.preventDefault();
        return;
      }
      commitEdit();
    }
    if (e.shiftKey) setSel({ a: sel.a, f: cell, kind: 'cells' });
    else select(cell);
    drag.current = { mode: 'select' };
    focusGrid();
    e.preventDefault();
  };

  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current;
    if (!d || d.mode === 'resize') return;
    const t = e.target as HTMLElement;
    if (d.mode === 'cols') {
      const h = t.closest('[data-colhead],[data-c]') as HTMLElement | null;
      const c = h ? Number(h.dataset.colhead ?? h.dataset.c) : NaN;
      if (Number.isFinite(c) && c !== sel.f.c) setSel((s) => ({ ...s, f: { ...s.f, c } }));
      return;
    }
    if (d.mode === 'rows') {
      const h = t.closest('[data-rowhead],[data-r]') as HTMLElement | null;
      const r = h ? Number(h.dataset.rowhead ?? h.dataset.r) : NaN;
      if (Number.isFinite(r) && r !== sel.f.r) setSel((s) => ({ ...s, f: { ...s.f, r } }));
      return;
    }
    const cell = cellOf(t);
    if (!cell) return;
    if (d.mode === 'select') {
      if (cell.r !== sel.f.r || cell.c !== sel.f.c) setSel((s) => ({ a: s.a, f: cell, kind: 'cells' }));
    } else if (d.mode === 'fill') {
      setFillTarget(fillRangeFor(d.source, cell));
    } else if (d.mode === 'point') {
      extendPoint(cell);
    }
  };

  // Släpp (var som helst på sidan) avslutar dragningen.
  const live = useRef({ sheet, fillTarget, commitSheet, select });
  live.current = { sheet, fillTarget, commitSheet, select };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = drag.current;
      if (d?.mode !== 'resize') return;
      setResizing({ c: d.c, w: Math.max(40, Math.min(600, d.startW + e.clientX - d.startX)) });
    };
    const onUp = (e: MouseEvent) => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      const cur = live.current;
      if (d.mode === 'resize' && cur.sheet) {
        const w = Math.max(40, Math.min(600, d.startW + e.clientX - d.startX));
        setResizing(null);
        if (w !== d.startW) cur.commitSheet(setColumnWidth(cur.sheet, d.c, w));
      } else if (d.mode === 'fill' && cur.sheet) {
        const target = cur.fillTarget;
        setFillTarget(null);
        if (target && rangeKey(target) !== rangeKey(d.source)) {
          cur.commitSheet(fillRange(cur.sheet, d.source, target));
          cur.select({ r: target.r1, c: target.c1 }, { r: target.r2, c: target.c2 });
        }
      } else if (d.mode === 'point') {
        const input = editRef.current?.via === 'bar' ? barInput.current : cellInput.current;
        input?.focus();
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const onDoubleClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const resize = t.closest('[data-resize]') as HTMLElement | null;
    if (resize && sheet && editable) {
      // Dubbelklick på kolumnkanten: bredden anpassas efter innehållet.
      const c = Number(resize.dataset.resize);
      const lengths: number[] = [];
      for (let r = 0; r < Math.min(usedRows, 2000); r++) lengths.push(calc.display(si, r, c).length);
      commitSheet(setColumnWidth(sheet, c, fitColumnWidth(lengths)));
      return;
    }
    const cell = cellOf(t);
    if (cell && !editRef.current) startEdit(cell, null, 'edit');
  };

  const onContextMenu = (e: React.MouseEvent) => {
    if (!editable || (e.target as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 330) });
  };

  // ── Filter ──────────────────────────────────────────────────────────────

  const filterValues = (c: number): string[] => {
    if (!sheet) return [];
    const span = sortableRows(sheet);
    if (!span) return [];
    const seen = new Set<string>();
    for (let r = span.r1; r <= span.r2 && seen.size < 400; r++) seen.add(calc.display(si, r, c));
    return Array.from(seen).sort((a, b) => a.localeCompare(b, 'sv', { numeric: true }));
  };

  // ── Rendering ───────────────────────────────────────────────────────────

  if (!sheet) return null;

  const refCells = (() => {
    if (!edit || !edit.text.startsWith('=')) return null;
    const ranges: CellRange[] = [];
    for (const ref of formulaRefs(edit.text)) {
      if (ref.sheet && ref.sheet.toLowerCase() !== sheet.name.toLowerCase()) continue;
      const e2 = ref.b ?? ref.a;
      ranges.push({
        r1: ref.a.r === null ? 0 : Math.min(ref.a.r, e2.r ?? ref.a.r),
        c1: ref.a.c === null ? 0 : Math.min(ref.a.c, e2.c ?? ref.a.c),
        r2: ref.a.r === null || e2.r === null ? MAX_GRID_ROWS : Math.max(ref.a.r, e2.r),
        c2: ref.a.c === null || e2.c === null ? MAX_SHEET_COLS : Math.max(ref.a.c, e2.c)
      });
    }
    return ranges.length ? ranges : null;
  })();

  const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
  const fillCorner = !edit && editable ? { r: Math.min(range.r2, viewRows - 1), c: Math.min(range.c2, viewCols - 1) } : null;
  const clipHere = clip && clip.si === si ? clip.range : null;

  const renderCell = (r: number, c: number) => {
    const style = calc.style(si, r, c);
    // Rubrikstilen följer bladets kolumner — tomma celler till höger hör inte till tabellen.
    const isHead = header && r === 0 && c < usedCols;
    const kind = calc.kind(si, r, c);
    const isActive = sel.a.r === r && sel.a.c === c;
    const selected = inRange(range, r, c);
    const editingHere = edit && edit.r === r && edit.c === c;
    const css: React.CSSProperties = cellCss(style);
    if (!style?.align && !isHead) {
      if (kind === 'number') css.textAlign = 'right';
      else if (kind === 'bool' || kind === 'error') css.textAlign = 'center';
    }
    if (c < freeze) {
      css.position = 'sticky';
      css.left = lefts[c];
      css.zIndex = isHead ? 5 : 2;
    }
    const shadows: string[] = [];
    if (style?.border?.includes('t')) shadows.push('inset 0 1px 0 0 #121212');
    if (style?.border?.includes('l')) shadows.push('inset 1px 0 0 0 #121212');
    if (selected && multi) {
      const col = 'var(--mx-xl-sel)';
      if (r === range.r1) shadows.push(`inset 0 1px 0 0 ${col}`);
      if (r === Math.min(range.r2, viewRows - 1)) shadows.push(`inset 0 -1px 0 0 ${col}`);
      if (c === range.c1) shadows.push(`inset 1px 0 0 0 ${col}`);
      if (c === Math.min(range.c2, viewCols - 1)) shadows.push(`inset -1px 0 0 0 ${col}`);
    }
    if (isActive) shadows.push('inset 0 0 0 2px var(--mx-xl-sel)');
    if (shadows.length) css.boxShadow = shadows.join(', ');
    const text = editingHere ? edit.text : calc.display(si, r, c);
    return (
      <td
        key={c}
        data-r={r}
        data-c={c}
        className="mx-xl-cell"
        data-head={isHead ? 'true' : undefined}
        data-sel={selected && !isActive ? 'true' : undefined}
        data-num={kind === 'number' ? 'true' : undefined}
        data-err={kind === 'error' ? 'true' : undefined}
        data-editing={editingHere && edit.via === 'cell' ? 'true' : undefined}
        data-ref={refCells && !editingHere && refCells.some((x) => inRange(x, r, c)) ? 'true' : undefined}
        data-clip={clipHere && inRange(clipHere, r, c) ? 'true' : undefined}
        data-fillto={fillTarget && inRange(fillTarget, r, c) && !selected ? 'true' : undefined}
        style={css}
        title={kind === 'error' ? 'Formeln ger ett fel — kontrollera referenser och argument.' : undefined}
      >
        {editingHere && edit.via === 'cell' ? (
          <input
            ref={cellInput}
            autoFocus
            className="mx-xl-input"
            value={edit.text}
            style={{ width: `max(100%, ${Math.min(60, edit.text.length + 2)}ch)` }}
            onChange={onEditChange}
            onKeyDown={onEditKeyDown}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onBlur={(e) => {
              if (e.relatedTarget === barInput.current) return;
              if (drag.current?.mode === 'point') return;
              if (editRef.current) commitEdit();
            }}
            aria-label={`Cell ${cellKey(r, c)}`}
            spellCheck={false}
            autoComplete="off"
          />
        ) : (
          text
        )}
        {isHead && filterOn && c < usedCols && (
          <button
            type="button"
            data-filter={c}
            className="mx-xl-filter"
            data-on={filters[c] ? 'true' : undefined}
            title={`Filtrera ${columnTitle(sheet, c)}`}
            aria-label={`Filtrera ${columnTitle(sheet, c)}`}
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              setFilterMenu(filterMenu?.c === c ? null : { c, left: Math.min(b.left, window.innerWidth - 250), top: b.bottom + 4 });
            }}
          >
            <Icon name="chevdown" size={10} />
          </button>
        )}
        {fillCorner && fillCorner.r === r && fillCorner.c === c && <span data-fill className="mx-xl-fill" title="Dra för att fylla" />}
      </td>
    );
  };

  const renderRow = (r: number, frozen: boolean) => (
    <tr key={r} className={frozen ? 'mx-xl-frozen' : undefined}>
      <th
        data-rowhead={r}
        className="mx-xl-rowhead"
        data-on={r >= range.r1 && r <= range.r2 ? 'true' : undefined}
        data-full={sel.kind === 'rows' || sel.kind === 'all' ? 'true' : undefined}
        scope="row"
      >
        {r + 1}
      </th>
      {widths.map((_w, c) => renderCell(r, c))}
    </tr>
  );

  const stats = multi ? calc.stats(si, usedRange()) : null;
  const barValue = edit ? edit.text : editText(rawAt(sheet, sel.a.r, sel.a.c), activeFormat);
  const nameValue = nameDraft ?? (sel.kind === 'cols' ? `${colName(range.c1)}:${colName(range.c2)}` : sel.kind === 'rows' ? `${range.r1 + 1}:${range.r2 + 1}` : sel.kind === 'all' ? 'Alla' : multi ? rangeKey(range) : cellKey(sel.a.r, sel.a.c));
  const menuItem = 'flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left transition hover:bg-canvas-muted';

  return (
    <div className="mx-xl">
      <SheetToolbar
        disabled={!editable}
        state={{
          style: activeStyle,
          format: activeFormat.format,
          header,
          frozen: freeze > 0,
          filterOn,
          inHeader: header && sel.a.r === 0
        }}
        actions={actions}
      >
        {onChange && <AppearanceBar spec={spec} showLabel={false} onChange={(patch) => onChange({ ...spec, ...patch }, { discrete: true })} />}
      </SheetToolbar>

      <div className="flex shrink-0 items-center gap-2 border-b border-default bg-surface px-2 py-1">
        <input
          className="mx-tnum h-7 w-[92px] shrink-0 rounded-md border border-default bg-surface px-2 text-center text-[12px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          value={nameValue}
          aria-label="Cell eller område (skriv t.ex. B12 och tryck Enter för att gå dit)"
          title="Cell eller område — skriv t.ex. B12 och tryck Enter för att gå dit"
          onFocus={(e) => {
            setNameDraft(nameValue);
            e.currentTarget.select();
          }}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={() => setNameDraft(null)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              setNameDraft(null);
              focusGrid();
            }
            if (e.key !== 'Enter') return;
            const target = parseRangeKey(nameDraft ?? '', { rows: MAX_GRID_ROWS, cols: MAX_SHEET_COLS });
            setNameDraft(null);
            if (!target || target.r2 >= MAX_GRID_ROWS || target.c2 >= MAX_SHEET_COLS) return setNotice('Skriv en cell (B12) eller ett område (A1:C5).');
            select({ r: target.r1, c: target.c1 }, { r: target.r2, c: target.c2 });
            focusGrid();
          }}
        />
        <span className="shrink-0 select-none font-heading text-[12px] italic text-foreground-subtle" aria-hidden>
          fx
        </span>
        <input
          ref={barInput}
          className="h-7 min-w-0 flex-1 rounded-md border border-default bg-surface px-2 text-[12.5px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          value={barValue}
          readOnly={!editable}
          aria-label="Formelfält"
          placeholder={editable ? 'Skriv ett värde eller en formel, t.ex. =SUMMA(B2:B10)' : ''}
          spellCheck={false}
          autoComplete="off"
          onFocus={() => {
            const cur = editRef.current;
            if (cur) {
              if (cur.via !== 'bar') setEdit({ ...cur, via: 'bar', mode: 'edit' });
            } else startEdit(sel.a, null, 'edit', 'bar');
          }}
          onChange={onEditChange}
          onKeyDown={onEditKeyDown}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onBlur={() => {
            if (drag.current?.mode === 'point') return;
            if (editRef.current?.via === 'bar') commitEdit();
          }}
        />
      </div>
      {edit && (suggestions.length > 0 || fnInfo) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-default bg-canvas-subtle px-3 py-1 text-[11.5px] text-foreground-muted" aria-live="polite">
          {suggestions.length > 0 ? (
            <>
              <span className="text-foreground-subtle">Funktioner (Tab väljer den första):</span>
              {suggestions.map((f) => (
                <button
                  key={f.en}
                  type="button"
                  title={`${f.sv}(${f.args}) — ${f.desc}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => acceptSuggestion(f)}
                  className="rounded-md border border-default bg-surface px-1.5 py-0.5 font-medium text-foreground transition hover:border-strong"
                >
                  {f.sv}
                </button>
              ))}
            </>
          ) : fnInfo ? (
            <span>
              <span className="font-medium text-foreground">
                {fnInfo.sv}({fnInfo.args})
              </span>{' '}
              — {fnInfo.desc}
            </span>
          ) : null}
        </div>
      )}

      {!!sheet.kpis?.length && (
        <div className="shrink-0 border-b border-default px-4 py-3 text-[12px]" style={{ background: 'var(--doc-bg)', color: 'var(--doc-ink)' }}>
          <KpiRow
            kpis={sheet.kpis}
            onChange={onChange ? (next) => onChange({ ...spec, sheets: sheets.map((s, i) => (i === si ? { ...s, kpis: next } : s)) }) : undefined}
            valueEm={1.7}
            widthEm={48}
          />
        </div>
      )}

      <div
        ref={scroller}
        className="mx-xl-scroll"
        tabIndex={0}
        role="grid"
        aria-label={`Blad ${sheet.name}`}
        aria-rowcount={usedRows}
        aria-colcount={usedCols}
        onScroll={onScroll}
        onKeyDown={onGridKeyDown}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onCopy={(e) => {
          if (editRef.current) return;
          e.preventDefault();
          e.clipboardData.setData('text/plain', copySelection(false));
        }}
        onCut={(e) => {
          if (editRef.current || !editable) return;
          e.preventDefault();
          e.clipboardData.setData('text/plain', copySelection(true));
        }}
        onPaste={(e) => {
          if (editRef.current || !editable) return;
          e.preventDefault();
          pasteText(e.clipboardData.getData('text/plain'));
        }}
      >
        <table className="mx-xl-table" style={{ width: ROWHEAD_W + widths.reduce((a, b) => a + b, 0) }}>
          <colgroup>
            <col style={{ width: ROWHEAD_W }} />
            {widths.map((w, c) => (
              <col key={c} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th data-corner className="mx-xl-corner" title="Markera allt (Ctrl+A)" aria-label="Markera allt" />
              {widths.map((_w, c) => (
                <th
                  key={c}
                  data-colhead={c}
                  className="mx-xl-colhead"
                  data-on={c >= range.c1 && c <= range.c2 ? 'true' : undefined}
                  data-full={sel.kind === 'cols' || sel.kind === 'all' ? 'true' : undefined}
                  style={c < freeze ? { position: 'sticky', left: lefts[c], zIndex: 7 } : undefined}
                  scope="col"
                >
                  {colName(c)}
                  {editable && <span data-resize={c} className="mx-xl-resize" title="Dra för att ändra bredden, dubbelklicka för att anpassa" />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {header && renderRow(0, true)}
            {first > 0 && (
              <tr aria-hidden>
                <td colSpan={viewCols + 1} style={{ height: first * ROW_H, padding: 0, border: 0 }} />
              </tr>
            )}
            {shownRows.map((r) => renderRow(r, false))}
            {last < rowList.length && (
              <tr aria-hidden>
                <td colSpan={viewCols + 1} style={{ height: (rowList.length - last) * ROW_H, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <SheetTabs
        names={sheets.map((s) => s.name)}
        active={si}
        onSelect={(i) => {
          if (editRef.current) commitEdit();
          setTab(i);
          setSel(START);
          setFilters({});
          setFilterMenu(null);
          scroller.current?.scrollTo({ top: 0, left: 0 });
        }}
        actions={
          editable
            ? {
                add: () => {
                  commitSheets(addSheet(sheets));
                  setTab(sheets.length);
                  setSel(START);
                },
                rename: (i, name) => commitSheets(renameSheet(sheets, i, name)),
                duplicate: (i) => {
                  commitSheets(duplicateSheet(sheets, i));
                  setTab(i + 1);
                },
                move: (i, delta) => {
                  commitSheets(moveSheet(sheets, i, i + delta));
                  setTab(i + delta);
                },
                remove: (i) => {
                  commitSheets(removeSheet(sheets, i));
                  setTab(Math.max(0, i - 1));
                  setSel(START);
                }
              }
            : undefined
        }
        status={
          <>
            {notice ? (
              <span className="text-movexum-morkorange dark:text-movexum-orange" role="status">
                {notice}
              </span>
            ) : activeFilters.length ? (
              <span>
                Filter: {rowList.filter((r) => r < usedRows).length} av {usedRows - (header ? 1 : 0)} rader visas
              </span>
            ) : null}
            {stats && stats.numbers > 1 ? (
              <span className="mx-tnum hidden sm:inline">
                Medel: {sv(stats.sum / stats.numbers)} · Antal: {stats.count} · Summa: {sv(stats.sum)}
              </span>
            ) : stats && stats.count > 1 ? (
              <span className="mx-tnum hidden sm:inline">Antal: {stats.count}</span>
            ) : null}
            <span className="mx-tnum hidden md:inline">
              {usedRows} rader · {usedCols} kolumner
            </span>
          </>
        }
      />

      {menu && editable && (
        <>
          <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-[75] cursor-default" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div role="menu" className="fixed z-[80] w-56 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] text-foreground shadow-md shadow-movexum-svart/10" style={{ left: menu.x, top: menu.y }}>
            {(
              [
                ['Klipp ut', 'Ctrl+X', () => void navigator.clipboard?.writeText(copySelection(true)).catch(() => setNotice('Använd Ctrl+X för att klippa ut.'))],
                ['Kopiera', 'Ctrl+C', () => void navigator.clipboard?.writeText(copySelection(false)).catch(() => setNotice('Använd Ctrl+C för att kopiera.'))],
                [
                  'Klistra in',
                  'Ctrl+V',
                  () =>
                    void (navigator.clipboard?.readText
                      ? navigator.clipboard.readText().then(pasteText, () => setNotice('Webbläsaren tillåter inte att läsa urklipp här — använd Ctrl+V.'))
                      : Promise.resolve(setNotice('Använd Ctrl+V för att klistra in.')))
                ]
              ] as Array<[string, string, () => void]>
            ).map(([label, hint, run]) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={() => {
                  setMenu(null);
                  run();
                  focusGrid();
                }}
              >
                <span>{label}</span>
                <span className="text-[11px] text-foreground-subtle">{hint}</span>
              </button>
            ))}
            <div className="my-1 border-t border-default" />
            {(
              [
                ['Infoga rad ovanför', () => actions.insert('row-above')],
                ['Infoga rad nedanför', () => actions.insert('row-below')],
                ['Infoga kolumn till vänster', () => actions.insert('col-left')],
                ['Infoga kolumn till höger', () => actions.insert('col-right')],
                ['Ta bort markerade rader', () => actions.remove('rows')],
                ['Ta bort markerade kolumner', () => actions.remove('cols')]
              ] as Array<[string, () => void]>
            ).map(([label, run]) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={() => {
                  setMenu(null);
                  run();
                  focusGrid();
                }}
              >
                {label}
              </button>
            ))}
            <div className="my-1 border-t border-default" />
            {(
              [
                ['Rensa innehåll', 'Delete', () => actions.clear('values')],
                ['Sortera stigande', '', () => actions.sort(false)],
                ['Sortera fallande', '', () => actions.sort(true)]
              ] as Array<[string, string, () => void]>
            ).map(([label, hint, run]) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={() => {
                  setMenu(null);
                  run();
                  focusGrid();
                }}
              >
                <span>{label}</span>
                <span className="text-[11px] text-foreground-subtle">{hint}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {filterMenu && (
        <FilterMenu
          key={filterMenu.c}
          title={columnTitle(sheet, filterMenu.c)}
          left={filterMenu.left}
          top={filterMenu.top}
          values={filterValues(filterMenu.c)}
          selected={filters[filterMenu.c]}
          onClose={() => setFilterMenu(null)}
          onApply={(allowed) => {
            setFilters((f) => {
              const next = { ...f };
              if (allowed) next[filterMenu.c] = allowed;
              else delete next[filterMenu.c];
              return next;
            });
            setFilterMenu(null);
            scroller.current?.scrollTo({ top: 0 });
          }}
          onSort={
            editable
              ? (desc) => {
                  const next = sortRows(sheet, filterMenu.c, desc, (r, c) => calc.value(si, r, c));
                  if (next !== sheet) commitSheet(next);
                  setFilterMenu(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function FilterMenu({
  title,
  left,
  top,
  values,
  selected,
  onApply,
  onSort,
  onClose
}: {
  title: string;
  left: number;
  top: number;
  values: string[];
  selected?: string[];
  /** null = visa alla (filtret tas bort). */
  onApply: (allowed: string[] | null) => void;
  onSort?: (desc: boolean) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(selected ?? values));
  const [query, setQuery] = useState('');
  const shown = values.filter((v) => v.toLowerCase().includes(query.toLowerCase()));
  const all = picked.size === values.length;
  const item = 'flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-canvas-muted';
  return (
    <>
      <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-[75] cursor-default" onClick={onClose} />
      <div
        role="dialog"
        aria-label={`Filter för ${title}`}
        className="fixed z-[80] flex max-h-[360px] w-60 flex-col overflow-hidden rounded-xl border border-default bg-surface text-[12.5px] text-foreground shadow-md shadow-movexum-svart/10"
        style={{ left, top: Math.min(top, window.innerHeight - 380) }}
      >
        {onSort && (
          <div className="border-b border-default py-1">
            <button type="button" className={item} onClick={() => onSort(false)}>
              <Icon name="sort-asc" size={12} /> Sortera stigande
            </button>
            <button type="button" className={item} onClick={() => onSort(true)}>
              <Icon name="sort-desc" size={12} /> Sortera fallande
            </button>
          </div>
        )}
        <div className="border-b border-default p-2">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Sök värde"
            aria-label="Sök värde"
            className="h-7 w-full rounded-md border border-default bg-surface px-2 text-[12px] outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          />
        </div>
        <label className={`${item} border-b border-default font-medium`}>
          <input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(values))} />
          Markera alla ({values.length})
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {shown.map((v) => (
            <label key={v} className={item}>
              <input
                type="checkbox"
                checked={picked.has(v)}
                onChange={() =>
                  setPicked((p) => {
                    const next = new Set(p);
                    if (next.has(v)) next.delete(v);
                    else next.add(v);
                    return next;
                  })
                }
              />
              <span className="truncate">{v === '' ? '(tomma)' : v}</span>
            </label>
          ))}
          {!shown.length && <p className="px-3 py-2 text-foreground-subtle">Inga värden matchar.</p>}
        </div>
        <div className="flex gap-2 border-t border-default p-2">
          <button type="button" className="flex-1 rounded-md border border-default px-2 py-1 text-foreground-muted transition hover:border-strong hover:text-foreground" onClick={() => onApply(null)}>
            Visa alla
          </button>
          <button
            type="button"
            className="flex-1 rounded-md bg-brand px-2 py-1 font-medium text-brand-foreground transition hover:bg-brand-hover disabled:opacity-40"
            disabled={picked.size === 0}
            onClick={() => onApply(all ? null : Array.from(picked))}
          >
            Använd
          </button>
        </div>
      </div>
    </>
  );
}
