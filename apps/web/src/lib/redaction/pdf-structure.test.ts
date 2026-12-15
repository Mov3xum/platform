import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildMaskedPdf } from './pdf-build';
import { inspectMaskedPdfStructure } from './pdf-structure';
import { verifyMaskedPdf } from './pdf-verify';
import type { PagePart } from './raster';

function part(width = 60, height = 80): PagePart {
  const rgb = new Uint8Array(width * height * 3).fill(250);
  return { width, height, widthPt: 300, heightPt: 400, deflated: deflateSync(rgb) };
}

const latin1 = (s: string) => Buffer.from(s, 'latin1');

function concat(...chunks: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

/** Alla objektförteckningar (ObjStm) i filen, uppackade. */
function objectStreamText(pdf: Uint8Array): string {
  const buf = Buffer.from(pdf);
  let out = '';
  const re = /\/Type \/ObjStm[\s\S]*?\/Length (\d+)[\s\S]*?>>\nstream\n/g;
  const text = buf.toString('latin1');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length;
    out += inflateSync(buf.subarray(start, start + Number(m[1]))).toString('latin1');
  }
  return out;
}

test('den maskade filen har EN revision och bara sidbilder', async () => {
  const pdf = await buildMaskedPdf([part(), part(), part()]);
  const s = inspectMaskedPdfStructure(pdf, 3);
  assert.deepEqual(s.problems, []);
  assert.equal(s.ok, true);
  assert.equal(s.revisions, 1);
  assert.equal(s.images, 3);
  assert.equal(s.contentStreams, 3);
  // Filen slutar med sin enda avslutning — ingenting efter den.
  const text = Buffer.from(pdf).toString('latin1');
  assert.equal(text.split('%%EOF').length - 1, 1);
  assert.equal(text.split('startxref').length - 1, 1);
  assert.equal(text.trimEnd().endsWith('%%EOF'), true);
  // Sidorna nämner varken typsnitt, grafiklägen eller kommentarer — inte ens tomma.
  const objects = objectStreamText(pdf);
  assert.match(objects, /\/Type \/Page\b/);
  assert.equal(/\/Font\b|\/ExtGState\b|\/Annots\b|\/Prev\b|\/Metadata\b|\/Names\b/.test(objects), false);
  // Hela kontrollen redovisar revisionerna.
  const check = await verifyMaskedPdf(pdf, { pages: 3, masks: [] });
  assert.equal(check.ok, true);
  assert.equal(check.revisions, 1);
  assert.equal(check.structureOk, true);
});

test('en tillagd revision upptäcks (filen har sparats som tillägg)', async () => {
  const pdf = await buildMaskedPdf([part()]);
  // Så ser en inkrementell uppdatering ut: nya objekt och en ny avslutning EFTER den första.
  const update = latin1(
    '\n20 0 obj\n<<\n/Length 12\n>>\nstream\nHEMLIGT PRIS\nendstream\nendobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 21 /Prev 100 >>\nstartxref\n999\n%%EOF\n'
  );
  const s = inspectMaskedPdfStructure(concat(pdf, update), 1);
  assert.equal(s.ok, false);
  assert.ok(s.revisions >= 2);
  assert.ok(s.problems.some((p) => p.includes('PDF-revisioner')));
  assert.ok(s.problems.some((p) => p.includes('efter sin avslutning')));
  // …och den fullständiga kontrollen underkänner filen.
  const check = await verifyMaskedPdf(concat(pdf, update), { pages: 1, masks: [] });
  assert.equal(check.ok, false);
});

test('data efter avslutningen eller före första objektet upptäcks', async () => {
  const pdf = await buildMaskedPdf([part()]);
  const trailing = inspectMaskedPdfStructure(concat(pdf, latin1('\nHEMLIGT innehåll som hängts på')), 1);
  assert.equal(trailing.ok, false);
  assert.ok(trailing.problems.some((p) => p.includes('efter sin avslutning')));

  // Något instoppat mellan filhuvudet och första objektet.
  const text = Buffer.from(pdf).toString('latin1');
  const firstObj = text.search(/\d+ 0 obj/);
  const injected = concat(pdf.subarray(0, firstObj), latin1('HEMLIGT\n'), pdf.subarray(firstObj));
  assert.equal(inspectMaskedPdfStructure(injected, 1).ok, false);

  // Blanktecken efter avslutningen är ofarligt.
  assert.equal(inspectMaskedPdfStructure(concat(pdf, latin1('\n\n')), 1).ok, true);
});

test('ett extra objekt som ingen sida pekar på upptäcks', async () => {
  const doc = await PDFDocument.create();
  const p = part();
  const image = doc.context.register(
    doc.context.stream(p.deflated, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: p.width,
      Height: p.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode'
    })
  );
  void image;
  // Lös ström med text i — nås inte från någon sida, men ligger i filen.
  doc.context.register(doc.context.flateStream('BT (HEMLIGT) Tj ET'));
  doc.addPage([300, 400]);
  const s = inspectMaskedPdfStructure(await doc.save(), 1);
  assert.equal(s.ok, false);
});

test('en vanlig PDF med text, typsnitt och dokumentuppgifter underkänns', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Anbud Acme AB');
  const page = doc.addPage([300, 400]);
  page.drawText('Hemligt pris', { x: 20, y: 200, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const s = inspectMaskedPdfStructure(await doc.save(), 1);
  assert.equal(s.ok, false);
  assert.ok(s.problems.some((p) => p.includes('oväntade uppgifter') || p.includes('ritinstruktioner')));
  // Klassisk korsreferenstabell (utan objektströmmar) är inte maskningens format.
  assert.equal(inspectMaskedPdfStructure(await doc.save({ useObjectStreams: false }), 1).ok, false);
  assert.equal(inspectMaskedPdfStructure(new Uint8Array(0), 1).ok, false);
  assert.equal(inspectMaskedPdfStructure(latin1('inte en pdf alls, bara text'), 1).ok, false);
});

test('filer från det äldre bygget (tomma platshållare på sidorna) godkänns', async () => {
  // Före § 71.12 låg tomma /Font, /ExtGState och /Annots kvar på varje sida.
  const doc = await PDFDocument.create();
  doc.setProducer('Movexum maskning');
  doc.setCreator('Movexum maskning');
  const p = part();
  const ref = doc.context.register(
    doc.context.stream(p.deflated, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: p.width,
      Height: p.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode'
    })
  );
  const page = doc.addPage([p.widthPt, p.heightPt]);
  const name = page.node.newXObject('Im', ref);
  const { pushGraphicsState, concatTransformationMatrix, drawObject, popGraphicsState } = await import('pdf-lib');
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(p.widthPt, 0, 0, p.heightPt, 0, 0), drawObject(name), popGraphicsState());
  const old = await doc.save();
  assert.match(objectStreamText(old), /\/Annots \[ \]/);
  const s = inspectMaskedPdfStructure(old, 1);
  assert.deepEqual(s.problems, []);
  assert.equal(s.revisions, 1);
});
