import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentSpec, SheetSpec, SlideSpec } from './types';
import { validateDocumentSpec } from './validate';
import {
  COMPANY_MAX_BULLETS,
  COMPANY_MAX_FACTS,
  NEW_SLIDE_HINT,
  explicitPhotoIds,
  joinStep,
  normalizePhotoRef,
  paperCoverPhoto,
  paperCoverSlot,
  parsePhotoChoice,
  photoPlan,
  slideAccepts,
  isSymbolLogo,
  splitStep,
  moveItem,
  moveSlideBlock,
  moveToSlide,
  normalizeSlideOrder,
  reorderList,
  slideBlocks,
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

// ── Dra och släpp (§ 64.6) ────────────────────────────────────────────────

const CHART = { type: 'bar' as const, categories: ['a'], series: [{ name: 's', values: [1] }] };
const KPI = { label: 'l', value: '1' };

test('blockens ordning: sparad ordning först, saknade block utelämnas', () => {
  const s: SlideSpec = { layout: 'content', bullets: ['a'], kpis: [KPI], chart: CHART };
  assert.deepEqual(slideBlocks(s), ['kpis', 'bullets', 'chart']);
  assert.deepEqual(slideBlocks({ ...s, order: ['chart', 'kpis'] }), ['chart', 'kpis', 'bullets']);
  // Okända värden, dubbletter och block som inte finns på bilden ignoreras.
  assert.deepEqual(slideBlocks({ ...s, order: ['table', 'chart', 'chart', 'x' as never] }), ['chart', 'kpis', 'bullets']);
  assert.equal(normalizeSlideOrder('chart'), undefined);
  assert.equal(normalizeSlideOrder([]), undefined);
});

test('flytta ett block före eller efter ett annat', () => {
  const s: SlideSpec = { layout: 'content', bullets: ['a'], kpis: [KPI], chart: CHART };
  const moved = moveSlideBlock(s, 'chart', 'kpis', 'before');
  assert.deepEqual(moved.order, ['chart', 'kpis', 'bullets']);
  assert.deepEqual(moveSlideBlock(moved, 'bullets', 'chart', 'after').order, ['chart', 'bullets', 'kpis']);
  // Tillbaka till standardordningen tar bort fältet.
  assert.equal(moveSlideBlock(moved, 'chart', 'bullets', 'after').order, undefined);
  // Släpp på den egna platsen ändrar inget (samma referens).
  assert.equal(moveSlideBlock(s, 'kpis', 'bullets', 'before'), s);
  assert.equal(moveSlideBlock(s, 'kpis', 'kpis', 'after'), s);
  assert.equal(moveSlideBlock(s, 'table', 'kpis', 'after'), s);
});

test('validatorn behåller en avvikande ordning och släpper standard och skräp', () => {
  const base = { kind: 'pptx', title: 'T' };
  const v = (slide: Record<string, unknown>) => {
    const r = validateDocumentSpec({ ...base, slides: [slide] });
    assert.ok(r.ok);
    return r.ok ? r.spec.slides?.[0] : undefined;
  };
  assert.deepEqual(v({ layout: 'content', heading: 'h', bullets: ['a'], chart: CHART, order: ['chart', 'bullets'] })?.order, ['chart', 'bullets']);
  assert.equal(v({ layout: 'content', heading: 'h', bullets: ['a'], chart: CHART, order: ['bullets', 'chart'] })?.order, undefined);
  assert.equal(v({ layout: 'content', heading: 'h', bullets: ['a'], order: ['table', 'nope', 7] })?.order, undefined);
  assert.equal(v({ layout: 'content', heading: 'h', bullets: ['a'], order: 'chart' })?.order, undefined);
});

test('reorderList: släpp före ett index', () => {
  const l = ['a', 'b', 'c', 'd'];
  assert.deepEqual(reorderList(l, 0, 4), ['b', 'c', 'd', 'a']);
  assert.deepEqual(reorderList(l, 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(reorderList(l, 1, 3), ['a', 'c', 'b', 'd']);
  assert.equal(reorderList(l, 1, 1), l);
  assert.equal(reorderList(l, 1, 2), l);
  assert.equal(reorderList(l, 9, 0), l);
  assert.equal(reorderList(l, 0, 9), l);
});

test('flytta en punkt till en annan bild', () => {
  const slides: SlideSpec[] = [
    { layout: 'content', heading: 'A', bullets: ['a1', 'a2'], order: ['bullets'] },
    { layout: 'content', heading: 'B', bullets: ['b1'] }
  ];
  const r = moveToSlide(slides, 0, 1, { type: 'bullet', index: 0 });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.slides[0].bullets, ['a2']);
  assert.deepEqual(r.slides[1].bullets, ['b1', 'a1']);
  // Sista punkten: listan och dess plats i ordningen försvinner från källbilden.
  const r2 = moveToSlide(r.slides, 0, 1, { type: 'bullet', index: 0 });
  assert.equal(r2.slides[0].bullets, undefined);
  assert.equal(r2.slides[0].order, undefined);
  assert.deepEqual(r2.slides[1].bullets, ['b1', 'a1', 'a2']);
  // Ogiltigt index eller samma bild lämnar allt orört.
  assert.equal(moveToSlide(slides, 0, 1, { type: 'bullet', index: 7 }).slides, slides);
  assert.equal(moveToSlide(slides, 0, 0, { type: 'bullet', index: 0 }).slides, slides);
});

test('flytta block mellan bilder: slå ihop listor, neka dubbla diagram', () => {
  const slides: SlideSpec[] = [
    { layout: 'chart', heading: 'A', chart: CHART, kpis: [KPI, KPI], bullets: ['a'] },
    { layout: 'chart', heading: 'B', chart: CHART, kpis: [KPI] },
    { layout: 'content', heading: 'C', bullets: ['c'] },
    { layout: 'section', heading: 'Del' }
  ];
  const dup = moveToSlide(slides, 0, 1, { type: 'block', key: 'chart' });
  assert.match(dup.error || '', /redan ett diagram/);
  assert.equal(dup.slides, slides);

  const ok = moveToSlide(slides, 0, 2, { type: 'block', key: 'chart' });
  assert.equal(ok.error, undefined);
  assert.equal(ok.slides[0].chart, undefined);
  assert.deepEqual(ok.slides[2].chart, CHART);

  const kpis = moveToSlide(slides, 0, 1, { type: 'block', key: 'kpis' });
  assert.equal(kpis.slides[0].kpis, undefined);
  assert.equal(kpis.slides[1].kpis?.length, 3);

  const one = moveToSlide(slides, 0, 1, { type: 'kpi', index: 1 });
  assert.equal(one.slides[0].kpis?.length, 1);
  assert.equal(one.slides[1].kpis?.length, 2);

  // Avsnittsbilder tar emot punkter men inget annat.
  assert.deepEqual(moveToSlide(slides, 0, 3, { type: 'block', key: 'bullets' }).slides[3].bullets, ['a']);
  assert.match(moveToSlide(slides, 0, 3, { type: 'block', key: 'chart' }).error || '', /avsnittsbild/);
  assert.match(moveToSlide(slides, 0, 3, { type: 'kpi', index: 0 }).error || '', /avsnittsbild/);
});

test('nyckeltalstaket gäller även vid flytt', () => {
  const full: SlideSpec = { layout: 'kpi', kpis: Array.from({ length: 8 }, () => KPI) };
  const slides: SlideSpec[] = [{ layout: 'kpi', kpis: [KPI] }, full];
  const r = moveToSlide(slides, 0, 1, { type: 'kpi', index: 0 });
  assert.match(r.error || '', /högst 8/);
  assert.equal(r.slides, slides);
});

// ── Mallar med fast uppställning och foton per bild (§ 68) ────────────────

test('mallarna har egen uppställning och visar bara sina block', () => {
  for (const kind of ['company', 'photo', 'statement', 'timeline'] as const) {
    const s = newSlide(kind);
    assert.equal(slideVariant(s), kind);
    assert.ok(validateDocumentSpec({ kind: 'pptx', title: 'T', slides: [s] }).ok, kind);
  }
  const company = newSlide('company');
  assert.ok(slideAccepts(company, 'kpis') && slideAccepts(company, 'bullets'));
  assert.ok(!slideAccepts(company, 'chart') && !slideAccepts(company, 'table'));
  assert.ok(!slideAccepts(newSlide('statement'), 'bullets'));
  assert.ok(slideAccepts(newSlide('content'), 'table'));
  // Bara en ungefär kvadratisk logotyp är en symbol — en ordbild är det aldrig.
  assert.ok(isSymbolLogo(500, 500) && isSymbolLogo(400, 520));
  assert.ok(!isSymbolLogo(600, 140) && !isSymbolLogo(0, 0));
  // Varje ny bild från mallväljaren överlever validatorn (annars försvinner den vid sparning).
  for (const kind of Object.keys(NEW_SLIDE_LABEL) as Array<keyof typeof NEW_SLIDE_LABEL>) {
    const v = validateDocumentSpec({ kind: 'pptx', title: 'T', slides: [newSlide(kind)] });
    assert.ok(v.ok && v.spec.slides?.length === 1, kind);
    assert.ok(NEW_SLIDE_HINT[kind]);
  }
});

test('validatorn tar bort block och poster som mallen inte visar', () => {
  const v = validateDocumentSpec({
    kind: 'pptx',
    title: 'T',
    cover_photo: 'abcdefghijklmno',
    closing_photo: 'https://ond.example/bild.jpg',
    slides: [
      {
        layout: 'company',
        heading: 'Bolag',
        mask: 'arch',
        photo: 'none',
        kpis: Array.from({ length: 8 }, (_, i) => ({ label: `F${i}`, value: 'v' })),
        bullets: ['a', 'b', 'c', 'd', 'e', 'f'],
        chart: { type: 'bar', categories: ['x'], series: [{ name: 's', values: [1] }] },
        quote: { text: 'q' }
      },
      { layout: 'content', heading: 'Vanlig', bullets: ['a'], mask: 'arch', photo: '../../etc/passwd' },
      { layout: 'statement', subheading: 'utan rubrik' }
    ]
  });
  assert.ok(v.ok);
  if (!v.ok) return;
  const [company, plain] = v.spec.slides!;
  assert.equal(v.spec.slides!.length, 2, 'budskap utan rubrik släpps');
  assert.equal(company.kpis?.length, COMPANY_MAX_FACTS);
  assert.equal(company.bullets?.length, COMPANY_MAX_BULLETS);
  assert.equal(company.chart, undefined);
  assert.equal(company.quote, undefined);
  assert.equal((company as { mask?: unknown }).mask, undefined, 'bildformer finns inte längre');
  assert.equal(company.photo, 'none');
  assert.equal(plain.photo, undefined, 'bara id-format eller none godtas');
  assert.equal(v.spec.cover_photo, 'abcdefghijklmno');
  assert.equal(v.spec.closing_photo, undefined);
});

test('photoPlan: valt foto går före, övriga delas ut i tur och ordning', () => {
  const id = 'abcdefghijklmno';
  const plan = photoPlan({
    cover_photo: id,
    slides: [
      { layout: 'section', heading: 'Del' },
      { layout: 'content', heading: 'Text', bullets: ['a'] },
      { layout: 'company', heading: 'Bolag', photo: 'none' },
      { layout: 'photo', heading: 'Bild' },
      { layout: 'statement', heading: 'Budskap' },
      { layout: 'statement', heading: 'Budskap', photo: id },
      { layout: 'quote', quote: { text: 'q' } }
    ]
  });
  assert.deepEqual(plan, [id, 0, null, null, 1, null, id, 2, 3]);
  assert.deepEqual(explicitPhotoIds({ cover_photo: id, slides: [{ layout: 'statement', heading: 'B', photo: id }] }), [id]);
  assert.equal(normalizePhotoRef('none'), 'none');
  assert.equal(normalizePhotoRef('ABC'), undefined);
});

test('tidslinjens steg delas vid första kolon följt av mellanslag', () => {
  assert.deepEqual(splitStep('Formation: Idén prövas'), { title: 'Formation', body: 'Idén prövas' });
  assert.deepEqual(splitStep('Kl 10:00: Start'), { title: 'Kl 10:00', body: 'Start' });
  assert.deepEqual(splitStep('Bara rubrik'), { title: 'Bara rubrik', body: '' });
  assert.equal(joinStep('Steg', ''), 'Steg');
  assert.equal(joinStep(' Steg ', ' text '), 'Steg: text');
});

test('moveToSlide nekar block som målbildens mall inte visar', () => {
  const slides = [
    { layout: 'content' as const, heading: 'A', bullets: ['x'], chart: { type: 'bar' as const, categories: ['a'], series: [{ name: 's', values: [1] }] } },
    newSlide('company'),
    newSlide('statement')
  ];
  assert.ok(moveToSlide(slides, 0, 1, { type: 'block', key: 'chart' }).error);
  assert.ok(moveToSlide(slides, 0, 2, { type: 'bullet', index: 0 }).error);
  const ok = moveToSlide(slides, 0, 1, { type: 'bullet', index: 0 });
  assert.equal(ok.error, undefined);
  assert.equal(ok.slides[1].bullets?.length, 4);
  // Bolagsbilden är nu full (4 punkter) — nästa flytt nekas.
  assert.ok(moveToSlide(ok.slides.map((s, i) => (i === 0 ? { ...s, bullets: ['y'] } : s)), 0, 1, { type: 'bullet', index: 0 }).error);
});

test('rapportens omslag: bortvalt foto ger ingen bild, valt foto går före plattformens', () => {
  const id = 'abcdefghijklmno';
  const auto = { data: Buffer.from('a'), type: 'jpeg' as const, width: 4, height: 3 };
  const chosen = { data: Buffer.from('b'), type: 'png' as const, width: 4, height: 3 };
  assert.equal(paperCoverSlot({}), 0);
  assert.equal(paperCoverSlot({ cover_photo: 'none' }), null);
  assert.equal(paperCoverSlot({ cover_photo: id }), id);
  assert.equal(paperCoverSlot({ cover_photo: id, letter: {} }), null);

  assert.equal(paperCoverPhoto({ photos: [auto] }), auto);
  assert.equal(paperCoverPhoto({ photos: [auto], cover_photo: 'none' }), null);
  assert.equal(paperCoverPhoto({ photos: [auto], photoBank: { [id]: chosen }, cover_photo: id }), chosen);
  // Ett valt foto som inte kunde läsas ersätts aldrig av ett annat.
  assert.equal(paperCoverPhoto({ photos: [auto], cover_photo: id }), null);
  assert.equal(paperCoverPhoto({}), null);

  // Validatorn behåller valet för Word och PDF (och släpper allt som inte är ett id eller none).
  for (const kind of ['docx', 'pdf'] as const) {
    const v = validateDocumentSpec({ kind, title: 'Rapport', cover_photo: 'none', sections: [{ heading: 'A', paragraphs: ['x'] }] });
    assert.ok(v.ok);
    assert.equal(v.spec.cover_photo, 'none');
    const bad = validateDocumentSpec({ kind, title: 'Rapport', cover_photo: 'https://ond.example/x.jpg', sections: [{ heading: 'A', paragraphs: ['x'] }] });
    assert.ok(bad.ok);
    assert.equal(bad.spec.cover_photo, undefined);
  }
});

test('parsePhotoChoice: none/tomt = ingen bild, auto = plattformen väljer, annars bara ett id', () => {
  assert.deepEqual(parsePhotoChoice('none'), { ok: true, value: 'none' });
  assert.deepEqual(parsePhotoChoice(' NONE '), { ok: true, value: 'none' });
  assert.deepEqual(parsePhotoChoice(null), { ok: true, value: 'none' });
  assert.deepEqual(parsePhotoChoice(''), { ok: true, value: 'none' });
  assert.deepEqual(parsePhotoChoice('auto'), { ok: true, value: undefined });
  assert.deepEqual(parsePhotoChoice('abcdefghijklmno'), { ok: true, value: 'abcdefghijklmno' });
  assert.deepEqual(parsePhotoChoice('../etc/passwd'), { ok: false });
  assert.deepEqual(parsePhotoChoice(7), { ok: false });
});
