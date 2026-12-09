import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustFormula,
  canonicalizeFormula,
  dropSheetInFormula,
  formulaRefs,
  isSafeFormula,
  localizeFormula,
  parseFormula,
  parseUserFormula,
  renameSheetInFormula,
  shiftFormula
} from './formula';
import { canonicalFunction, FUNCTION_CATALOG, suggestFunctions } from './function-names';
import { FUNCTIONS } from './functions';

const same = () => true;

test('svensk och engelsk form ger samma kanoniska formel', () => {
  assert.equal(canonicalizeFormula('=SUMMA(B2:B10)'), '=SUM(B2:B10)');
  assert.equal(canonicalizeFormula('=summa(b2:b10)'), '=SUM(B2:B10)');
  assert.equal(canonicalizeFormula('=OM(A1>5;"Ja";"Nej")'), '=IF(A1>5,"Ja","Nej")');
  assert.equal(canonicalizeFormula('=A1*1,5'), '=A1*1.5');
  assert.equal(canonicalizeFormula('=AVRUNDA(A1*1,25;2)'), '=ROUND(A1*1.25,2)');
  assert.equal(canonicalizeFormula('=SUM(1,5)'), '=SUM(1,5)');
  assert.equal(canonicalizeFormula('=LETARAD(A2;Priser!A:C;3;FALSKT)'), '=VLOOKUP(A2,Priser!A:C,3,FALSE)');
  assert.equal(canonicalizeFormula("='Blad 2'!B3+Q1!A1"), "='Blad 2'!B3+'Q1'!A1");
  assert.equal(canonicalizeFormula('=-2^2'), '=-2^2');
  assert.equal(canonicalizeFormula('=50%*A1'), '=50%*A1');
  assert.equal(canonicalizeFormula('=$A$1+B$2+$C3'), '=$A$1+B$2+$C3');
});

test('visning på svenska: namn, semikolon och decimalkomma', () => {
  assert.equal(localizeFormula('=SUM(B2:B10)'), '=SUMMA(B2:B10)');
  assert.equal(localizeFormula('=IF(A1>1.5,"Ja",TRUE)'), '=OM(A1>1,5;"Ja";SANT)');
  assert.equal(localizeFormula('=IFERROR(VLOOKUP(A2,B:C,2,FALSE),0)'), '=OMFEL(LETARAD(A2;B:C;2;FALSKT);0)');
  // Rundtur: det användaren ser kan skrivas in igen.
  for (const f of ['=SUM(B2:B10)/COUNT(B2:B10)', '=IF(AND(A1>0,B1<2.5),"x","y")', '=ROUND(A1*0.25,2)']) {
    assert.equal(canonicalizeFormula(localizeFormula(f)), f);
  }
});

test('en formel som inte går att tolka lämnas som den skrevs', () => {
  assert.equal(canonicalizeFormula('=SUM(A1'), '=SUM(A1');
  assert.equal(parseFormula('SUM(A1', 'en').ok, false);
  assert.equal(parseUserFormula('A1+').ok, false);
  assert.equal(parseUserFormula('"oavslutad').ok, false);
  assert.equal(canonicalizeFormula('='), '=');
  assert.equal(canonicalizeFormula('inte en formel'), 'inte en formel');
});

test('relativa referenser flyttas, låsta står kvar', () => {
  assert.equal(shiftFormula('=A1+$B$2+C$3+$D4', 2, 1), '=B3+$B$2+D$3+$D6');
  assert.equal(shiftFormula('=SUM(A1:A5)', 0, 2), '=SUM(C1:C5)');
  assert.equal(shiftFormula('=A1', -1, 0), '=#REF!');
  assert.equal(shiftFormula('=SUM(B:B)', 3, 1), '=SUM(C:C)');
  assert.equal(shiftFormula('=Blad2!A1', 1, 1), '=Blad2!B2');
});

test('infoga och ta bort rader skriver om referenserna', () => {
  const ins = (f: string, at: number, count: number, host?: { r: number; c: number }) =>
    adjustFormula(f, { axis: 'row', at, count, targets: same, host });
  assert.equal(ins('=A5', 2, 1), '=A6');
  assert.equal(ins('=A2', 2, 1), '=A2'); // rad 2 har index 1 — ligger före infogningen
  assert.equal(ins('=SUM(A2:A5)', 3, 2), '=SUM(A2:A7)');
  // En summa direkt under området följer med när en rad läggs till sist i det.
  assert.equal(ins('=SUM(A2:A5)', 5, 1, { r: 5, c: 0 }), '=SUM(A2:A6)');
  assert.equal(ins('=SUM(A2:A5)', 5, 1), '=SUM(A2:A5)');
  assert.equal(ins('=A5', 2, -1), '=A4');
  assert.equal(ins('=A3', 2, -1), '=#REF!');
  assert.equal(ins('=SUM(A2:A5)', 2, -2), '=SUM(A2:A3)');
  assert.equal(ins('=SUM(A2:A5)', 1, -4), '=SUM(#REF!)');
  assert.equal(ins('=SUM(A:A)', 2, 1), '=SUM(A:A)');
});

test('infoga och ta bort kolumner', () => {
  const col = (f: string, at: number, count: number) => adjustFormula(f, { axis: 'col', at, count, targets: same });
  assert.equal(col('=C1', 1, 1), '=D1');
  assert.equal(col('=SUM(A1:C1)', 1, 1), '=SUM(A1:D1)');
  assert.equal(col('=B1', 1, -1), '=#REF!');
  assert.equal(col('=SUM(B:D)', 2, -1), '=SUM(B:C)');
});

test('bara referenser till bladet som ändras skrivs om', () => {
  const onlyOther = (sheet: string | undefined) => sheet?.toLowerCase() === 'data';
  assert.equal(adjustFormula('=A5+Data!A5', { axis: 'row', at: 2, count: 1, targets: onlyOther }), '=A5+Data!A6');
});

test('bladnamn byts och tas bort i referenser', () => {
  assert.equal(renameSheetInFormula('=Data!A1+data!B2+Annat!C3', 'Data', 'Bolag 2026'), "='Bolag 2026'!A1+'Bolag 2026'!B2+Annat!C3");
  assert.equal(dropSheetInFormula('=Data!A1+B2', 'data'), '=#REF!+B2');
});

test('referenserna i en formel kan plockas ut', () => {
  const refs = formulaRefs('=SUMMA(B2:B5)+Blad2!C1');
  assert.equal(refs.length, 2);
  assert.deepEqual(refs[0].a, { r: 1, c: 1, absR: false, absC: false });
  assert.equal(refs[1].sheet, 'Blad2');
});

test('bara formler med kända funktioner skrivs som formler till filen', () => {
  assert.equal(isSafeFormula('=SUM(A1:A5)*1.25'), true);
  assert.equal(isSafeFormula('=IF(A1>0,"ja","nej")'), true);
  assert.equal(isSafeFormula('=WEBSERVICE("https://exempel.se/?"&A1)'), false);
  assert.equal(isSafeFormula('=HYPERLINK("https://exempel.se","klicka")'), false);
  assert.equal(isSafeFormula("=cmd|'/c calc'!A1"), false);
  assert.equal(isSafeFormula('=[bok.xlsx]Blad1!A1'), false);
  assert.equal(isSafeFormula('=OKANT+1'), false);
  assert.equal(isSafeFormula('=SUM(A1'), false);
  assert.equal(isSafeFormula('text'), false);
});

test('katalogen: varje funktion har svenskt namn och en implementation', () => {
  const lazy = new Set(['IF', 'IFERROR', 'IFNA', 'IFS', 'CHOOSE', 'SWITCH', 'ROW', 'COLUMN']);
  const en = new Set<string>();
  const sv = new Set<string>();
  for (const f of FUNCTION_CATALOG) {
    assert.ok(!en.has(f.en), `dubblerad ${f.en}`);
    assert.ok(!sv.has(f.sv), `dubblerat svenskt namn ${f.sv}`);
    en.add(f.en);
    sv.add(f.sv);
    assert.ok(f.desc.length > 5);
    assert.ok(lazy.has(f.en) || typeof FUNCTIONS[f.en] === 'function', `${f.en} saknar implementation`);
    assert.equal(canonicalFunction(f.sv), f.en);
    assert.equal(canonicalFunction(f.en.toLowerCase()), f.en);
  }
  for (const name of Object.keys(FUNCTIONS)) assert.ok(en.has(name), `${name} saknas i katalogen`);
  assert.equal(canonicalFunction('STDAV.S'), 'STDEV');
  assert.equal(canonicalFunction('WEBSERVICE'), null);
  assert.equal(suggestFunctions('SUM')[0].sv, 'SUMMA');
  assert.ok(suggestFunctions('let').some((f) => f.en === 'VLOOKUP'));
});
