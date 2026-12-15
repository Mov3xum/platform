import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finderWords, foldSearchText, moveFinderIndex, searchStartups } from './startup-finder';

const rows = [
  { id: '1', name: 'Actsport AB', phase: 'LEAD', status: 'Aktiv' },
  { id: '2', name: 'AdMetals - Advanced Metals', phase: 'LEAD', status: 'Aktiv' },
  { id: '3', name: 'Ängels network AB', phase: 'INCUBATION', status: 'Aktiv' },
  { id: '4', name: 'Best 2 Clean Sweden AB', phase: 'LEAD', status: 'Pausad' },
  { id: '5', name: 'Agroclimate Sweden AB', phase: 'INCUBATION', status: 'Alumn' }
];

const names = (q: string) => searchStartups(rows, q).map((r) => r.name);

test('tom fråga ger inga träffar', () => {
  assert.deepEqual(names(''), []);
  assert.deepEqual(names('   '), []);
});

test('söker utan hänsyn till versaler och diakritik', () => {
  assert.equal(foldSearchText('  ÄNGELS '), 'angels');
  assert.deepEqual(names('angels'), ['Ängels network AB']);
  assert.deepEqual(names('ÄNG'), ['Ängels network AB']);
});

test('namn som börjar med frågan kommer först, sedan ordstart, sedan övriga', () => {
  assert.deepEqual(names('sweden'), ['Agroclimate Sweden AB', 'Best 2 Clean Sweden AB']);
  assert.deepEqual(names('a').slice(0, 4), [
    'Actsport AB',
    'AdMetals - Advanced Metals',
    'Agroclimate Sweden AB',
    'Ängels network AB'
  ]);
  // "metals" står inte först i något namn men börjar ett ord.
  assert.deepEqual(names('metals'), ['AdMetals - Advanced Metals']);
});

test('varje sökord måste matcha — namn, fas eller status', () => {
  assert.deepEqual(names('sweden clean'), ['Best 2 Clean Sweden AB']);
  assert.deepEqual(names('sweden alumn'), ['Agroclimate Sweden AB']);
  assert.deepEqual(names('incubation'), ['Agroclimate Sweden AB', 'Ängels network AB']);
  assert.deepEqual(names('finns inte'), []);
});

test('träff i namnet går före träff bara på fas eller status', () => {
  const mixed = [
    { id: 'a', name: 'Zeta', phase: 'LEAD', status: 'Aktiv' },
    { id: 'b', name: 'Lead Factory', phase: 'INCUBATION', status: 'Aktiv' }
  ];
  assert.deepEqual(
    searchStartups(mixed, 'lead').map((r) => r.id),
    ['b', 'a']
  );
});

test('högst åtta sökord', () => {
  assert.equal(finderWords('a b c d e f g h i j').length, 8);
});

test('markeringen stannar i listans ändar', () => {
  assert.equal(moveFinderIndex(0, -1, 5), 0);
  assert.equal(moveFinderIndex(4, 1, 5), 4);
  assert.equal(moveFinderIndex(2, 1, 5), 3);
  assert.equal(moveFinderIndex(3, 1, 0), 0);
});
