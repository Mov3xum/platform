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

test('logotyper: filformat, förhandsvisning och bakgrund', async () => {
  const {
    COMM_LOGO_MIMES,
    COMM_RESOURCE_MIMES,
    COMM_RESOURCE_SECTIONS,
    isCommLogoPreviewable,
    normalizeCommLogoBackdrop,
    validateCommLogo
  } = await import('./comm-portal.ts');
  assert.ok(COMM_RESOURCE_SECTIONS.includes('logotyper'));
  // Varje logotypformat måste vara en filtyp som kollektionen tar emot.
  for (const m of COMM_LOGO_MIMES) assert.ok((COMM_RESOURCE_MIMES as readonly string[]).includes(m), m);
  assert.equal(validateCommLogo('image/svg+xml').ok, true);
  assert.equal(validateCommLogo('application/postscript').ok, true);
  assert.equal(validateCommLogo('text/plain').ok, false);
  assert.equal(
    validateCommLogo('application/vnd.openxmlformats-officedocument.wordprocessingml.document').ok,
    false
  );
  assert.equal(isCommLogoPreviewable('image/png'), true);
  assert.equal(isCommLogoPreviewable('application/postscript'), false);
  assert.equal(isCommLogoPreviewable(undefined), false);
  assert.equal(normalizeCommLogoBackdrop('dark'), 'dark');
  assert.equal(normalizeCommLogoBackdrop('svart'), 'light');
  assert.equal(normalizeCommLogoBackdrop(undefined), 'light');

  const logo = validateCommResourceInput({ title: 'Svart wordmark', section: 'logotyper', backdrop: 'dark' });
  assert.equal(logo.ok && logo.value.backdrop, 'dark');
  // Bakgrunden hör bara till logotyper — annat material får aldrig värdet.
  const other = validateCommResourceInput({ title: 'Manual', section: 'varumarke', backdrop: 'dark' });
  assert.equal(other.ok && other.value.backdrop, '');
});

test('bildbanken: rubrik ur filnamn och gruppering i album', async () => {
  const { commTitleFromFilename, groupCommPhotosByAlbum } = await import('./comm-portal.ts');
  assert.equal(commTitleFromFilename('daniel_portratt-2026.JPG'), 'Daniel portratt 2026');
  assert.equal(commTitleFromFilename('C:\\bilder\\IMG_4532.png'), 'IMG 4532');
  assert.equal(commTitleFromFilename('.jpg'), 'Namnlös');
  assert.equal(commTitleFromFilename(''), 'Namnlös');

  const photos = [
    { id: '1', album: 'Porträtt' },
    { id: '2', album: '' },
    { id: '3', album: 'Event' },
    { id: '4', album: 'porträtt ' },
    { id: '5' }
  ];
  const groups = groupCommPhotosByAlbum(photos);
  assert.deepEqual(groups.map((g) => g.label), ['Event', 'Porträtt', 'Övriga foton']);
  assert.deepEqual(groups[1].items.map((p) => p.id), ['1', '4']);
  assert.deepEqual(groups[2].items.map((p) => p.id), ['2', '5']);
  // Utan album alls heter gruppen "Alla foton".
  assert.deepEqual(groupCommPhotosByAlbum([{ id: 'a' }]).map((g) => g.label), ['Alla foton']);
  assert.deepEqual(groupCommPhotosByAlbum([]), []);

  const photo = validateCommResourceInput({ title: 'Daniel', section: 'bildbank', album: '  Porträtt\n2026 ' });
  assert.equal(photo.ok && photo.value.album, 'Porträtt 2026');
  // Album hör bara till bildbanken.
  const other = validateCommResourceInput({ title: 'Manual', section: 'varumarke', album: 'Porträtt' });
  assert.equal(other.ok && other.value.album, '');
});

test('logotyper i dokument: vilken fil som bäddas in och vilken logotyp som väljs', async () => {
  const { commLogoEmbedSource, commLogoNeedsRaster, pickDocumentLogos, COMM_LOGO_EMBED_MAX_BYTES } = await import(
    './comm-portal.ts'
  );
  // PNG/JPEG av rimlig storlek bäddas in som de är.
  assert.equal(commLogoEmbedSource({ mime: 'image/png', file: 'a.png', size_bytes: 20_000 }), 'file');
  assert.equal(commLogoEmbedSource({ mime: 'image/jpeg', file: 'a.jpg' }), 'file');
  // SVG/WEBP och mycket stora bilder kräver en PNG-version …
  assert.equal(commLogoEmbedSource({ mime: 'image/svg+xml', file: 'a.svg' }), null);
  assert.equal(commLogoEmbedSource({ mime: 'image/png', file: 'a.png', size_bytes: COMM_LOGO_EMBED_MAX_BYTES + 1 }), null);
  assert.equal(commLogoNeedsRaster({ mime: 'image/svg+xml', file: 'a.svg' }), true);
  assert.equal(commLogoNeedsRaster({ mime: 'image/webp', file: 'a.webp' }), true);
  // … och har de en används den.
  assert.equal(commLogoEmbedSource({ mime: 'image/svg+xml', file: 'a.svg', raster: 'a.png' }), 'raster');
  assert.equal(commLogoNeedsRaster({ mime: 'image/svg+xml', file: 'a.svg', raster: 'a.png' }), false);
  // EPS/PDF/ZIP kan webbläsaren inte rita — de används aldrig i dokument.
  assert.equal(commLogoEmbedSource({ mime: 'application/postscript', file: 'a.eps' }), null);
  assert.equal(commLogoNeedsRaster({ mime: 'application/postscript', file: 'a.eps' }), false);
  assert.equal(commLogoNeedsRaster({ mime: 'image/png', file: '' }), false);

  const rows = [
    { id: 'eps', mime: 'application/postscript', file: 'l.eps', backdrop: 'light' as const, sort_order: 1, title: 'A' },
    { id: 'svg', mime: 'image/svg+xml', file: 'l.svg', backdrop: 'light' as const, sort_order: 2, title: 'B' },
    { id: 'png', mime: 'image/png', file: 'l.png', backdrop: 'light' as const, sort_order: 3, title: 'C' },
    { id: 'vit', mime: 'image/svg+xml', file: 'v.svg', raster: 'v.png', backdrop: 'dark' as const, sort_order: 9, title: 'D' }
  ];
  const picked = pickDocumentLogos(rows);
  // Första logotypen i portalens ordning som GÅR att bädda in vinner.
  assert.equal(picked.light?.id, 'png');
  assert.equal(picked.dark?.id, 'vit');
  // Får SVG:n en PNG-version går den före (lägre ordning).
  assert.equal(pickDocumentLogos([...rows.slice(0, 1), { ...rows[1], raster: 'l2.png' }, ...rows.slice(2)]).light?.id, 'svg');
  assert.deepEqual(pickDocumentLogos([]), { light: null, dark: null });
  // En logotyp märkt "intern" används aldrig — den får inte lämna portalen.
  assert.equal(
    pickDocumentLogos([
      { id: 'utkast', mime: 'image/png', file: 'u.png', sort_order: 1, badge: 'intern' },
      { id: 'skarp', mime: 'image/png', file: 's.png', sort_order: 2, badge: 'extern' }
    ]).light?.id,
    'skarp'
  );
  assert.equal(pickDocumentLogos([{ id: 'utkast', mime: 'image/png', file: 'u.png', badge: 'intern' }]).light, null);
  // Saknad bakgrund tolkas som ljus yta.
  assert.equal(pickDocumentLogos([{ id: 'x', mime: 'image/png', file: 'x.png' }]).light?.id, 'x');
});
