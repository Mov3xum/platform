import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SheetSpec } from '../documents/types';
import { SheetCalc } from './calc';
import { normalizeSheet, normalizeSheets } from './model';

const NOW = new Date('2026-12-09T10:00:00Z');

/** Ett blad av en matris: första raden är rubrikerna. */
function sheetOf(name: string, grid: Array<Array<string | number>>, extra: Record<string, unknown> = {}): SheetSpec {
  return normalizeSheet({ name, columns: grid[0].map((label) => ({ label: String(label) })), rows: grid.slice(1), ...extra }, 0);
}

/** Räknar en formel i cell E1 … mot ett litet blad med data i A–C. */
function calc(formula: string, extraSheets: SheetSpec[] = []): unknown {
  const data = sheetOf('Data', [
    ['Bolag', 'Omsättning', 'Anställda', 'Start', formula],
    ['Alfa', 1200, 4, '2024-03-15'],
    ['Beta', 800, 2, '2025-01-31'],
    ['Gamma', 2500, 9, '2023-11-01'],
    ['Delta', '', 1, '2026-06-30']
  ], { header: false });
  const c = new SheetCalc([data, ...extraSheets], { now: NOW });
  const v = c.value(0, 0, 4);
  return v && typeof v === 'object' ? v.err : v;
}

test('aritmetik och operatorernas ordning', () => {
  assert.equal(calc('=1+2*3'), 7);
  assert.equal(calc('=(1+2)*3'), 9);
  assert.equal(calc('=-2^2'), 4);
  assert.equal(calc('=2^3^2'), 64);
  assert.equal(calc('=50%*B2'), 600);
  assert.equal(calc('=B2/C2'), 300);
  assert.equal(calc('="a"&1&"b"'), 'a1b');
  assert.equal(calc('=1/0'), '#DIV/0!');
  assert.equal(calc('="x"+1'), '#VALUE!');
  assert.equal(calc('=OKÄND(1)'), '#NAME?');
  assert.equal(calc('=1,5*2'), 3);
});

test('summor och statistik räknar bara tal i ett område', () => {
  assert.equal(calc('=SUM(B2:B5)'), 4500);
  assert.equal(calc('=SUMMA(B:B)'), 4500);
  assert.equal(calc('=AVERAGE(B2:B5)'), 1500);
  assert.equal(calc('=COUNT(B2:B5)'), 3);
  assert.equal(calc('=COUNTA(A2:B5)'), 7);
  assert.equal(calc('=COUNTBLANK(B2:B5)'), 1);
  assert.equal(calc('=MAX(B2:B5)-MIN(B2:B5)'), 1700);
  assert.equal(calc('=MEDIAN(C2:C5)'), 3);
  assert.equal(calc('=LARGE(B2:B5,2)'), 1200);
  assert.equal(calc('=RANK(B2,B2:B5)'), 2);
  assert.equal(calc('=ROUND(STDEV(C2:C5),3)'), 3.559);
  assert.equal(calc('=SUMPRODUCT(B2:B4,C2:C4)'), 1200 * 4 + 800 * 2 + 2500 * 9);
  assert.equal(calc('=SUMPRODUCT((C2:C5>1)*(B2:B5))'), 4500);
  assert.equal(calc('=SUM(B2:B4*2)'), 9000);
});

test('villkorade summor', () => {
  assert.equal(calc('=SUMIF(C2:C5,">1",B2:B5)'), 4500);
  assert.equal(calc('=SUMIF(A2:A5,"*a",C2:C5)'), 16);
  assert.equal(calc('=SUMIFS(B2:B5,C2:C5,">=2",C2:C5,"<9")'), 2000);
  assert.equal(calc('=COUNTIF(B2:B5,">1000")'), 2);
  assert.equal(calc('=COUNTIF(A2:A5,"beta")'), 1);
  assert.equal(calc('=COUNTIFS(C2:C5,">1",B2:B5,"<2000")'), 2);
  assert.equal(calc('=AVERAGEIF(C2:C5,">3",B2:B5)'), 1850);
  assert.equal(calc('=MAXIFS(B2:B5,C2:C5,"<5")'), 1200);
  assert.equal(calc('=COUNTIF(D2:D5,">2025-01-01")'), 2);
});

test('avrundning som Excel', () => {
  assert.equal(calc('=ROUND(2.5,0)'), 3);
  assert.equal(calc('=ROUND(-2.5,0)'), -3);
  assert.equal(calc('=ROUND(1.005,2)'), 1.01);
  assert.equal(calc('=ROUND(1234.5,-2)'), 1200);
  assert.equal(calc('=ROUNDUP(1.21,1)'), 1.3);
  assert.equal(calc('=ROUNDDOWN(-1.29,1)'), -1.2);
  assert.equal(calc('=INT(-1.5)'), -2);
  assert.equal(calc('=MOD(-7,3)'), 2);
  assert.equal(calc('=CEILING(12,5)'), 15);
  assert.equal(calc('=FLOOR(12,5)'), 10);
  assert.equal(calc('=SQRT(-1)'), '#NUM!');
});

test('logik räknas lat', () => {
  assert.equal(calc('=IF(B2>1000,"stor","liten")'), 'stor');
  assert.equal(calc('=OM(B5>1000;"stor";"liten")'), 'liten');
  assert.equal(calc('=IF(TRUE,1,1/0)'), 1);
  assert.equal(calc('=IFERROR(1/0,"fel")'), 'fel');
  assert.equal(calc('=IFERROR(B2/C2,0)'), 300);
  assert.equal(calc('=IFS(B2<1000,"a",B2<2000,"b",TRUE,"c")'), 'b');
  assert.equal(calc('=AND(B2>0,C2>0)'), true);
  assert.equal(calc('=OR(B2<0,C2<0)'), false);
  assert.equal(calc('=NOT(ISBLANK(B5))'), false);
  assert.equal(calc('=ISNUMBER(B2)'), true);
  assert.equal(calc('=ISERROR(1/0)'), true);
  assert.equal(calc('=SWITCH(C3,2,"två",4,"fyra","annat")'), 'två');
  assert.equal(calc('=CHOOSE(2,"a","b","c")'), 'b');
  assert.equal(calc('=B2=1200'), true);
  assert.equal(calc('="alfa"=A2'), true);
});

test('sökfunktioner', () => {
  assert.equal(calc('=VLOOKUP("Gamma",A2:C5,2,FALSE)'), 2500);
  assert.equal(calc('=LETARAD("beta";A2:C5;3;FALSKT)'), 2);
  assert.equal(calc('=VLOOKUP("Saknas",A2:C5,2,FALSE)'), '#N/A');
  assert.equal(calc('=IFNA(VLOOKUP("Saknas",A2:C5,2,FALSE),0)'), 0);
  assert.equal(calc('=INDEX(B2:B5,MATCH("Gamma",A2:A5,0))'), 2500);
  assert.equal(calc('=XLOOKUP("Beta",A2:A5,C2:C5)'), 2);
  assert.equal(calc('=XLOOKUP("Nej",A2:A5,C2:C5,"saknas")'), 'saknas');
  assert.equal(calc('=MATCH(5,C2:C5,1)'), 1);
  assert.equal(calc('=ROWS(A2:C5)*COLUMNS(A2:C5)'), 12);
  assert.equal(calc('=ROW(B7)+COLUMN(B7)'), 9);
});

test('text', () => {
  assert.equal(calc('=LEFT(A2,2)&RIGHT(A2,1)'), 'Ala');
  assert.equal(calc('=UPPER(MID(A4,2,3))'), 'AMM');
  assert.equal(calc('=LEN(A2)'), 4);
  assert.equal(calc('=TRIM("  a   b ")'), 'a b');
  assert.equal(calc('=SUBSTITUTE("a-b-c","-","+")'), 'a+b+c');
  assert.equal(calc('=SUBSTITUTE("a-b-c","-","+",2)'), 'a-b+c');
  assert.equal(calc('=FIND("m",A4)'), 3);
  assert.equal(calc('=SEARCH("MM",A4)'), 3);
  assert.equal(calc('=TEXTJOIN(", ",TRUE,A2:A4)'), 'Alfa, Beta, Gamma');
  assert.equal(calc('=CONCAT(A2:A3)'), 'AlfaBeta');
  assert.equal(calc('=PROPER("anna-karin öberg")'), 'Anna-Karin Öberg');
  assert.equal(calc('=VALUE("1 240,5")'), 1240.5);
  assert.equal(calc('=TEXT(0.256,"0,0 %")'), '25,6 %');
  assert.equal(calc('=TEXT(1234.5,"# ##0,00")'), '1 234,50');
  assert.equal(calc('=TEXT(D2,"åååå-mm-dd")'), '2024-03-15');
  assert.equal(calc('=B2&" kr"'), '1200 kr');
});

test('datum: text som ser ut som ett datum räknas som datum', () => {
  assert.equal(calc('=YEAR(D2)'), 2024);
  assert.equal(calc('=MONTH(D3)&"-"&DAY(D3)'), '1-31');
  assert.equal(calc('=D3-D2'), 322);
  assert.equal(calc('=DAYS(D3,D2)'), 322);
  assert.equal(calc('=TEXT(EDATE(D3,1),"yyyy-mm-dd")'), '2025-02-28');
  assert.equal(calc('=TEXT(EOMONTH(D2,0),"yyyy-mm-dd")'), '2024-03-31');
  assert.equal(calc('=TEXT(DATE(2026,12,24),"yyyy-mm-dd")'), '2026-12-24');
  assert.equal(calc('=TEXT(TODAY(),"yyyy-mm-dd")'), '2026-12-09');
  assert.equal(calc('=ISOWEEKNUM(DATE(2026,12,9))'), 50);
  assert.equal(calc('=ISOWEEKNUM(DATE(2027,1,1))'), 53);
  assert.equal(calc('=WEEKDAY(DATE(2026,12,9),2)'), 3);
  assert.equal(calc('=DATEDIF(D2,D3,"M")'), 10);
  assert.equal(calc('=DATEDIF(D4,D2,"Y")'), 0);
  assert.equal(calc('=NETWORKDAYS(DATE(2026,12,7),DATE(2026,12,13))'), 5);
  assert.equal(calc('=D2>D4'), true);
});

test('finans', () => {
  assert.equal(calc('=ROUND(PMT(0.05/12,60,100000),2)'), -1887.12);
  assert.equal(calc('=ROUND(FV(0.05,10,-1000),2)'), 12577.89);
  assert.equal(calc('=ROUND(PV(0.05,10,-1000),2)'), 7721.73);
  assert.equal(calc('=ROUND(NPV(0.1,100,200,300),2)'), 481.59);
  const sheet = sheetOf('Kassa', [['Flöde', '=ROUND(IRR(A2:A5),4)'], [-1000], [400], [400], [400]], { header: false });
  assert.equal(new SheetCalc([sheet]).value(0, 0, 1), 0.097);
});

test('referenser mellan blad', () => {
  const priser = sheetOf('Priser 2026', [['Vara', 'Pris'], ['Kaffe', 35], ['Te', 28]]);
  assert.equal(calc("=SUM('Priser 2026'!B2:B3)", [priser]), 63);
  assert.equal(calc("=VLOOKUP(\"Te\",'Priser 2026'!A:B,2,FALSE)", [priser]), 28);
  assert.equal(calc('=Saknas!A1', [priser]), '#REF!');
});

test('cirkelreferenser och långa kedjor', () => {
  const circ = sheetOf('C', [['=B1+1', '=A1+1']], { header: false });
  const c = new SheetCalc([circ]);
  assert.deepEqual(c.value(0, 0, 0), { err: '#CIRC!' });
  // En löpande summa över 4 000 rader räknas utan att stacken tar slut.
  const rows: Array<Array<string | number>> = [['Tal', 'Löpande']];
  for (let i = 0; i < 4000; i++) rows.push([1, i === 0 ? '=A2' : `=B${i + 1}+A${i + 2}`]);
  const chain = new SheetCalc([sheetOf('K', rows)]);
  assert.equal(chain.value(0, 4000, 1), 4000);
  assert.equal(chain.issues().length, 0);
});

test('visning: format, datum och fel på svenska', () => {
  const s = sheetOf(
    'V',
    [
      ['Tal', 'Belopp', 'Andel', 'Datum', 'Formel'],
      [1234.5, 1200000, 0.256, '2026-01-31', '=B2*C2'],
      [7, 99.5, 0.5, '', '=D2+30'],
      ['text', '', '', '', '=1/0'],
      ['', '', '', '', '=A2>1000']
    ],
    {
      columns: [{ label: 'Tal', type: 'number' }, { label: 'Belopp', type: 'currency' }, { label: 'Andel', type: 'percent' }, { label: 'Datum', type: 'date' }, { label: 'Formel' }],
      formats: [{ range: 'E2', format: 'currency', decimals: 2 }]
    }
  );
  const c = new SheetCalc([s]);
  assert.equal(c.display(0, 0, 0), 'Tal');
  assert.equal(c.display(0, 1, 0), '1 234,50');
  assert.equal(c.display(0, 2, 0), '7');
  assert.equal(c.display(0, 1, 1), '1 200 000 kr');
  assert.equal(c.display(0, 2, 1), '99,50 kr');
  assert.equal(c.display(0, 1, 2), '25,6 %');
  assert.equal(c.display(0, 2, 2), '50 %');
  assert.equal(c.display(0, 1, 3), '2026-01-31');
  assert.equal(c.display(0, 1, 4), '307 200,00 kr');
  // Datum + dagar visas som datum fast cellen saknar eget format.
  assert.equal(c.display(0, 2, 4), '2026-03-02');
  assert.equal(c.display(0, 3, 4), '#DIVISION/0!');
  assert.equal(c.display(0, 4, 4), 'SANT');
  assert.equal(c.kind(0, 1, 3), 'number');
  assert.equal(c.kind(0, 3, 0), 'text');
  assert.deepEqual(c.issues(), [{ sheet: 'V', cell: 'E4', error: '#DIVISION/0!' }]);
  const stats = c.stats(0, { r1: 1, c1: 0, r2: 4, c2: 1 });
  assert.equal(stats.numbers, 4);
  assert.equal(stats.sum, 1234.5 + 7 + 1200000 + 99.5);
  assert.equal(stats.count, 5);
});

test('arbetsbudget: orimligt många områdesläsningar ger fel i stället för att hänga', () => {
  // 5 000 rader där varje rad summerar hela bladet (5 000 × 6 celler) — 150 M läsningar utan tak.
  const rows: Array<Array<string | number>> = [];
  for (let i = 0; i < 5000; i++) rows.push([1, 2, 3, 4, 5, '=SUM(A:E)']);
  const sheets = normalizeSheets([{ name: 'Stor', columns: ['a', 'b', 'c', 'd', 'e', 'f'].map((label) => ({ label })), rows }], 20);
  const calc = new SheetCalc(sheets);
  const started = Date.now();
  const first = calc.value(0, 1, 5);
  const last = calc.value(0, 5000, 5);
  assert.equal(first, 75_000);
  assert.deepEqual(last, { err: '#NUM!' });
  assert.ok(Date.now() - started < 8000);
});

test('NETTOARBETSDAGAR räknas i sluten form och stämmer med dag-för-dag', () => {
  const calc = new SheetCalc([
    sheetOf('D', [
      ['a', 'b'],
      ['=NETWORKDAYS("2026-12-07","2026-12-13")', '=NETWORKDAYS("2026-12-01","2026-12-31")'],
      ['=NETWORKDAYS("2026-12-12","2026-12-13")', '=NETWORKDAYS("2026-12-31","2026-12-01")'],
      ['=NETWORKDAYS("2026-12-21","2026-12-27",A6:A7)', '=NETWORKDAYS(1,73000)'],
      ['', ''],
      ['2026-12-24', ''],
      ['2026-12-26', '']
    ])
  ]);
  assert.equal(calc.value(0, 1, 0), 5);
  assert.equal(calc.value(0, 1, 1), 23);
  assert.equal(calc.value(0, 2, 0), 0);
  assert.equal(calc.value(0, 2, 1), -23);
  // Julafton (torsdag) räknas bort, annandagen (lördag) är redan helg.
  assert.equal(calc.value(0, 3, 0), 4);
  assert.equal(typeof calc.value(0, 3, 1), 'number');
});

test('textbyggen stannar vid taket i stället för att fylla minnet', () => {
  const calc = new SheetCalc([
    sheetOf('T', [
      ['a'],
      ['=SUBSTITUTE(REPT("a",32767),"a",REPT("bb",16000))'],
      ['=REPT("a",30000)&REPT("b",30000)'],
      ['=CONCAT(REPT("a",20000),REPT("b",20000))'],
      ['=SUBSTITUTE("a-b-c","-","+")']
    ])
  ]);
  assert.deepEqual(calc.value(0, 1, 0), { err: '#VALUE!' });
  assert.deepEqual(calc.value(0, 2, 0), { err: '#VALUE!' });
  assert.deepEqual(calc.value(0, 3, 0), { err: '#VALUE!' });
  assert.equal(calc.value(0, 4, 0), 'a+b+c');
});
