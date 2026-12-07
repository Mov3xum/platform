import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModelJson, repairTruncatedJson } from './model-json';

test('parseModelJson: komplett objekt, även med kodstaket och text runt om', () => {
  assert.deepEqual(parseModelJson('{"a":1}'), { value: { a: 1 }, complete: true });
  assert.deepEqual(parseModelJson('Här:\n```json\n{"a":{"b":[1,2]}}\n```\nKlart.'), { value: { a: { b: [1, 2] } }, complete: true });
});

test('parseModelJson: inget objekt ⇒ null', () => {
  assert.equal(parseModelJson(''), null);
  assert.equal(parseModelJson('inget json här'), null);
  assert.equal(parseModelJson('[1,2,3]'), null);
  assert.equal(parseModelJson('{"trasig": '), null);
  assert.equal(parseModelJson('{'), null);
});

test('avklippt mitt i en sträng: allt före den avklippta strängen räddas', () => {
  const full = JSON.stringify({
    companySummary: 'Bolaget gör X.',
    selectedAspects: [
      { code: 'OWN-ENV-01', name: 'Klimat', rationale: 'Viktigt eftersom…', evidence: [{ note: 'n1', excerpt: null }] },
      { code: 'OWN-SOC-01', name: 'Arbetsvillkor', rationale: 'En lång motivering som kapas här någonstans i mitten' }
    ],
    warnings: ['w']
  });
  const cut = full.slice(0, full.indexOf('kapas här'));
  const parsed = parseModelJson(cut);
  assert.ok(parsed);
  assert.equal(parsed.complete, false);
  const aspects = parsed.value.selectedAspects as Array<Record<string, unknown>>;
  assert.equal(parsed.value.companySummary, 'Bolaget gör X.');
  assert.equal(aspects.length, 2);
  assert.equal(aspects[0].rationale, 'Viktigt eftersom…');
  assert.equal(aspects[1].name, 'Arbetsvillkor');
  assert.equal(aspects[1].rationale, undefined);
  assert.equal(parsed.value.warnings, undefined);
});

test('avklippt på olika ställen ger alltid giltig JSON eller null — aldrig ett undantag', () => {
  const full = JSON.stringify({
    a: 'text med "citat" och \\ bakstreck',
    n: -12.5,
    t: true,
    z: null,
    list: [1, 2, { k: 'v', inner: ['x', 'y'] }],
    obj: { deep: { deeper: [false, 'slut'] } }
  });
  for (let i = 1; i < full.length; i++) {
    const r = repairTruncatedJson(full.slice(0, i));
    if (r !== null) assert.equal(typeof r, 'object');
  }
  // Nära slutet ska nästan allt vara kvar.
  const near = repairTruncatedJson(full.slice(0, full.length - 3)) as Record<string, unknown>;
  assert.equal(near.n, -12.5);
  assert.deepEqual((near.list as unknown[]).length, 3);
});

test('avklippt tal eller nyckelord tas inte med som värde', () => {
  assert.deepEqual(repairTruncatedJson('{"a":1,"b":12'), { a: 1 });
  assert.deepEqual(repairTruncatedJson('{"a":1,"b":tru'), { a: 1 });
  assert.deepEqual(repairTruncatedJson('{"a":1,"b"'), { a: 1 });
  assert.deepEqual(repairTruncatedJson('{"a":[1,2,'), { a: [1, 2] });
});
