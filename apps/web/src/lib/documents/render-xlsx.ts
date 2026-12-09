import ExcelJS from 'exceljs';
import type { DocumentSpec, KpiSpec, SheetSpec } from './types';
import { BRAND, FONT_HEADING, FONT_BODY, argb, generatedFooter, accentTheme, tint, type AccentTheme } from './brand';
import { SheetCalc } from '../sheets/calc';
import { excelFileFormula, isFormula } from '../sheets/formula';
import {
  DEFAULT_COL_WIDTH,
  excelNumFmt,
  gridRowCount,
  hasHeader,
  isCellError,
  isoDateToSerial,
  normalizeSheets,
  rawAt,
  serialToDate
} from '../sheets/model';
import { uniqueSheetNames } from '../sheets/a1';
import { sortableRows } from '../sheets/ops';

// Excel-renderare (exceljs, ren JS). Kalkylblad (§ 70): bladet skrivs som det
// rutnät användaren ser i dokumentpanelen — rad 1 är rubrikraden, cell A1 i
// panelen är cell A1 i filen. Formler skrivs som RIKTIGA formler (med vårt
// beräknade resultat sparat, och Excel räknar om när filen öppnas), cellformat
// som Excels egna format. Titel, nyckeltal och AI-raden står på ett eget blad
// sist, "Om dokumentet". Deterministisk.

const MAX_SHEETS = 20;
const INFO_SHEET = 'Om dokumentet';
/** Ungefär så många bildpunkter är ett tecken brett i Excels standardtypsnitt. */
const PX_PER_CHAR = 7;
const INK = argb('#121212');

function escapeHeaderFooter(text: string): string {
  return text.replace(/&/g, '&&').slice(0, 200);
}

/** Kolumnbredd i Excels enhet: vald bredd, annars efter innehållet (rubriken + de första raderna). */
function columnWidth(sheet: SheetSpec, calc: SheetCalc, si: number, c: number): number {
  const px = sheet.columns[c]?.width;
  if (px) return Math.max(4, Math.round((px / PX_PER_CHAR) * 10) / 10);
  let longest = 0;
  const rows = Math.min(gridRowCount(sheet), 200);
  for (let r = 0; r < rows; r++) {
    const len = calc.display(si, r, c).length;
    if (len > longest) longest = len;
  }
  return Math.max(DEFAULT_COL_WIDTH / PX_PER_CHAR - 4, Math.min(50, longest + 3));
}

function formulaResult(v: ReturnType<SheetCalc['value']>): ExcelJS.CellFormulaValue['result'] | undefined {
  if (v === null) return undefined;
  if (isCellError(v)) {
    // #CIRC! är vårt eget felvärde — Excel räknar själv ut vad cellen ska visa.
    return v.err === '#CIRC!' ? undefined : ({ error: v.err } as ExcelJS.CellErrorValue);
  }
  return v;
}

function border(edges: string): Partial<ExcelJS.Borders> {
  const line: ExcelJS.Border = { style: 'thin', color: { argb: INK } };
  return {
    ...(edges.includes('t') ? { top: line } : {}),
    ...(edges.includes('b') ? { bottom: line } : {}),
    ...(edges.includes('l') ? { left: line } : {}),
    ...(edges.includes('r') ? { right: line } : {})
  };
}

function addSheet(wb: ExcelJS.Workbook, spec: DocumentSpec, sheets: SheetSpec[], si: number, calc: SheetCalc, accent: AccentTheme) {
  const sheet = sheets[si];
  const header = hasHeader(sheet);
  const rows = gridRowCount(sheet);
  const cols = sheet.columns.length;
  const freeze = sheet.freeze_columns ?? 0;
  const ws = wb.addWorksheet(sheet.name, {
    views: header || freeze ? [{ state: 'frozen', ySplit: header ? 1 : 0, xSplit: freeze }] : [{ state: 'normal' }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    headerFooter: {
      oddHeader: `&L&B${escapeHeaderFooter(spec.title)}&B&R${escapeHeaderFooter(sheet.name)}`,
      oddFooter: `&L${escapeHeaderFooter(generatedFooter())}&RSida &P av &N`
    }
  });

  for (let c = 0; c < cols; c++) ws.getColumn(c + 1).width = columnWidth(sheet, calc, si, c);
  if (header) ws.getRow(1).height = 22;

  // Bladen formler får peka på: arbetsbokens egna (§ 70.6).
  const sheetNames = sheets.map((sh) => sh.name);
  for (let r = 0; r < rows; r++) {
    const isHead = header && r === 0;
    for (let c = 0; c < cols; c++) {
      const raw = rawAt(sheet, r, c);
      const style = calc.style(si, r, c);
      if (raw === '' && !style && !isHead) continue;
      const cell = ws.getCell(r + 1, c + 1);
      const fmt = calc.format(si, r, c);
      let numeric: number | null = null;

      if (isFormula(raw)) {
        const formula = excelFileFormula(raw, sheetNames);
        if (formula) {
          const v = calc.value(si, r, c);
          if (typeof v === 'number') numeric = v;
          const result = formulaResult(v);
          cell.value = result === undefined ? { formula } : { formula, result };
        } else {
          // Formeln går inte att tolka eller använder en funktion utanför
          // katalogen — då skrivs den som TEXT, aldrig som formel (§ 70.6).
          cell.value = raw;
        }
      } else if (typeof raw === 'number') {
        numeric = raw;
        cell.value = raw;
      } else if (raw !== '') {
        const serial = !isHead && fmt.format !== 'text' ? isoDateToSerial(raw) : null;
        if (serial !== null) {
          cell.value = serialToDate(serial);
          cell.numFmt = 'yyyy-mm-dd';
        } else {
          cell.value = raw;
        }
      }

      const numFmt = isHead ? undefined : excelNumFmt(fmt, numeric);
      if (numFmt && !cell.numFmt) cell.numFmt = numFmt;

      const color = style?.color ?? (isHead ? '#ffffff' : BRAND.ink);
      cell.font = {
        name: isHead ? FONT_HEADING : FONT_BODY,
        size: 10,
        bold: isHead || style?.bold || undefined,
        italic: style?.italic || undefined,
        underline: style?.underline || undefined,
        strike: style?.strike || undefined,
        color: { argb: argb(color) }
      };
      const fill = style?.fill ?? (isHead ? accent.base : undefined);
      if (fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(fill) } };
      cell.alignment = {
        vertical: style?.wrap ? 'top' : 'middle',
        ...(style?.align ? { horizontal: style.align } : {}),
        ...(style?.wrap ? { wrapText: true } : {})
      };
      if (style?.border) cell.border = border(style.border);
    }
  }

  // Filterknappar på rubrikraden — över dataraderna, inte över en summarad sist.
  if (header && sheet.rows.length > 0 && cols > 0) {
    const span = sortableRows(sheet);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: (span?.r2 ?? rows - 1) + 1, column: cols } };
  }
}

function addKpiBand(ws: ExcelJS.Worksheet, kpis: KpiSpec[], ncols: number, accent: AccentTheme, startRow: number): number {
  const items = kpis.slice(0, Math.min(4, ncols));
  if (!items.length) return startRow;
  const span = Math.max(1, Math.floor(ncols / items.length));
  const labelRow = startRow;
  const valueRow = startRow + 1;
  ws.getRow(labelRow).height = 16;
  ws.getRow(valueRow).height = 28;
  items.forEach((k, i) => {
    const c1 = i * span + 1;
    const c2 = i === items.length - 1 ? ncols : (i + 1) * span;
    ws.mergeCells(labelRow, c1, labelRow, c2);
    ws.mergeCells(valueRow, c1, valueRow, c2);
    const lab = ws.getCell(labelRow, c1);
    lab.value = k.label.toUpperCase();
    lab.font = { name: FONT_BODY, size: 9, bold: true, color: { argb: argb(BRAND.muted) } };
    lab.alignment = { vertical: 'middle', indent: 1 };
    const val = ws.getCell(valueRow, c1);
    val.value = k.delta ? `${k.value}   ${k.trend === 'up' ? '▲' : k.trend === 'down' ? '▼' : ''} ${k.delta}` : k.value;
    val.font = { name: FONT_HEADING, size: 16, color: { argb: argb(BRAND.primary) } };
    val.alignment = { vertical: 'middle', indent: 1 };
    for (const r of [labelRow, valueRow]) {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(r, c).border = {
          top: r === labelRow ? { style: 'thin', color: { argb: argb(accent.base) } } : undefined,
          bottom: r === valueRow ? { style: 'thin', color: { argb: argb(BRAND.border) } } : undefined
        };
      }
    }
  });
  return valueRow + 2;
}

/** Bladet "Om dokumentet": titel, när filen skapades, AI-raden (§ 9.7) och bladens nyckeltal. */
function addInfoSheet(wb: ExcelJS.Workbook, spec: DocumentSpec, sheets: SheetSpec[], accent: AccentTheme) {
  const taken = sheets.map((s) => s.name);
  const name = uniqueSheetNames([...taken, INFO_SHEET])[taken.length];
  const ws = wb.addWorksheet(name, { views: [{ showGridLines: false }] });
  const ncols = 4;
  for (let c = 1; c <= ncols; c++) ws.getColumn(c).width = 24;

  ws.mergeCells(1, 1, 1, ncols);
  const title = ws.getCell(1, 1);
  title.value = spec.title;
  title.font = { name: FONT_HEADING, size: 16, color: { argb: 'FFFFFFFF' } };
  title.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 34;
  ws.mergeCells(2, 1, 2, ncols);
  const sub = ws.getCell(2, 1);
  sub.value = spec.subtitle || '';
  sub.font = { name: FONT_BODY, size: 11, color: { argb: argb(tint(accent.base, 0.25)) } };
  sub.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(2).height = 20;
  for (let r = 1; r <= 2; r++) {
    for (let c = 1; c <= ncols; c++) {
      ws.getCell(r, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(accent.base) } };
    }
  }

  ws.mergeCells(4, 1, 4, ncols);
  const disc = ws.getCell(4, 1);
  disc.value = generatedFooter();
  disc.font = { name: FONT_BODY, size: 10, italic: true, color: { argb: argb(BRAND.muted) } };
  disc.alignment = { vertical: 'middle', indent: 1 };

  let row = 6;
  for (const sheet of sheets) {
    if (!sheet.kpis?.length) continue;
    const head = ws.getCell(row, 1);
    head.value = sheet.name.toUpperCase();
    head.font = { name: FONT_BODY, size: 9, bold: true, color: { argb: argb(accent.base) } };
    head.alignment = { indent: 1 };
    row = addKpiBand(ws, sheet.kpis, ncols, accent, row + 1);
  }
}

export async function renderXlsx(spec: DocumentSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = spec.author || 'Movexum OS';
  wb.created = new Date();
  wb.title = spec.title;
  wb.description = generatedFooter();
  // Excel räknar om alla formler när filen öppnas — våra sparade resultat är
  // till för program som bara visar filen.
  wb.calcProperties.fullCalcOnLoad = true;

  const accent = accentTheme(spec.accent);
  // Rapportexporterna (Vinnova, eAir) bygger specen själva utan validatorn —
  // därför tvättas bladen här också (idempotent för redan tvättade blad).
  const sheets = normalizeSheets(spec.sheets || [], MAX_SHEETS);
  if (sheets.length === 0) {
    wb.addWorksheet('Tomt');
  } else {
    const calc = new SheetCalc(sheets);
    sheets.forEach((_sheet, si) => addSheet(wb, spec, sheets, si, calc, accent));
    addInfoSheet(wb, spec, sheets, accent);
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}
