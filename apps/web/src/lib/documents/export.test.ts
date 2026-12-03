import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFormatsFor, isExportFormat, planExport, slidesToSections } from './export';
import { fitLogo } from './deck-layout';
import type { DocumentSpec } from './types';

const deck: DocumentSpec = {
  kind: 'pptx',
  title: 'Demodag',
  subtitle: 'Hösten 2026',
  eyebrow: 'Event',
  accent: 'purple',
  theme: 'dark',
  slides: [
    { layout: 'section', heading: 'Agenda', bullets: ['Läget', 'Planen'] },
    { layout: 'section', heading: 'Läget', subheading: 'Var vi står i dag' },
    {
      layout: 'content',
      heading: 'Tre saker att ta med',
      subheading: 'Kort och gott',
      bullets: ['Ett', 'Två'],
      callout: { body: 'Viktigast först.' },
      notes: 'Säg inte det här högt.'
    },
    { layout: 'quote', quote: { text: 'Det gick fortare än vi trodde.', attribution: 'Grundare' } },
    {
      layout: 'chart',
      heading: 'Utveckling',
      chart: { type: 'bar', categories: ['Q1', 'Q2'], series: [{ name: 'Bolag', values: [3, 5] }] },
      table: { columns: ['Kvartal', 'Bolag'], rows: [['Q1', 3]] },
      order: ['table', 'chart']
    }
  ]
};

test('export: vilka format ett dokument kan laddas ned i', () => {
  assert.deepEqual(exportFormatsFor('pptx'), ['pptx', 'pdf', 'docx']);
  assert.deepEqual(exportFormatsFor('docx'), ['docx', 'pdf']);
  assert.deepEqual(exportFormatsFor('pdf'), ['pdf', 'docx']);
  assert.deepEqual(exportFormatsFor('xlsx'), ['xlsx']);
  assert.equal(isExportFormat('pdf'), true);
  assert.equal(isExportFormat('odt'), false);
  assert.equal(isExportFormat(undefined), false);
});

test('export: presentationens bilder blir avsnitt i ett dokument', () => {
  const sections = slidesToSections(deck);
  // Agendan är ingen sektion: rubrik under, med punkterna kvar.
  assert.deepEqual(sections[0], { heading: 'Agenda', level: 2, bullets: ['Läget', 'Planen'] });
  // Sektionsbilden blir huvudrubrik, underrubriken ingress.
  assert.deepEqual(sections[1], { heading: 'Läget', level: 1, paragraphs: ['Var vi står i dag'] });
  // Innehållsbilden: rubrik under sektionen, block i standardordning, inget talarmanus.
  assert.deepEqual(sections[2], {
    heading: 'Tre saker att ta med',
    level: 2,
    paragraphs: ['Kort och gott'],
    bullets: ['Ett', 'Två'],
    callout: { body: 'Viktigast först.' }
  });
  assert.equal(JSON.stringify(sections).includes('Säg inte'), false);
  // Citatbilden utan rubrik blir bara citatet.
  assert.deepEqual(sections[3], { quote: { text: 'Det gick fortare än vi trodde.', attribution: 'Grundare' } });
  // Egen blockordning behålls: rubriken först, sedan tabell FÖRE diagram.
  assert.deepEqual(sections[4], { heading: 'Utveckling', level: 2 });
  assert.ok(sections[5].table && !sections[5].chart);
  assert.ok(sections[6].chart && !sections[6].table);
  assert.equal(sections.length, 7);
});

test('export: utan sektionsbilder blir varje bild en huvudrubrik', () => {
  const sections = slidesToSections({ slides: [{ layout: 'content', heading: 'Ett', bullets: ['a'] }] });
  assert.equal(sections[0].level, 1);
  assert.deepEqual(slidesToSections({}), []);
});

test('export: planen per format', () => {
  assert.deepEqual(planExport(deck, 'pptx'), { mode: 'stored' });
  const pdf = planExport(deck, 'pdf');
  assert.equal(pdf?.mode, 'deck-pdf');
  const word = planExport(deck, 'docx');
  assert.equal(word?.mode, 'document');
  if (word?.mode === 'document') {
    assert.equal(word.spec.kind, 'docx');
    assert.equal(word.spec.title, 'Demodag');
    assert.equal(word.spec.accent, 'purple');
    assert.equal(word.spec.slides, undefined);
    assert.equal(word.spec.theme, undefined);
    assert.equal(word.spec.sections?.length, 7);
  }
  // Ett kalkylblad kan inte bli något annat, och en presentation inte Excel.
  assert.equal(planExport(deck, 'xlsx'), null);
  assert.equal(planExport({ kind: 'xlsx', title: 'Budget', sheets: [] }, 'pdf'), null);

  // Rapport och brev: samma struktur, andra formatet — brevlayouten följer med.
  const letter: DocumentSpec = { kind: 'docx', title: 'Svar', letter: { greeting: 'Hej,' }, sections: [{ paragraphs: ['Tack.'] }] };
  const asPdf = planExport(letter, 'pdf');
  assert.equal(asPdf?.mode, 'document');
  if (asPdf?.mode === 'document') {
    assert.equal(asPdf.spec.kind, 'pdf');
    assert.deepEqual(asPdf.spec.letter, { greeting: 'Hej,' });
    assert.deepEqual(asPdf.spec.sections, letter.sections);
  }
});

test('logotypen passas in utan förvrängning', () => {
  const ratio = 600 / 140;
  // En liggande ordbild behåller platsens höjd.
  const wide = fitLogo({ width: 600, height: 140 }, 1, ratio);
  assert.ok(Math.abs(wide.h - 1) < 1e-9 && Math.abs(wide.w - ratio) < 1e-9 && Math.abs(wide.dy) < 1e-9);
  // En kvadratisk symbol får växa på höjden och står centrerad på platsen.
  const square = fitLogo({ width: 500, height: 500 }, 1, ratio);
  assert.ok(square.h > 1.5 && square.h <= 1.7);
  assert.ok(Math.abs(square.w - square.h) < 1e-9);
  assert.ok(Math.abs(square.dy - (1 - square.h) / 2) < 1e-9);
  // En mycket bred logotyp blir aldrig mer än 35 % bredare än platsen.
  const banner = fitLogo({ width: 2000, height: 100 }, 1, ratio);
  assert.ok(Math.abs(banner.w - ratio * 1.35) < 1e-9);
  assert.ok(Math.abs(banner.w / banner.h - 20) < 1e-6);
  // Saknade mått ⇒ platsens proportioner (aldrig NaN).
  const unknown = fitLogo({ width: 0, height: 0 }, 2, ratio);
  assert.ok(Number.isFinite(unknown.w) && Number.isFinite(unknown.h));
});
