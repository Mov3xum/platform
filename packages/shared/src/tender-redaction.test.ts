import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REDACTION_MAX_PAGE_EDGE,
  REDACTION_MAX_PAGE_PIXELS,
  canAccessRedaction,
  canCreateRedaction,
  canManageRedaction,
  cleanRedactionText,
  formatPageRanges,
  maskedFilename,
  normalizeRedactionMasks,
  countPdfEndMarkers,
  normalizeRedactionReport,
  isRedactionExpired,
  redactionBasisText,
  redactionCaseHref,
  redactionExpiryDate,
  redactionListHref,
  redactionPixelRect,
  redactionRenderScale,
  resolveRedactionRetentionDays,
  summarizeRedactionMasks
} from './tender-redaction.ts';

test('maskningar normaliseras: klipps mot sidan, sorteras, ogiltiga släpps', () => {
  const { masks, dropped } = normalizeRedactionMasks(
    [
      { id: 'b', page: 2, x: 0.5, y: 0.5, w: 0.9, h: 0.2, basis: 'osl_19_3' },
      { id: 'a', page: 1, x: -0.1, y: 0.1, w: 0.3, h: 0.1 },
      { page: 9, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, // sidan finns inte
      { page: 1, x: 0.1, y: 0.1, w: 0.0001, h: 0.1 }, // feldrag
      { page: 1, x: 'x', y: 0, w: 1, h: 1 },
      null,
      { id: 'a', page: 1, x: 0.2, y: 0.6, w: 0.1, h: 0.1, basis: 'påhittad' }
    ],
    3
  );
  assert.equal(dropped, 4);
  assert.equal(masks.length, 3);
  assert.deepEqual(masks.map((m) => m.page), [1, 1, 2]);
  // Klippt mot vänsterkanten: x = 0, bredden krymper.
  assert.equal(masks[0].x, 0);
  assert.equal(masks[0].w, 0.2);
  // Klippt mot högerkanten.
  assert.equal(masks[2].x + masks[2].w, 1);
  // Dubblett-id görs unikt, okänt lagrum blir standard.
  assert.notEqual(masks[0].id, masks[1].id);
  assert.equal(masks[1].basis, 'osl_31_16');
  assert.deepEqual(normalizeRedactionMasks('nej', 3), { masks: [], dropped: 0 });
});

test('pixelytan avrundas utåt och klipps mot bilden', () => {
  assert.deepEqual(redactionPixelRect({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, 1000, 1000, 0), { x0: 100, y0: 100, x1: 200, y1: 200 });
  // 0.1005 * 1000 = 100.5 → golv 100; (0.1005+0.1) * 1000 = 200.5 → tak 201.
  assert.deepEqual(redactionPixelRect({ x: 0.1005, y: 0.1005, w: 0.1, h: 0.1 }, 1000, 1000, 0), { x0: 100, y0: 100, x1: 201, y1: 201 });
  // Marginal + klippning mot kanterna.
  assert.deepEqual(redactionPixelRect({ x: 0, y: 0, w: 1, h: 1 }, 300, 400), { x0: 0, y0: 0, x1: 300, y1: 400 });
  assert.deepEqual(redactionPixelRect({ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, 100, 100, 2), { x0: 48, y0: 48, x1: 62, y1: 62 });
});

test('sammanställning per lagrum och sidintervall', () => {
  const { masks } = normalizeRedactionMasks(
    [
      { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.1, basis: 'osl_31_16' },
      { page: 2, x: 0.1, y: 0.1, w: 0.2, h: 0.1, basis: 'osl_31_16' },
      { page: 3, x: 0.1, y: 0.1, w: 0.2, h: 0.1, basis: 'osl_31_16' },
      { page: 7, x: 0.1, y: 0.1, w: 0.2, h: 0.1, basis: 'osl_21_7' }
    ],
    10
  );
  const s = summarizeRedactionMasks(masks);
  assert.equal(s.total, 4);
  assert.equal(s.pages, 4);
  assert.deepEqual(s.byBasis.map((b) => [b.basis, b.count]), [['osl_31_16', 3], ['osl_21_7', 1]]);
  assert.equal(formatPageRanges([1, 2, 3, 7, 9, 10]), '1–3, 7, 9–10');
  assert.equal(formatPageRanges([]), '');
});

test('renderingsskalan håller pixeltaken', () => {
  assert.equal(redactionRenderScale(595, 842, 150), 150 / 72);
  const big = redactionRenderScale(3000, 4000, 200);
  assert.ok(3000 * big * (4000 * big) <= REDACTION_MAX_PAGE_PIXELS);
  assert.ok(4000 * big <= REDACTION_MAX_PAGE_EDGE);
});

test('text och filnamn tvättas', () => {
  assert.equal(cleanRedactionText('  Acme\n AB \t 19850101-1234 ', 50), 'Acme AB [REDACTED]');
  assert.equal(cleanRedactionText(42, 50), '');
  assert.equal(maskedFilename('Anbud Acme.PDF'), 'Anbud Acme (maskad).pdf');
  assert.equal(maskedFilename('a/b:c?.pdf'), 'a_b_c_ (maskad).pdf');
  assert.equal(maskedFilename(''), 'handling (maskad).pdf');
});

test('åtkomst: ledningen, den som lade upp, uttryckligen delade', () => {
  const record = { tenant: 't1', created_by: 'u1', shared_with: ['u3'] };
  assert.equal(canCreateRedaction(['coach']), true);
  assert.equal(canCreateRedaction(['mentor']), false);
  assert.equal(canCreateRedaction(['startup_member']), false);
  assert.equal(canAccessRedaction({ id: 'lead', tenant: 't1', roles: ['incubator_lead'] }, record), true);
  assert.equal(canAccessRedaction({ id: 'u1', tenant: 't1', roles: ['coach'] }, record), true);
  assert.equal(canAccessRedaction({ id: 'u3', tenant: 't1', roles: ['coach'] }, record), true);
  // Annan coach utan delning, observatör, bolagsmedlem och annan tenant nekas.
  assert.equal(canAccessRedaction({ id: 'u2', tenant: 't1', roles: ['coach'] }, record), false);
  assert.equal(canAccessRedaction({ id: 'u3', tenant: 't1', roles: ['observer'] }, record), false);
  assert.equal(canAccessRedaction({ id: 'u1', tenant: 't1', roles: ['startup_member'] }, record), false);
  assert.equal(canAccessRedaction({ id: 'lead', tenant: 't2', roles: ['admin'] }, record), false);
  // Dela/ta bort: ledningen eller den som lade upp — inte den som bara fått åtkomst.
  assert.equal(canManageRedaction({ id: 'u3', tenant: 't1', roles: ['coach'] }, record), false);
  assert.equal(canManageRedaction({ id: 'u1', tenant: 't1', roles: ['coach'] }, record), true);
  assert.equal(canManageRedaction({ id: 'x', tenant: 't1', roles: ['admin'] }, record), true);
});

test('kontrollrapporten tolkas tolerant', () => {
  assert.equal(normalizeRedactionReport(null), null);
  assert.equal(normalizeRedactionReport({ pages: 3 }), null);
  const r = normalizeRedactionReport({ pages: 3, masks: 2, outputSha256: 'abc', ok: true, imagesOnly: true, textChars: 'x' });
  assert.equal(r?.pages, 3);
  assert.equal(r?.textChars, 0);
  assert.equal(r?.ok, true);
  // Äldre rapporter saknar uppgiften om revisioner: 0 = inte kontrollerat då.
  assert.equal(r?.revisions, 0);
  assert.equal(normalizeRedactionReport({ outputSha256: 'abc', revisions: 1 })?.revisions, 1);
});

test('avslutningar i en PDF räknas (en per revision)', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.equal(countPdfEndMarkers(enc('%PDF-1.7\nobjekt\nstartxref\n9\n%%EOF')), 1);
  assert.equal(countPdfEndMarkers(enc('%PDF-1.7\n…\n%%EOF\ntillägg\nstartxref\n40\n%%EOF\n')), 2);
  assert.equal(countPdfEndMarkers(enc('ingen pdf')), 0);
  assert.equal(countPdfEndMarkers(new Uint8Array(0)), 0);
});

test('sökvägar: under upphandlingen eller fristående', () => {
  assert.equal(redactionListHref('p1'), '/upphandlingar/p1/maskning');
  assert.equal(redactionListHref(''), '/upphandlingar/maskning');
  assert.equal(redactionCaseHref(null, 'r1'), '/upphandlingar/maskning/r1');
  assert.equal(redactionCaseHref('p1', 'r1'), '/upphandlingar/p1/maskning/r1');
});

test('gallring: standard, avstängd, golv och undantaget Behåll', () => {
  assert.equal(resolveRedactionRetentionDays(undefined), 365);
  assert.equal(resolveRedactionRetentionDays('abc'), 365);
  assert.equal(resolveRedactionRetentionDays('0'), null);
  assert.equal(resolveRedactionRetentionDays('off'), null);
  assert.equal(resolveRedactionRetentionDays('5'), 30);
  assert.equal(resolveRedactionRetentionDays('90'), 90);

  const row = { updated: '2026-01-10 08:00:00.000Z', created: '2025-12-01 08:00:00.000Z' };
  assert.equal(redactionExpiryDate(row, 365), '2027-01-10');
  assert.equal(redactionExpiryDate({ ...row, keep: true }, 365), null);
  assert.equal(redactionExpiryDate(row, null), null);
  assert.equal(redactionExpiryDate({}, 365), null);

  const now = Date.parse('2027-01-11T00:00:00Z');
  assert.equal(isRedactionExpired(row, 365, now), true);
  assert.equal(isRedactionExpired(row, 365, Date.parse('2027-01-09T00:00:00Z')), false);
  assert.equal(isRedactionExpired({ ...row, keep: true }, 365, now), false);
  assert.equal(isRedactionExpired(row, null, now), false);
  // Utan datum gallras ingenting.
  assert.equal(isRedactionExpired({}, 365, now), false);
});

test('lagrum till diariet: använda lagrum i fast ordning, utan "Annan grund"', () => {
  const mask = (basis: string, page = 1) => ({ id: basis + page, page, x: 0.1, y: 0.1, w: 0.2, h: 0.1, basis });
  const { masks } = normalizeRedactionMasks([mask('osl_19_3'), mask('other'), mask('osl_31_16', 2), mask('osl_31_16')], 3);
  assert.equal(redactionBasisText(masks), '31 kap. 16 § OSL, 19 kap. 3 § OSL');
  assert.equal(redactionBasisText([]), '');
});
