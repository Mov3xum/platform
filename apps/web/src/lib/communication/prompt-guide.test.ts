import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countPlaceholders, findPlaceholders, nextPlaceholder, previousPlaceholder, PROMPT_FORMULA } from './prompt-guide';

test('platshållare hittas i ordning', () => {
  const text = 'Gör en presentation om [ämne] för [målgrupp].';
  const found = findPlaceholders(text);
  assert.equal(found.length, 2);
  assert.equal(text.slice(found[0].start, found[0].end), '[ämne]');
  assert.equal(text.slice(found[1].start, found[1].end), '[målgrupp]');
  assert.equal(countPlaceholders(text), 2);
});

test('markdown-länkar, tomma och flerradiga hakparenteser är inte platshållare', () => {
  assert.equal(countPlaceholders('Se [vår webb](https://movexum.se) och [] samt [rad\nbrytning]'), 0);
  assert.equal(countPlaceholders('Ingen hakparentes alls'), 0);
});

test('nästa och föregående platshållare utgår från markören', () => {
  const text = 'A [ett] B [två] C';
  const first = nextPlaceholder(text, 0);
  assert.deepEqual(first, { start: 2, end: 7 });
  const second = nextPlaceholder(text, first!.end);
  assert.equal(text.slice(second!.start, second!.end), '[två]');
  assert.equal(nextPlaceholder(text, second!.end), null);
  assert.deepEqual(previousPlaceholder(text, second!.start), first);
  assert.equal(previousPlaceholder(text, first!.start), null);
});

test('formeln har fem delar med etikett och förklaring', () => {
  assert.equal(PROMPT_FORMULA.length, 5);
  for (const p of PROMPT_FORMULA) assert.ok(p.label && p.hint);
});
