import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMM_RESOURCE_SECTIONS,
  COMM_RESOURCE_SECTION_META,
  chatAgentHref,
  normalizeCommResourceLink,
  parseChatDeepLink,
  resolveCommResourceMime,
  sortCommResources,
  validateCommResourceFile,
  validateCommResourceInput
} from './comm-portal.ts';

test('varje sektion har etikett och beskrivning', () => {
  for (const s of COMM_RESOURCE_SECTIONS) {
    assert.ok(COMM_RESOURCE_SECTION_META[s].label);
    assert.ok(COMM_RESOURCE_SECTION_META[s].description);
  }
});

test('länkar: https och interna sökvägar godtas, allt annat avvisas', () => {
  assert.equal(normalizeCommResourceLink('https://drive.google.com/x'), 'https://drive.google.com/x');
  assert.equal(normalizeCommResourceLink('movexum.se/press'), 'https://movexum.se/press');
  assert.equal(normalizeCommResourceLink('/kunskapsbas'), '/kunskapsbas');
  assert.equal(normalizeCommResourceLink('//evil.com'), null);
  assert.equal(normalizeCommResourceLink('http://movexum.se'), null);
  assert.equal(normalizeCommResourceLink('javascript:alert(1)'), null);
  assert.equal(normalizeCommResourceLink('data:text/html,hej'), null);
  assert.equal(normalizeCommResourceLink('https://user:pw@movexum.se'), null);
  assert.equal(normalizeCommResourceLink('/\\evil'), null);
  assert.equal(normalizeCommResourceLink('https://localhost'), null);
});

test('materialets metadata valideras och saneras', () => {
  const ok = validateCommResourceInput({ title: '  Grafisk\nmanual ', section: 'varumarke', badge: 'extern', link_url: '', sort_order: '5' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.title, 'Grafisk manual');
    assert.equal(ok.value.sort_order, 5);
    assert.equal(ok.value.badge, 'extern');
  }
  assert.equal(validateCommResourceInput({ title: '', section: 'varumarke' }).ok, false);
  assert.equal(validateCommResourceInput({ title: 'X', section: 'okänd' }).ok, false);
  assert.equal(validateCommResourceInput({ title: 'X', section: 'mallar', link_url: 'ftp://x' }).ok, false);
  const noBadge = validateCommResourceInput({ title: 'X', section: 'mallar', badge: 'hemlig' });
  assert.equal(noBadge.ok && noBadge.value.badge, '');
});

test('filtyper: ändelsen räddar Windows-uppladdningar, okända avvisas', () => {
  assert.equal(resolveCommResourceMime('', 'mall.potx'), 'application/vnd.openxmlformats-officedocument.presentationml.template');
  assert.equal(resolveCommResourceMime('application/octet-stream', 'logo.eps'), 'application/postscript');
  assert.equal(resolveCommResourceMime('application/x-zip-compressed', 'presskit.zip'), 'application/zip');
  assert.equal(resolveCommResourceMime('application/pdf', 'manual.pdf'), 'application/pdf');
  assert.equal(resolveCommResourceMime('application/x-msdownload', 'virus.exe'), null);
  assert.equal(validateCommResourceFile({ type: 'application/pdf', size: 0, name: 'a.pdf' }).ok, false);
  assert.equal(validateCommResourceFile({ type: 'application/pdf', size: 60 * 1024 * 1024, name: 'a.pdf' }).ok, false);
  assert.equal(validateCommResourceFile({ type: 'image/png', size: 1000, name: 'a.png' }).ok, true);
});

test('sortering: sort_order, sedan rubrik', () => {
  const sorted = sortCommResources([
    { title: 'Ö', sort_order: 1 },
    { title: 'B', sort_order: 2 },
    { title: 'A', sort_order: 2 }
  ]);
  assert.deepEqual(sorted.map((s) => s.title), ['Ö', 'A', 'B']);
});

test('chattlänken: bara giltiga id:n, frågan kapas och skickas aldrig själv', () => {
  assert.equal(chatAgentHref('abc123def456ghi', 'Skriv ett brev'), '/chatt?agent=abc123def456ghi&q=Skriv+ett+brev');
  // Avslutande blanksteg behålls så användaren kan skriva vidare.
  assert.equal(parseChatDeepLink({ q: '  Skriv ett brev till ' }).prompt, 'Skriv ett brev till ');
  assert.equal(parseChatDeepLink({ q: '   ' }).prompt, '');
  assert.equal(chatAgentHref('inte-ett-id'), '/chatt');
  const parsed = parseChatDeepLink({ agent: 'abc123def456ghi', q: 'x'.repeat(5000) });
  assert.equal(parsed.agentId, 'abc123def456ghi');
  assert.equal(parsed.prompt.length, 1500);
  assert.deepEqual(parseChatDeepLink({ agent: '"><script>', q: 3 }), { agentId: null, prompt: '' });
  assert.equal(parseChatDeepLink({ agent: ['abc123def456ghi'], q: ['hej'] }).prompt, 'hej');
});

test('bildbanken: bara JPEG/PNG och stabilt fotourval', async () => {
  const { validateCommPhoto, pickCommPhotos, COMM_RESOURCE_SECTIONS } = await import('./comm-portal.ts');
  assert.ok(COMM_RESOURCE_SECTIONS.includes('bildbank'));
  assert.equal(validateCommPhoto('image/jpeg').ok, true);
  assert.equal(validateCommPhoto('image/png').ok, true);
  assert.equal(validateCommPhoto('image/webp').ok, false);
  assert.equal(validateCommPhoto('image/svg+xml').ok, false);
  const photos = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const first = pickCommPhotos(photos, 'Styrelsemöte', 2);
  assert.equal(first.length, 2);
  assert.deepEqual(pickCommPhotos(photos, 'Styrelsemöte', 2), first);
  assert.deepEqual(pickCommPhotos(photos, 'x', 3, ['d', 'zz', 'b']).map((p) => p.id), ['d', 'b']);
  assert.deepEqual(pickCommPhotos([], 'x', 3), []);
  assert.equal(pickCommPhotos(photos, 'x', 9).length, 4);
});
