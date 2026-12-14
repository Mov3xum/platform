import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLawCitations, findLawSections, searchLaw, type LawDocument } from '@platform/shared';

// Lagtexten som maskningsassistenten svarar ur (CLAUDE.md § 71.8). Testet
// låser att filerna är hela: fel i hämtningen ska fälla bygget, inte ge en
// assistent som svarar ur en halv lag.
const here = dirname(fileURLToPath(import.meta.url));
const load = (name: string) => JSON.parse(readFileSync(join(here, 'law', 'data', `${name}.json`), 'utf8')) as LawDocument;
const osl = load('osl');
const tf = load('tf');
const osf = load('osf');
const TODAY = '2026-12-14';

test('OSL är hel: 44 kapitel i ordning och källuppgifter', () => {
  assert.deepEqual(
    osl.chapters.map((c) => c.key),
    Array.from({ length: 44 }, (_, i) => String(i + 1))
  );
  assert.ok(osl.sections.length >= 650);
  assert.equal(osl.sfs, '2009:400');
  assert.match(osl.amendedThrough, /^t\.o\.m\. SFS \d{4}:\d+/);
  assert.match(osl.sourceUrl, /^https:\/\/data\.riksdagen\.se\//);
  assert.match(osl.fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
  // Inga paragrafer utan text, och ingen markering kvar i texten.
  for (const s of osl.sections) {
    assert.ok(s.text.length > 10, s.id);
    assert.doesNotMatch(s.text, /\/[^/\n]*[UI]:\d{4}-\d{2}-\d{2}/, s.id);
  }
});

test('paragraferna som anbud oftast rör finns med rätt innehåll', () => {
  const get = (c: string, s: string) => findLawSections(osl, c, s, TODAY)[0];
  assert.match(get('31', '16').text, /affärsförbindelse med en myndighet, om det av särskild anledning kan antas att den enskilde lider skada/);
  assert.equal(get('31', '16').heading.endsWith('Affärsförbindelse med myndighet'), true);
  assert.match(get('19', '3').text, /^3 § Sekretess gäller för uppgift som hänför sig till ärende om förvärv/);
  assert.match(get('21', '7').text, /personuppgift/);
  assert.match(get('18', '8').text, /säkerhets- eller bevakningsåtgärd/);
  assert.match(get('10', '2a').text, /tekniskt bearbeta eller tekniskt lagra/);
  assert.equal(findLawSections(osl, '31', '99', TODAY).length, 0);
});

test('TF 2 kap. och OSF finns i underlaget', () => {
  assert.deepEqual(tf.chapters.map((c) => c.key), ['2']);
  assert.match(findLawSections(tf, '2', '18', TODAY)[0].text, /efterforska vem denne är/);
  assert.ok(osf.sections.length >= 10);
  assert.ok(osf.sections.every((s) => s.chapter === '0'));
});

test('sökning och kontroll av hänvisningar fungerar mot den riktiga lagtexten', () => {
  const hits = searchLaw([osl, tf, osf], 'affärsförbindelse myndighet skada', TODAY, 5);
  assert.ok(hits.some((h) => h.label === 'OSL 31 kap. 16 §'));
  const check = checkLawCitations('Se OSL 31 kap. 16 §, 19 kap. 3 § och 31 kap. 99 § samt TF 2 kap. 18 §.', [osl, tf, osf], TODAY);
  assert.deepEqual(check.found.map((f) => f.label), ['OSL 31 kap. 16 §', 'OSL 19 kap. 3 §', 'TF 2 kap. 18 §']);
  assert.deepEqual(check.missing, ['OSL 31 kap. 99 §']);
});
