import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDocumentSpec, validateLetter } from './validate';
import { DOCUMENT_TEMPLATES, getTemplate, templateOutlineText } from './templates';
import { renderPreviewSvg } from './preview';

test('varje mall har giltigt format, accent och struktur', () => {
  const ids = new Set<string>();
  for (const t of DOCUMENT_TEMPLATES) {
    assert.ok(!ids.has(t.id), `dubblerad mall ${t.id}`);
    ids.add(t.id);
    assert.ok(['pptx', 'xlsx', 'docx', 'pdf'].includes(t.kind));
    assert.ok(t.outline.length > 0);
    if (t.theme) assert.equal(t.kind, 'pptx', `${t.id}: tema gäller bara PowerPoint`);
    if (t.letter) assert.ok(t.kind === 'docx' || t.kind === 'pdf', `${t.id}: brev är Word/PDF`);
  }
  for (const id of ['presentation_light', 'presentation_dark', 'report', 'letter', 'program_onepager']) {
    assert.ok(getTemplate(id), `mall ${id} saknas`);
  }
  assert.match(templateOutlineText('presentation_dark'), /tema dark/);
  assert.match(templateOutlineText('letter'), /brevlayout/);
});

test('tema gäller bara PowerPoint, brev bara Word/PDF', () => {
  const pptx = validateDocumentSpec({ kind: 'pptx', title: 'T', theme: 'dark', slides: [{ layout: 'content', bullets: ['a'] }] });
  assert.ok(pptx.ok && pptx.spec.theme === 'dark');
  const bad = validateDocumentSpec({ kind: 'pptx', title: 'T', theme: 'neon', slides: [{ layout: 'content', bullets: ['a'] }] });
  assert.ok(bad.ok && bad.spec.theme === undefined);
  const docTheme = validateDocumentSpec({ kind: 'docx', title: 'T', theme: 'dark', sections: [{ paragraphs: ['x'] }] });
  assert.ok(docTheme.ok && docTheme.spec.theme === undefined);
  const xlsxLetter = validateDocumentSpec({ kind: 'xlsx', title: 'T', letter: {}, sheets: [{ name: 'A', columns: [{ key: 'a', label: 'A' }], rows: [[1]] }] });
  assert.ok(xlsxLetter.ok && xlsxLetter.spec.letter === undefined);
});

test('brevets fält saneras och kapas', () => {
  const l = validateLetter({
    recipient: 'Anna Andersson\nExempel AB\n\nStorgatan 1',
    place: '  Gävle ',
    greeting: 'Hej Anna,',
    signature: { name: 'Kim Kommunikatör', title: 'Kommunikatör', email: 'kim@exempel.se' },
    extra: 'ignoreras'
  });
  assert.deepEqual(l?.recipient, ['Anna Andersson', 'Exempel AB', 'Storgatan 1']);
  assert.equal(l?.place, 'Gävle');
  assert.equal(l?.signature?.name, 'Kim Kommunikatör');
  assert.equal(validateLetter({ signature: { title: 'utan namn' } })?.signature, undefined);
  assert.deepEqual(validateLetter(true), {});
  assert.equal(validateLetter('nej'), undefined);
  const many = validateLetter({ recipient: Array.from({ length: 20 }, (_, i) => `rad ${i}`) });
  assert.equal(many?.recipient?.length, 8);
});

test('förhandsgranskningen: brev och mörk presentation, utan AI-märke', () => {
  const letter = validateDocumentSpec({
    kind: 'docx',
    title: 'Inbjudan till demodag',
    letter: { recipient: ['Anna'], signature: { name: 'Kim' } },
    sections: [{ paragraphs: ['Välkommen <script>'] }]
  });
  assert.ok(letter.ok);
  if (letter.ok) {
    const svg = renderPreviewSvg(letter.spec);
    assert.doesNotMatch(svg, /AI-genererat/);
    assert.match(svg, /Inbjudan till demodag/);
    assert.doesNotMatch(svg, /<script>/);
  }
  const dark = validateDocumentSpec({ kind: 'pptx', title: 'Scen', theme: 'dark', slides: [{ layout: 'content', bullets: ['a'] }] });
  assert.ok(dark.ok);
  if (dark.ok) {
    const svg = renderPreviewSvg(dark.spec);
    // Svart omslag och svart yta — samma formspråk som filen (§ 62).
    assert.match(svg, /fill="#121212"/);
    assert.doesNotMatch(svg, /<circle/);
    assert.doesNotMatch(svg, /AI-genererat/);
  }
  // Presentationens förhandsbild är omslaget (16:9, helsvart, datum-pill) —
  // aldrig ett band med nyckeltal under.
  const deck = validateDocumentSpec({
    kind: 'pptx',
    title: 'Portfölj <script>',
    subtitle: 'Dragning',
    eyebrow: 'Styrelsen',
    slides: [{ layout: 'kpi', heading: 'Läget', kpis: [{ label: 'Bolag totalt', value: '179' }] }]
  });
  assert.ok(deck.ok);
  if (deck.ok) {
    const svg = renderPreviewSvg(deck.spec);
    assert.match(svg, /viewBox="0 0 560 315"/);
    assert.match(svg, /STYRELSEN/);
    assert.match(svg, /Dragning/);
    assert.doesNotMatch(svg, /179|BOLAG TOTALT/);
    assert.doesNotMatch(svg, /<script>/);
  }
});
