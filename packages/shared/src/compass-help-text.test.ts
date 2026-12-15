import { test } from 'node:test';
import assert from 'node:assert/strict';
import { helpTextLines } from './compass-help-text';

test('tom text ger inga rader', () => {
  assert.deepEqual(helpTextLines(''), []);
  assert.deepEqual(helpTextLines('   '), []);
  assert.deepEqual(helpTextLines(null), []);
  assert.deepEqual(helpTextLines(undefined), []);
});

test('en mening eller en ensam fråga är en rad', () => {
  assert.deepEqual(helpTextLines('Beskriv kort vad idén går ut på.'), ['Beskriv kort vad idén går ut på.']);
  assert.deepEqual(helpTextLines('Vilket problem löser ni?'), ['Vilket problem löser ni?']);
  assert.deepEqual(helpTextLines('Har ni ett team? Berätta kort.'), ['Har ni ett team? Berätta kort.']);
});

test('flera delfrågor på en rad delas efter varje frågetecken', () => {
  assert.deepEqual(
    helpTextLines('Vilket problem löser ni? Vem har problemet? Hur löser de det i dag?'),
    ['Vilket problem löser ni?', 'Vem har problemet?', 'Hur löser de det i dag?']
  );
  // En inledande mening följer med första frågan; det som står efter sista
  // frågan får en egen rad.
  assert.deepEqual(
    helpTextLines('Tänk på kunden. Vem betalar? Vad kostar det i dag? Svara kort.'),
    ['Tänk på kunden. Vem betalar?', 'Vad kostar det i dag?', 'Svara kort.']
  );
  assert.deepEqual(helpTextLines('Finns det konkurrenter? Är marknaden stor? 3 exempel räcker.'), [
    'Finns det konkurrenter?',
    'Är marknaden stor?',
    '3 exempel räcker.'
  ]);
});

test('frågetecken mitt i en mening delar inte raden', () => {
  assert.deepEqual(helpTextLines('Vad (om något?) har ni testat? Hur gick det?'), [
    'Vad (om något?) har ni testat?',
    'Hur gick det?'
  ]);
});

test('egna radbrytningar gäller och inget annat delas', () => {
  assert.deepEqual(helpTextLines('Problemet? Kunden?\nLösningen i dag?'), ['Problemet? Kunden?', 'Lösningen i dag?']);
  assert.deepEqual(helpTextLines('Rad ett\r\n\r\n  Rad två  \n'), ['Rad ett', 'Rad två']);
});
