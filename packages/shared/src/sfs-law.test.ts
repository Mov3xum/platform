import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkLawCitations,
  extractLawCitations,
  findLawSections,
  lawChapterOutline,
  lawSectionInForce,
  lawSectionLabel,
  lawSectionRef,
  normalizeLawKey,
  parseSfsText,
  searchLaw
} from './sfs-law.ts';

const RAW = `Exempellag (2099:1)

SFS nr:     2099:1
Utfärdad:   2099-01-01
Ändrad:     t.o.m. SFS 2099:55
Källa: Regeringskansliet / Lagrummet


AVDELNING I. INLEDNING

1 kap. Lagens innehåll

1 § Denna lag innehåller bestämmelser om
handläggning. Se även 2 kap. 3 § i denna lag.

Lagen består av två kapitel.

2 § Den första avdelningen innehåller

1. inledande bestämmelser, och

2. definitioner.
Lag (2099:10).

2 kap. Sekretess till skydd för enskild i verksamhet som rör
upphandling, m.m.

Affärsförbindelse med myndighet

1 § /Upphör att gälla U:2100-01-01/
Sekretess gäller för uppgift om en enskilds affärs- eller
driftförhållanden, om det kan antas att den enskilde lider
skada om uppgiften röjs.

1 § /Träder i kraft I:2100-01-01/
Sekretess gäller för uppgift om en enskilds affärs- eller
driftförhållanden, om det av särskild anledning kan antas att
den enskilde lider skada.

Upphandling m.m.

2 a § Sekretess gäller för uppgift som hänför sig till ärende
om upphandling.

Övergångsbestämmelser

2099:1
1. Denna lag träder i kraft den 1 januari 2099.
`;

const meta = { key: 'osl', shortName: 'OSL', sourceUrl: 'https://example.test/x', fetchedAt: '2099-02-01' };

test('parseSfsText: kapitel, paragrafer, rubriker och huvud', () => {
  const doc = parseSfsText(RAW, meta);
  assert.equal(doc.title, 'Exempellag (2099:1)');
  assert.equal(doc.sfs, '2099:1');
  assert.equal(doc.amendedThrough, 't.o.m. SFS 2099:55');
  assert.deepEqual(
    doc.chapters.map((c) => [c.key, c.title, c.part]),
    [
      ['1', 'Lagens innehåll', 'AVDELNING I. INLEDNING'],
      ['2', 'Sekretess till skydd för enskild i verksamhet som rör upphandling, m.m.', 'AVDELNING I. INLEDNING']
    ]
  );
  assert.deepEqual(
    doc.sections.map((s) => s.id),
    ['1:1', '1:2', '2:1', '2:1', '2:2a']
  );
  // Hårt brutna rader fogas ihop; stycken skiljs med tom rad.
  assert.equal(doc.sections[0].text, '1 § Denna lag innehåller bestämmelser om handläggning. Se även 2 kap. 3 § i denna lag.\n\nLagen består av två kapitel.');
  // Punktlistan och ändringsnoten hör till paragrafen.
  assert.match(doc.sections[1].text, /1\. inledande bestämmelser, och\n\n2\. definitioner\. Lag \(2099:10\)\.$/);
  // Rubriken ovanför hamnar på paragrafen — inte i föregående paragrafs text.
  assert.equal(doc.sections[2].heading, 'Affärsförbindelse med myndighet');
  assert.equal(doc.sections[4].heading, 'Upphandling m.m.');
  assert.doesNotMatch(doc.sections[3].text, /Upphandling m\.m\./);
  // Övergångsbestämmelserna tolkas inte som paragrafer.
  assert.ok(!doc.sections.some((s) => /träder i kraft den 1 januari/.test(s.text)));
});

test('parseSfsText: två lydelser av samma paragraf bär sina datum', () => {
  const doc = parseSfsText(RAW, meta);
  const [now, later] = doc.sections.filter((s) => s.id === '2:1');
  assert.equal(now.expires, '2100-01-01');
  assert.equal(later.effective, '2100-01-01');
  assert.doesNotMatch(now.text, /U:2100/);
  assert.equal(lawSectionInForce(now, '2099-06-01'), true);
  assert.equal(lawSectionInForce(later, '2099-06-01'), false);
  assert.equal(lawSectionInForce(now, '2100-01-01'), false);
  assert.equal(lawSectionInForce(later, '2100-01-01'), true);
  // Den gällande lydelsen kommer först.
  assert.equal(findLawSections(doc, '2', '1', '2099-06-01')[0].expires, '2100-01-01');
  assert.equal(findLawSections(doc, '2', '1', '2100-03-01')[0].effective, '2100-01-01');
  assert.deepEqual(findLawSections(doc, '2', '99', '2099-06-01'), []);
});

test('parseSfsText: only begränsar till valda kapitel, och lag utan kapitel får kapitel 0', () => {
  const only = parseSfsText(RAW, { ...meta, only: ['2'] });
  assert.deepEqual(only.chapters.map((c) => c.key), ['2']);
  assert.ok(only.sections.every((s) => s.chapter === '2'));
  const flat = parseSfsText('Förordning (2099:2)\n\nSFS nr: 2099:2\nÄndrad: t.o.m. SFS 2099:3\nKälla: x\n\nInledning\n\n1 § Första.\n\n2 § Andra.\n\nBilaga\n\nTabell', {
    ...meta,
    key: 'osf',
    shortName: 'OSF'
  });
  assert.deepEqual(flat.sections.map((s) => s.id), ['0:1', '0:2']);
  assert.equal(lawSectionLabel(flat, flat.sections[0]), 'OSF 1 §');
});

test('nycklar och etiketter', () => {
  assert.equal(normalizeLawKey('2 a'), '2a');
  assert.equal(normalizeLawKey(' 16 '), '16');
  assert.equal(normalizeLawKey(31), '31');
  assert.equal(normalizeLawKey('trettioett'), '');
  assert.equal(lawSectionRef('31', '16'), '31 kap. 16 §');
  assert.equal(lawSectionRef('10', '2a'), '10 kap. 2 a §');
  assert.equal(lawSectionRef('0', '3'), '3 §');
});

test('searchLaw: träffar på delord, rubrik väger tyngre, bara gällande lydelser', () => {
  const doc = parseSfsText(RAW, meta);
  const hits = searchLaw([doc], 'upphandling', '2099-06-01');
  assert.equal(hits[0].label, 'OSL 2 kap. 2 a §');
  const skada = searchLaw([doc], 'särskild anledning skada', '2099-06-01');
  // Den kommande lydelsen ("särskild anledning") gäller inte än.
  assert.ok(skada.every((h) => !h.section.effective));
  const later = searchLaw([doc], 'särskild anledning skada', '2100-06-01');
  assert.equal(later[0].section.effective, '2100-01-01');
  assert.deepEqual(searchLaw([doc], 'och att som', '2099-06-01'), []);
});

test('lawChapterOutline listar paragraferna en gång var', () => {
  const doc = parseSfsText(RAW, meta);
  const outline = lawChapterOutline(doc, '2', '2099-06-01');
  assert.deepEqual(outline.map((o) => o.ref), ['2 kap. 1 §', '2 kap. 2 a §']);
  assert.match(outline[0].lead, /^Sekretess gäller/);
});

test('extractLawCitations: kapitel, flera paragrafer, intervall och lagnamn', () => {
  const c = extractLawCitations('Enligt OSL 31 kap. 16 § och 19 kap. 3 och 4 §§ samt 2 kap. 2 a §.');
  assert.deepEqual(
    c.map((x) => `${x.law}:${x.chapter}:${x.section}`),
    ['osl:31:16', 'osl:19:3', 'osl:19:4', 'osl:2:2a']
  );
  const tf = extractLawCitations('Se 2 kap. 18 § tryckfrihetsförordningen och 12 kap. 12 § LOU.');
  assert.deepEqual(
    tf.map((x) => `${x.law}:${x.chapter}:${x.section}`),
    ['tf:2:18', 'null:12:12']
  );
  const range = extractLawCitations('31 kap. 2–4 §§ OSL');
  assert.deepEqual(range.map((x) => x.section), ['2', '4']);
});

test('checkLawCitations: påhittade paragrafer flaggas, andra lagar prövas inte', () => {
  const doc = parseSfsText(RAW, meta);
  const res = checkLawCitations('Se OSL 2 kap. 1 § och 2 kap. 7 § samt 9 kap. 1 §. Jämför 12 kap. 3 § LOU.', [doc], '2099-06-01');
  assert.deepEqual(res.found.map((f) => f.label), ['OSL 2 kap. 1 §']);
  assert.deepEqual(res.missing, ['OSL 2 kap. 7 §', 'OSL 9 kap. 1 §']);
  assert.deepEqual(res.outside, ['12 kap. 3 §']);
});
