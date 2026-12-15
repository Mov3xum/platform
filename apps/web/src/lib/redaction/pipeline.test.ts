import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { normalizeRedactionMasks, type RedactionMask } from '@platform/shared';
import {
  RasterError,
  burnRects,
  countUnmaskedPixels,
  decodePagePart,
  decodePngToRgb,
  encodePagePart,
  inflatePagePart,
  pixelRectsFor,
  validPageSize
} from './raster';
import { buildMaskedPdf } from './pdf-build';
import { countPdfPages, verifyMaskedPdf } from './pdf-verify';

/* ── Test-PNG: minimal kodare (filter 0, valfri kanaluppsättning) ───────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(
  width: number,
  height: number,
  colorType: 0 | 2 | 4 | 6,
  pixel: (x: number, y: number) => number[],
  opts: { filter?: number; extraChunks?: Uint8Array[]; interlace?: number; bitDepth?: number } = {}
): Uint8Array {
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = opts.filter ?? 0;
    raw[row] = filter;
    const line = new Uint8Array(stride);
    for (let x = 0; x < width; x++) line.set(pixel(x, y), x * channels);
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0;
      const up = y > 0 ? raw[row - (stride + 1) + 1 + i] : 0;
      // Föregående rad är redan filtrerad i `raw`; för testets syfte används
      // bara filter 0 och 1 (Sub), som inte beror på raden ovanför.
      raw[row + 1 + i] = filter === 1 ? (line[i] - left) & 0xff : line[i];
      void up;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = opts.bitDepth ?? 8;
  ihdr[9] = colorType;
  ihdr[12] = opts.interlace ?? 0;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(opts.extraChunks ?? []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0))
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const gradient = (x: number, y: number) => [(x * 7) & 0xff, (y * 5) & 0xff, ((x + y) * 3) & 0xff];

test('PNG avkodas till RGB (RGB, RGBA, gråskala, Sub-filter)', () => {
  const rgb = decodePngToRgb(encodePng(40, 30, 2, gradient));
  assert.equal(rgb.width, 40);
  assert.equal(rgb.height, 30);
  assert.deepEqual([...rgb.rgb.subarray(0, 3)], gradient(0, 0));
  assert.deepEqual([...rgb.rgb.subarray((29 * 40 + 39) * 3, (29 * 40 + 39) * 3 + 3)], gradient(39, 29));

  const sub = decodePngToRgb(encodePng(40, 30, 2, gradient, { filter: 1 }));
  assert.deepEqual([...sub.rgb], [...rgb.rgb]);

  const rgba = decodePngToRgb(encodePng(4, 2, 6, (x) => (x === 0 ? [10, 20, 30, 255] : [0, 0, 0, 0])));
  assert.deepEqual([...rgba.rgb.subarray(0, 3)], [10, 20, 30]);
  // Helt genomskinlig pixel läggs mot vitt.
  assert.deepEqual([...rgba.rgb.subarray(3, 6)], [255, 255, 255]);

  const gray = decodePngToRgb(encodePng(3, 1, 0, (x) => [x * 100]));
  assert.deepEqual([...gray.rgb], [0, 0, 0, 100, 100, 100, 200, 200, 200]);
});

test('PNG med otillåtet format eller storlek avvisas', () => {
  assert.throws(() => decodePngToRgb(new Uint8Array(100)), RasterError);
  assert.throws(() => decodePngToRgb(encodePng(4, 4, 2, gradient, { interlace: 1 })), RasterError);
  assert.throws(() => decodePngToRgb(encodePng(4, 4, 2, gradient, { bitDepth: 16 })), RasterError);
  // Bildhuvud som påstår en jättebild: avvisas innan något packas upp.
  const huge = encodePng(4, 4, 2, gradient);
  new DataView(huge.buffer).setUint32(16, 60000);
  assert.throws(() => decodePngToRgb(huge), /för stor/);
  // Avklippt fil.
  const png = encodePng(10, 10, 2, gradient);
  assert.throws(() => decodePngToRgb(png.subarray(0, png.length - 20)), RasterError);
});

test('övriga PNG-block (text, metadata) följer inte med', () => {
  const secret = new TextEncoder().encode('Comment\0HEMLIGT PRIS 4 200 000 kr');
  const png = encodePng(20, 20, 2, gradient, { extraChunks: [chunk('tEXt', secret)] });
  const image = decodePngToRgb(png);
  const part = encodePagePart(image, 200, 200);
  assert.equal(Buffer.from(part).includes(Buffer.from('HEMLIGT')), false);
});

test('maskning målas över, avrundas utåt och kontrolleras', () => {
  const image = decodePngToRgb(encodePng(200, 100, 2, () => [255, 255, 255]));
  const { masks } = normalizeRedactionMasks([{ page: 1, x: 0.25, y: 0.3, w: 0.101, h: 0.2 }], 1);
  const rects = pixelRectsFor(masks, image.width, image.height);
  // 0.25*200 = 50 → 48 med marginal; (0.351*200 = 70.2) → 71 + 2 = 73.
  assert.deepEqual(rects[0], { x0: 48, y0: 28, x1: 73, y1: 52 });
  assert.ok(countUnmaskedPixels(image.rgb, image.width, 3, rects) > 0);
  burnRects(image, rects);
  assert.equal(countUnmaskedPixels(image.rgb, image.width, 3, rects), 0);
  // Pixeln precis utanför är orörd.
  assert.equal(image.rgb[(28 * 200 + 47) * 3], 255);
  assert.equal(image.rgb[(28 * 200 + 48) * 3], 0);
});

test('mellanlagrad sida: rundtur och avvisade mått', () => {
  const image = decodePngToRgb(encodePng(120, 60, 2, gradient));
  const bytes = encodePagePart(image, 595, 297.5);
  const part = decodePagePart(bytes);
  assert.equal(part.width, 120);
  assert.equal(part.height, 60);
  assert.deepEqual([...inflatePagePart(part)], [...image.rgb]);
  assert.equal(validPageSize(595, 842, 1240, 1754), true);
  assert.equal(validPageSize(595, 842, 1754, 1240), false);
  assert.throws(() => decodePagePart(bytes.subarray(0, 10)), RasterError);
  const wrong = new Uint8Array(bytes);
  wrong[0] = 0;
  assert.throws(() => decodePagePart(wrong), RasterError);
  // Fel proportioner i huvudet.
  const skew = new Uint8Array(bytes);
  new DataView(skew.buffer).setFloat32(16, 2000);
  assert.throws(() => decodePagePart(skew), RasterError);
});

function pagePartFor(masks: RedactionMask[], page: number, burn = true) {
  // "Hemlig" sida: ljus bakgrund med mörk text-liknande rand mitt på.
  const image = decodePngToRgb(
    encodePng(300, 400, 6, (x, y) => (y > 180 && y < 220 && x > 60 && x < 240 ? [20, 20, 20, 255] : [250, 250, 250, 255]))
  );
  if (burn) burnRects(image, pixelRectsFor(masks.filter((m) => m.page === page), image.width, image.height));
  return decodePagePart(encodePagePart(image, 300, 400));
}

test('den färdiga filen: bara bilder, ingen text, maskningarna svarta', async () => {
  const { masks } = normalizeRedactionMasks(
    [
      { page: 1, x: 0.15, y: 0.42, w: 0.7, h: 0.16, basis: 'osl_31_16' },
      { page: 2, x: 0, y: 0, w: 1, h: 1, basis: 'osl_19_3' }
    ],
    3
  );
  const parts = [pagePartFor(masks, 1), pagePartFor(masks, 2), pagePartFor(masks, 3)];
  const pdf = await buildMaskedPdf(parts);
  assert.equal(await countPdfPages(pdf), 3);

  const check = await verifyMaskedPdf(pdf, { pages: 3, masks });
  assert.deepEqual(check.problems, []);
  assert.equal(check.ok, true);
  assert.equal(check.textChars, 0);
  assert.equal(check.imagesOnly, true);
  assert.equal(check.pixelCheckedMasks, 2);
  assert.equal(check.unmaskedPixels, 0);
  assert.equal(check.attachments, 0);
  assert.equal(check.hasXmpMetadata, false);
  // En enda revision: filen är skriven i sin helhet, inget tidigare innehåll.
  assert.equal(check.revisions, 1);
  assert.equal(check.structureOk, true);

  // Filen innehåller inget av det som låg under maskningen på sidan 2 —
  // sidan är helsvart, och strängen "movexum-wordmark" e.d. finns inte.
  const text = Buffer.from(pdf).toString('latin1');
  assert.equal(/\/Font\b/.test(text), false);
  assert.equal(/\/Annots\b/.test(text), false);
  assert.equal(/\/EmbeddedFiles\b/.test(text), false);
});

test('kontrollen upptäcker en sida som inte maskats', async () => {
  const { masks } = normalizeRedactionMasks([{ page: 1, x: 0.15, y: 0.42, w: 0.7, h: 0.16 }], 1);
  const pdf = await buildMaskedPdf([pagePartFor(masks, 1, false)]);
  const check = await verifyMaskedPdf(pdf, { pages: 1, masks });
  assert.equal(check.ok, false);
  assert.ok(check.unmaskedPixels > 0);
});

test('kontrollen upptäcker text, fel sidantal och dokumentuppgifter', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Anbud Acme AB');
  doc.setAuthor('Anna Andersson');
  const page = doc.addPage([300, 400]);
  page.drawText('Hemligt pris', { x: 20, y: 200, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const check = await verifyMaskedPdf(await doc.save(), { pages: 2, masks: [] });
  assert.equal(check.ok, false);
  assert.ok(check.textChars > 0);
  assert.equal(check.imagesOnly, false);
  assert.ok(check.extraInfoKeys.includes('Title'));
  assert.ok(check.extraInfoKeys.includes('Author'));
  assert.ok(check.problems.some((p) => p.includes('sidor')));
});

test('provanbudet: påhittad fil med det som brukar läcka, och kontrollen underkänner den omaskad', async () => {
  const { buildSampleTenderPdf, SAMPLE_REDACTION_SEARCH_TERM } = await import('./sample');
  const sample = await buildSampleTenderPdf();
  assert.equal(await countPdfPages(sample), 3);
  // Originalet får ALDRIG godkännas som maskad fil: det har text, kommentarer
  // och bilaga — exakt det kontrollen ska fånga.
  const check = await verifyMaskedPdf(sample, { pages: 3, masks: [] });
  assert.equal(check.ok, false);
  assert.ok(check.textChars > 100);
  assert.ok(check.annotations > 0);
  assert.ok(check.attachments > 0);
  assert.equal(check.structureOk, false);
  assert.equal(SAMPLE_REDACTION_SEARCH_TERM, 'HEMLIGT');
});
