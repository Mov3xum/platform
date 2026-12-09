import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canPointAt, cellCss, editText, enclosingFunction, fitColumnWidth, functionPrefixAt, jumpToEdge, pasteTiles } from './grid-ui';

test('texten man redigerar', () => {
  assert.equal(editText(1240.5, { format: 'number' }), '1240,5');
  assert.equal(editText(0.256, { format: 'percent' }), '25,6%');
  assert.equal(editText('=SUM(B2:B5)*1.5', { format: 'general' }), '=SUMMA(B2:B5)*1,5');
  assert.equal(editText('2026-12-09', { format: 'date' }), '2026-12-09');
  assert.equal(editText('=SUM(', { format: 'general' }), '=SUM(');
});

test('Ctrl+pil hoppar till kanten av dataområdet', () => {
  const data = new Set(['0,0', '1,0', '2,0', '5,0', '0,3']);
  const filled = (r: number, c: number) => data.has(`${r},${c}`);
  const b = { rows: 10, cols: 6 };
  assert.deepEqual(jumpToEdge(filled, { r: 0, c: 0 }, 1, 0, b), { r: 2, c: 0 });
  assert.deepEqual(jumpToEdge(filled, { r: 2, c: 0 }, 1, 0, b), { r: 5, c: 0 });
  assert.deepEqual(jumpToEdge(filled, { r: 5, c: 0 }, 1, 0, b), { r: 9, c: 0 });
  assert.deepEqual(jumpToEdge(filled, { r: 0, c: 0 }, 0, 1, b), { r: 0, c: 3 });
  assert.deepEqual(jumpToEdge(filled, { r: 0, c: 0 }, -1, 0, b), { r: 0, c: 0 });
});

test('klick ger en referens bara där en formel väntar på en', () => {
  assert.equal(canPointAt('='), true);
  assert.equal(canPointAt('=SUMMA('), true);
  assert.equal(canPointAt('=A1+'), true);
  assert.equal(canPointAt('=OM(A1>2; '), true);
  assert.equal(canPointAt('=A1'), false);
  assert.equal(canPointAt('text'), false);
  assert.equal(canPointAt(''), false);
});

test('funktionsnamn vid markören', () => {
  assert.equal(functionPrefixAt('=SUM'), 'SUM');
  assert.equal(functionPrefixAt('=A1+let'), 'let');
  assert.equal(functionPrefixAt('=SUMMA(B2'), '');
  assert.equal(functionPrefixAt('text'), '');
  assert.equal(enclosingFunction('=OM(A1>2;'), 'OM');
  assert.equal(enclosingFunction('=OM(SUMMA(A1:A3)>2;'), 'OM');
  assert.equal(enclosingFunction('=OM(SUMMA(A1:'), 'SUMMA');
  assert.equal(enclosingFunction('=A1+2'), '');
  assert.equal(enclosingFunction('=OM(A1=")";'), 'OM');
});

test('kolumnbredd, urklipp som upprepas och cellens stil', () => {
  assert.equal(fitColumnWidth([]), 110);
  assert.equal(fitColumnWidth([4, 20]), 170);
  assert.equal(fitColumnWidth([900]), 600);
  assert.deepEqual(pasteTiles({ r1: 0, c1: 0, r2: 5, c2: 1 }, 2, 1), { rows: 3, cols: 2 });
  assert.deepEqual(pasteTiles({ r1: 0, c1: 0, r2: 4, c2: 0 }, 2, 1), { rows: 1, cols: 1 });
  assert.deepEqual(pasteTiles({ r1: 0, c1: 0, r2: 0, c2: 0 }, 3, 3), { rows: 1, cols: 1 });
  assert.deepEqual(cellCss({ bold: true, underline: true, fill: '#ebfafc', border: 'br', wrap: true }), {
    fontWeight: '700',
    textDecoration: 'underline',
    backgroundColor: '#ebfafc',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    borderBottomColor: '#121212',
    borderRightColor: '#121212'
  });
  assert.deepEqual(cellCss(undefined), {});
});
