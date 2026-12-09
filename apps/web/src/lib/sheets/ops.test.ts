import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetSpec } from '../documents/types';
import { SheetCalc } from './calc';
import { MAX_STYLED_CELLS, normalizeSheet, rawAt, expandFormats, sheetBounds, styleKey } from './model';
import {
  addSheet,
  autoSumFormula,
  borderRange,
  clearRange,
  deleteCols,
  deleteRows,
  duplicateSheet,
  fillRange,
  insertCols,
  insertRows,
  isSummaryRow,
  parseClipboardText,
  pasteCells,
  rangeToClipboardText,
  removeSheet,
  renameSheet,
  setCells,
  setColumnWidth,
  sortRows,
  styleRange
} from './ops';

function budget(): SheetSpec {
  return normalizeSheet(
    {
      name: 'Budget',
      columns: [{ label: 'Post' }, { label: 'Belopp', type: 'currency' }, { label: 'Andel', type: 'percent' }],
      rows: [
        ['Hyra', 12000, '=B2/B$5'],
        ['Löner', 80000, '=B3/B$5'],
        ['Resor', 8000, '=B4/B$5']
      ],
      totals: ['Summa', 100000, ''],
      formats: [{ range: 'A2:A4', italic: true }]
    },
    0
  );
}

const styleAt = (s: SheetSpec, r: number, c: number) => expandFormats(s.formats, sheetBounds(s)).get(styleKey(r, c));

test('summaraden blir en vanlig rad med SUM-formel', () => {
  const s = budget();
  assert.equal(s.totals, undefined);
  assert.deepEqual(s.rows[3], ['Summa', '=SUM(B2:B4)']);
  assert.equal(styleAt(s, 4, 1)?.bold, true);
  assert.equal(styleAt(s, 4, 0)?.border, 't');
  assert.equal(new SheetCalc([s]).display(0, 4, 1), '100 000 kr');
  assert.equal(new SheetCalc([s]).display(0, 2, 2), '80 %');
  // Idempotent: att tvätta ett redan tvättat blad ändrar ingenting.
  assert.deepEqual(normalizeSheet(s, 0), s);
});

test('skriva celler: bladet växer, tomma svansar kapas, format föreslås', () => {
  let s = budget();
  s = setCells(s, [{ r: 6, c: 4, value: 5 }]);
  assert.equal(s.columns.length, 5);
  assert.equal(rawAt(s, 6, 4), 5);
  s = setCells(s, [{ r: 6, c: 4, value: '' }]);
  assert.equal(s.rows.length, 4);
  s = setCells(s, [{ r: 1, c: 3, value: 0.25, hint: 'percent' }]);
  assert.equal(styleAt(s, 1, 3)?.format, 'percent');
  // En cell som redan har ett format behåller det.
  s = setCells(s, [{ r: 1, c: 1, value: 0.5, hint: 'percent' }]);
  assert.equal(styleAt(s, 1, 1)?.format, undefined);
  s = setCells(s, [{ r: 0, c: 0, value: 'Kostnad' }]);
  assert.equal(s.columns[0].label, 'Kostnad');
  // Utanför taket händer ingenting.
  assert.equal(setCells(s, [{ r: 2, c: 400, value: 1 }]), s);
});

test('infoga rad: formler följer med och summan växer', () => {
  const [s] = insertRows([budget()], 0, 4, 1); // före summaraden
  assert.deepEqual(s.rows[3], []);
  assert.deepEqual(s.rows[4], ['Summa', '=SUM(B2:B5)']);
  assert.equal(rawAt(s, 1, 2), '=B2/B$6');
  // Formatet från raden ovanför ärvs, och summaradens format flyttar med.
  assert.equal(styleAt(s, 4, 0)?.italic, true);
  assert.equal(styleAt(s, 5, 1)?.bold, true);
  const filled = setCells(s, [{ r: 4, c: 0, value: 'Övrigt' }, { r: 4, c: 1, value: 5000 }]);
  assert.equal(new SheetCalc([filled]).value(0, 5, 1), 105000);
});

test('ta bort rad: referenser till den blir #REF!, området krymper', () => {
  const [s] = deleteRows([budget()], 0, 2, 1); // Löner
  assert.deepEqual(s.rows.map((r) => r[0]), ['Hyra', 'Resor', 'Summa']);
  assert.equal(rawAt(s, 3, 1), '=SUM(B2:B3)');
  assert.equal(rawAt(s, 2, 2), '=B3/B$4');
  const other = normalizeSheet({ name: 'Annat', columns: [{ label: '=Budget!B3' }], rows: [], header: false }, 1);
  const out = deleteRows([budget(), other], 0, 2, 1);
  assert.equal(out[1].columns[0].label, '=#REF!');
});

test('infoga och ta bort kolumn', () => {
  const [s] = insertCols([budget()], 0, 1, 1);
  assert.equal(s.columns.length, 4);
  assert.equal(s.columns[2].label, 'Belopp');
  assert.equal(s.columns[2].type, 'currency');
  assert.equal(rawAt(s, 1, 3), '=C2/C$5');
  assert.equal(rawAt(s, 4, 2), '=SUM(C2:C4)');
  assert.equal(styleAt(s, 4, 3)?.bold, true);
  const [back] = deleteCols([s], 0, 1, 1);
  assert.deepEqual(back, budget());
  const [gone] = deleteCols([budget()], 0, 1, 1);
  assert.equal(rawAt(gone, 1, 1), '=#REF!/#REF!');
});

test('sortera: summaraden står kvar, formler och format följer raden', () => {
  const s = budget();
  assert.equal(isSummaryRow(s, 4), true);
  assert.equal(isSummaryRow(s, 2), false);
  const calc = new SheetCalc([s]);
  const sorted = sortRows(s, 1, true, (r, c) => calc.value(0, r, c));
  assert.deepEqual(sorted.rows.map((r) => r[0]), ['Löner', 'Hyra', 'Resor', 'Summa']);
  assert.equal(rawAt(sorted, 1, 2), '=B2/B$5');
  assert.equal(rawAt(sorted, 2, 2), '=B3/B$5');
  assert.equal(new SheetCalc([sorted]).value(0, 1, 2), 0.8);
  const asc = sortRows(s, 0, false, (r, c) => calc.value(0, r, c));
  assert.deepEqual(asc.rows.map((r) => r[0]), ['Hyra', 'Löner', 'Resor', 'Summa']);
  assert.equal(asc, s);
});

test('sortering lägger tomma celler sist åt båda håll', () => {
  const s = normalizeSheet({ name: 'S', columns: [{ label: 'N' }, { label: 'T' }], rows: [[3, 'b'], ['', 'a'], [1, 'ö'], [2, 'Ä']] }, 0);
  const calc = new SheetCalc([s]);
  const v = (r: number, c: number) => calc.value(0, r, c);
  assert.deepEqual(sortRows(s, 0, false, v).rows.map((r) => r[0] ?? ''), [1, 2, 3, '']);
  assert.deepEqual(sortRows(s, 0, true, v).rows.map((r) => r[0] ?? ''), [3, 2, 1, '']);
  assert.deepEqual(sortRows(s, 1, false, v).rows.map((r) => r[1]), ['a', 'b', 'Ä', 'ö']);
});

test('fylla: serier, datum, text med nummer och formler', () => {
  let s = normalizeSheet(
    { name: 'F', columns: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label })), rows: [[1, 10, 'Q1', '2026-01-31', '=A2*2'], [2, 20, 'Q2', '2026-02-28']] },
    0
  );
  s = fillRange(s, { r1: 1, c1: 0, r2: 2, c2: 3 }, { r1: 1, c1: 0, r2: 5, c2: 3 });
  assert.deepEqual(s.rows.map((r) => r[0]), [1, 2, 3, 4, 5]);
  assert.deepEqual(s.rows.map((r) => r[1]), [10, 20, 30, 40, 50]);
  assert.deepEqual(s.rows.map((r) => r[2]), ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
  assert.equal(s.rows[2][3], '2026-03-28');
  s = fillRange(s, { r1: 1, c1: 4, r2: 1, c2: 4 }, { r1: 1, c1: 4, r2: 5, c2: 4 });
  assert.deepEqual(s.rows.map((r) => r[4]), ['=A2*2', '=A3*2', '=A4*2', '=A5*2', '=A6*2']);
  // En ensam siffra kopieras; ett ensamt datum räknar upp en dag.
  let one = normalizeSheet({ name: 'O', columns: [{ label: 'a' }, { label: 'b' }], rows: [[7, '2026-12-30']] }, 0);
  one = fillRange(one, { r1: 1, c1: 0, r2: 1, c2: 1 }, { r1: 1, c1: 0, r2: 3, c2: 1 });
  assert.deepEqual(one.rows, [[7, '2026-12-30'], [7, '2026-12-31'], [7, '2027-01-01']]);
  // Åt höger.
  let row = normalizeSheet({ name: 'R', columns: [{ label: 'x' }], rows: [[2, 4]] }, 0);
  row = fillRange(row, { r1: 1, c1: 0, r2: 1, c2: 1 }, { r1: 1, c1: 0, r2: 1, c2: 4 });
  assert.deepEqual(row.rows[0], [2, 4, 6, 8, 10]);
});

test('klistra in: formler flyttas när källan är känd', () => {
  const s = pasteCells(budget(), { r: 1, c: 4 }, [['=B2*2', 'x'], ['=B3*2', 'y']], { from: { r: 1, c: 2 } });
  assert.equal(rawAt(s, 1, 4), '=D2*2');
  assert.equal(rawAt(s, 2, 5), 'y');
  assert.deepEqual(parseClipboardText('a\tb\r\n"flera\nrader"\t"citat ""x"""\n'), [['a', 'b'], ['flera\nrader', 'citat "x"']]);
  assert.equal(rangeToClipboardText((r, c) => (r === 0 && c === 0 ? 'a\tb' : `${r}${c}`), { r1: 0, c1: 0, r2: 1, c2: 1 }), '"a\tb"\t01\n10\t11');
});

test('format: område, hela kolumner, kantlinjer, rensa', () => {
  let s = styleRange(budget(), { r1: 1, c1: 1, r2: 3, c2: 1 }, { bold: true, fill: '#EBFAFC', color: '#ff00ff' });
  assert.deepEqual(styleAt(s, 2, 1), { bold: true, fill: '#ebfafc' });
  s = styleRange(s, { r1: 1, c1: 1, r2: 3, c2: 1 }, { bold: null });
  assert.deepEqual(styleAt(s, 2, 1), { fill: '#ebfafc' });
  // Hela kolumnen: formatet sätts på kolumnen och cellernas eget värde för samma fält rensas.
  s = styleRange(s, { r1: 0, c1: 1, r2: 4, c2: 1 }, { fill: '#f8f1da', decimals: 2 }, { wholeColumns: true });
  assert.deepEqual(s.columns[1].style, { fill: '#f8f1da', decimals: 2 });
  assert.equal(styleAt(s, 2, 1), undefined);
  assert.equal(new SheetCalc([s]).display(0, 1, 1), '12 000,00 kr');
  s = borderRange(s, { r1: 1, c1: 0, r2: 3, c2: 2 }, 'outer');
  assert.equal(styleAt(s, 1, 0)?.border, 'tl');
  assert.equal(styleAt(s, 3, 2)?.border, 'br');
  assert.equal(styleAt(s, 2, 1), undefined);
  s = borderRange(s, { r1: 1, c1: 0, r2: 3, c2: 2 }, 'none');
  assert.equal(styleAt(s, 1, 0)?.border, undefined);
  assert.equal(styleAt(s, 1, 0)?.italic, true);
  s = clearRange(s, { r1: 1, c1: 0, r2: 1, c2: 1 }, 'all');
  assert.equal(rawAt(s, 1, 0), '');
  assert.equal(styleAt(s, 1, 0), undefined);
  assert.equal(setColumnWidth(s, 0, 9999).columns[0].width, 600);
});

test('autosumma: talen ovanför, annars till vänster', () => {
  const s = budget();
  const calc = new SheetCalc([s]);
  const isNum = (r: number, c: number) => calc.kind(0, r, c) === 'number';
  assert.equal(autoSumFormula(s, { r: 5, c: 1 }, isNum), '=SUM(B2:B5)');
  assert.equal(autoSumFormula(s, { r: 1, c: 3 }, isNum), '=SUM(B2:C2)');
  assert.equal(autoSumFormula(s, { r: 8, c: 0 }, isNum), null);
});

test('blad: lägga till, byta namn, kopiera och ta bort', () => {
  const data = normalizeSheet({ name: 'Data', columns: [{ label: 'Tal' }], rows: [[5]] }, 0);
  const sum = normalizeSheet({ name: 'Summa', columns: [{ label: '=Data!A2*2' }], rows: [], header: false }, 1);
  let sheets = renameSheet([data, sum], 0, 'Bolag: 2026/27');
  assert.equal(sheets[0].name, 'Bolag 2026 27');
  assert.equal(sheets[1].columns[0].label, "='Bolag 2026 27'!A2*2");
  assert.equal(new SheetCalc(sheets).value(1, 0, 0), 10);
  // Ett namn som redan finns får ett nummer.
  assert.equal(renameSheet(sheets, 1, 'bolag 2026 27')[1].name, 'bolag 2026 27 (2)');
  sheets = addSheet(sheets);
  assert.equal(sheets[2].name, 'Blad 3');
  assert.equal(duplicateSheet(sheets, 0)[1].name, 'Bolag 2026 27 (kopia)');
  const removed = removeSheet(sheets, 0);
  assert.equal(removed.length, 2);
  assert.equal(removed[0].columns[0].label, '=#REF!*2');
  assert.equal(removeSheet([data], 0).length, 1);
});

test('blad utan rubrikrad: tal på rad 1 räknas som tal', () => {
  let s = normalizeSheet({ name: 'Fri', columns: [{ label: '' }], rows: [], header: false }, 0);
  s = setCells(s, [{ r: 0, c: 0, value: 40 }, { r: 0, c: 1, value: 2 }, { r: 0, c: 2, value: '=A1+B1' }]);
  assert.equal(rawAt(s, 0, 0), 40);
  assert.equal(new SheetCalc([s]).value(0, 0, 2), 42);
  const [shifted] = insertRows([s], 0, 0, 1);
  assert.equal(rawAt(shifted, 1, 2), '=A2+B2');
  assert.equal(new SheetCalc([shifted]).value(0, 1, 2), 42);
});

test('formatområden som skriver över varandra har en arbetsbudget', () => {
  const formats = Array.from({ length: 400 }, () => ({ range: 'A1:BH2000', bold: true }));
  const started = Date.now();
  const map = expandFormats(formats, { rows: 2001, cols: 60 });
  assert.ok(Date.now() - started < 2000);
  assert.ok(map.size <= MAX_STYLED_CELLS);
});
