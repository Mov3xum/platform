import test from 'node:test';
import assert from 'node:assert/strict';
import {
  citedSourceNumbers,
  collectThreadSources,
  parseLiveSources,
  registerSources,
  renumberCitations,
  selectTurnSources,
  sourceNumber,
  splitSourcesForDisplay,
  type WebSearchSourceRef
} from './chat-sources';

const src = (url: string, n?: number): WebSearchSourceRef => ({ title: url, url, ...(n ? { n } : {}) });

test('citedSourceNumbers: enstaka, grupper och intill varandra — inte länkar', () => {
  assert.deepEqual(citedSourceNumbers('A [3]. B [1, 2]. C [3][5]. D [2; 7]'), [3, 1, 2, 5, 7]);
  assert.deepEqual(citedSourceNumbers('Se [1](https://x.se) och [text](https://y.se)'), []);
  assert.deepEqual(citedSourceNumbers('År [2024] och [0]'), []);
  assert.deepEqual(citedSourceNumbers(''), []);
});

test('registerSources: nya källor får nästa nummer, kända behåller sitt', () => {
  const registry = [src('https://scb.se/a', 1), src('https://uc.se/b', 2)];
  const numbers = registerSources(registry, [
    src('https://vinnova.se/c'),
    src('https://SCB.se/a/'),
    src('https://almi.se/d')
  ]);
  assert.deepEqual(numbers, [3, 1, 4]);
  assert.equal(registry.length, 4);
  assert.deepEqual(registry.map((r) => r.n), [1, 2, 3, 4]);
});

test('registerSources: tomt register börjar på 1; luckor i numren fylls inte', () => {
  const empty: WebSearchSourceRef[] = [];
  assert.deepEqual(registerSources(empty, [src('https://a.se'), src('https://b.se')]), [1, 2]);
  const gap = [src('https://a.se', 2), src('https://b.se', 9)];
  assert.deepEqual(registerSources(gap, [src('https://c.se')]), [10]);
});

test('renumberCitations: lokala markörer blir trådens nummer i ett svep', () => {
  // [1]→2 och [2]→1 får inte kedjas.
  assert.equal(renumberCitations('A [1]. B [2]. C [1, 2].', [2, 1]), 'A [2]. B [1]. C [2, 1].');
  // Årtal är ingen markör. En markör utan källa tas bort — annars läses den
  // som en hänvisning till en annan källa i tråden.
  assert.equal(renumberCitations('År [2024], källa [3].', [5, 6]), 'År [2024], källa.');
  assert.equal(renumberCitations('Samma [1, 2]', [4, 4]), 'Samma [4]');
  assert.equal(renumberCitations('Utan källor [1].', []), 'Utan källor.');
});

test('collectThreadSources: bara numrerade källor ur assistentens svar', () => {
  const sources = collectThreadSources([
    { role: 'user', sources: [src('https://x.se', 9)] },
    { role: 'assistant', sources: [src('javascript:alert(1)', 8)] },
    { role: 'assistant', sources: [src('https://b.se', 2), src('https://a.se', 1)] },
    { role: 'assistant', sources: [src('https://gammal.se')] },
    { role: 'assistant', sources: [src('https://a.se', 1), src('https://c.se', 3)] }
  ]);
  assert.deepEqual(sources.map((s) => s.n), [1, 2, 3]);
});

test('selectTurnSources: turens sökta källor + äldre som svaret hänvisar till', () => {
  const registry = [src('https://a.se', 1), src('https://b.se', 2), src('https://c.se', 3), src('https://d.se', 4)];
  const picked = selectTurnSources('Enligt [1] och [4].', registry, new Set([3, 4]));
  assert.deepEqual(picked.map((s) => s.n), [1, 3, 4]);
  assert.deepEqual(selectTurnSources('Inget.', registry, []), []);
  // Ett påhittat nummer ger ingen källa.
  assert.deepEqual(selectTurnSources('Se [9].', registry, []), []);
});

test('splitSourcesForDisplay: citerade först, övriga för sig — aldrig dolda', () => {
  const sources = [src('https://a.se', 1), src('https://b.se', 2), src('https://c.se', 3)];
  const split = splitSourcesForDisplay('Uppgift [2].', sources);
  assert.deepEqual(split.cited.map((v) => v.n), [2]);
  assert.deepEqual(split.other.map((v) => v.n), [1, 3]);
  // Inga hänvisningar i texten ⇒ alla visas.
  const all = splitSourcesForDisplay('Utan nummer.', sources);
  assert.equal(all.cited.length, 3);
  assert.equal(all.other.length, 0);
  // Äldre meddelanden utan nummer: listans ordning, alla visas.
  const legacy = splitSourcesForDisplay('Text [1].', [src('https://a.se'), src('https://b.se')]);
  assert.deepEqual(legacy.cited.map((v) => v.n), [1, 2]);
  assert.deepEqual(splitSourcesForDisplay('x', undefined), { cited: [], other: [] });
  // En adress som inte är http(s) visas aldrig.
  assert.deepEqual(splitSourcesForDisplay('x', [src('javascript:alert(1)', 1)]), { cited: [], other: [] });
});

test('sourceNumber: sparat nummer, annars platsen i listan', () => {
  assert.equal(sourceNumber(src('https://a.se', 7), 0), 7);
  assert.equal(sourceNumber(src('https://a.se'), 2), 3);
});

test('parseLiveSources: bara http(s), kapade texter, skräp släpps', () => {
  const parsed = parseLiveSources([
    { title: 'SCB', url: 'https://scb.se/x', source: 'scb.se', n: 3 },
    { title: 'js', url: 'javascript:alert(1)' },
    { url: 'https://utan-titel.se' },
    null,
    'text',
    { title: 'n', url: 'https://n.se', n: 'tre' }
  ]);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], { title: 'SCB', url: 'https://scb.se/x', source: 'scb.se', n: 3 });
  assert.equal(parsed[1].title, 'https://utan-titel.se');
  assert.equal(parsed[2].n, undefined);
  assert.deepEqual(parseLiveSources('nope'), []);
});
