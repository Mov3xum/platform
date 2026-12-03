import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentSpec, SheetSpec, SlideSpec } from './types';
import { validateDocumentSpec } from './validate';
import {
  moveItem,
  newSection,
  newSlide,
  parseCellInput,
  parseNumberInput,
  slideContexts,
  slideVariant,
  withRows,
  NEW_SLIDE_LABEL,
  type NewSlideKind
} from './doc-layout';

test('bildens uppställning följer samma regler som PowerPoint-renderaren', () => {
  const chart = { type: 'bar' as const, categories: ['a'], series: [{ name: 's', values: [1] }] };
  const cases: Array<[SlideSpec, string]> = [
    [{ layout: 'section', heading: 'Del' }, 'section'],
    [{ layout: 'title', heading: 'Titel' }, 'section'],
    [{ layout: 'quote', quote: { text: 'q' } }, 'quote'],
    [{ layout: 'content', heading: 'h', bullets: ['a', 'b'] }, 'split'],
    [{ layout: 'content', bullets: ['1', '2', '3', '4', '5', '6', '7'] }, 'stack'],
    [{ layout: 'chart', bullets: ['a'], chart }, 'chart-split'],
    [{ layout: 'kpi', kpis: [{ label: 'l', value: '1' }] }, 'stack'],
    [{ layout: 'content', bullets: ['a'], quote: { text: 'q' } }, 'stack']
  ];
  for (const [slide, expected] of cases) assert.equal(slideVariant(slide), expected, JSON.stringify(slide));
});

test('sektioner numreras, agendan gör det inte, och etiketten följer med bilderna efter', () => {
  const spec: DocumentSpec = {
    kind: 'pptx',
    title: 'T',
    eyebrow: 'Frukostmöte',
    slides: [
      { layout: 'content', heading: 'Före', bullets: ['a'] },
      { layout: 'section', heading: 'Agenda', bullets: ['x', 'y'] },
      { layout: 'section', heading: 'Marknad' },
      { layout: 'content', heading: 'Efter', bullets: ['a'] },
      { layout: 'section', heading: 'Ekonomi' },
      { layout: 'kpi', kpis: [{ label: 'l', value: '1' }] }
    ]
  };
  const ctx = slideContexts(spec);
  assert.deepEqual(ctx.map((c) => c.label), ['Frukostmöte', '', '', 'Marknad', '', 'Ekonomi']);
  assert.deepEqual(ctx.map((c) => c.sectionLabel), ['', 'Agenda', 'Del 01', '', 'Del 02', '']);
});

test('varje ny bild och varje nytt avsnitt överlever validatorn', () => {
  for (const kind of Object.keys(NEW_SLIDE_LABEL) as NewSlideKind[]) {
    const v = validateDocumentSpec({ kind: 'pptx', title: 'T', slides: [newSlide(kind)] });
    assert.ok(v.ok, kind);
    assert.equal(v.spec.slides?.length, 1, `${kind} släpptes av validatorn`);
  }
  const doc = validateDocumentSpec({ kind: 'docx', title: 'T', sections: [newSection()] });
  assert.ok(doc.ok && doc.spec.sections?.length === 1);
  // Nya bilder delar aldrig data med varandra.
  const a = newSlide('chart');
  const b = newSlide('chart');
  a.chart?.categories.push('ny');
  assert.equal(b.chart?.categories.length, 3);
});

test('celler: tal känns igen med svenskt format, text förblir text', () => {
  assert.equal(parseCellInput('1 240,5'), 1240.5);
  assert.equal(parseCellInput('-3'), -3);
  assert.equal(parseCellInput('−12,5'), -12.5);
  assert.equal(parseCellInput('2026-12-03'), '2026-12-03');
  assert.equal(parseCellInput('12 kr'), '12 kr');
  assert.equal(parseCellInput(''), '');
  // En cell som var ett tal förblir ett tal när det går; annars text.
  assert.equal(parseCellInput('7', 3), 7);
  assert.equal(parseCellInput('okänt', 3), 'okänt');
  assert.equal(parseNumberInput('1 000,25'), 1000.25);
  assert.equal(parseNumberInput('abc'), 0);
});

test('summaraden räknas om bara där den var en summa', () => {
  const sheet: SheetSpec = {
    name: 'B',
    columns: [
      { key: 'n', label: 'Namn' },
      { key: 'a', label: 'Belopp', type: 'number' },
      { key: 'm', label: 'Snitt', type: 'number' }
    ],
    rows: [
      ['A', 100, 10],
      ['B', 200, 20]
    ],
    totals: ['Summa', 300, 15]
  };
  const next = withRows(sheet, [
    ['A', 150, 10],
    ['B', 200, 20],
    ['C', 50, 30]
  ]);
  assert.deepEqual(next.totals, ['Summa', 400, 15]);
  assert.deepEqual(sheet.totals, ['Summa', 300, 15]);
  const none = withRows({ ...sheet, totals: undefined }, [['A', 1, 1]]);
  assert.equal(none.totals, undefined);
});

test('flytt i lista: giltiga index flyttar, ogiltiga lämnar listan orörd', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  const list = ['a', 'b'];
  assert.equal(moveItem(list, 0, 5), list);
  assert.equal(moveItem(list, -1, 0), list);
});
