/**
 * Strukturkontroll av den maskade PDF:en (CLAUDE.md § 71.12) — ren logik.
 *
 * En PDF kan bära flera revisioner: sparas en fil "inkrementellt" läggs
 * ändringen sist och det gamla innehållet ligger kvar i filen. Den maskade
 * filen byggs från noll och ska därför ha EN revision och bara de objekt
 * maskningen själv skapar. Här läses filens byte rakt av, utan PDF-bibliotek:
 * filen ska vara huvud + objekt + EN avslutning, och varje objekt ska vara en
 * sidbild, en sidas ritinstruktion ("rita bilden") eller filens egen
 * innehållsförteckning. Allt annat är ett fel — hellre ingen fil än en fil
 * med något okänt i.
 */
import { inflateSync } from 'node:zlib';

export interface MaskedPdfStructure {
  /** Antal avslutningar (`startxref … %%EOF`) = antal revisioner. Ska vara 1. */
  revisions: number;
  /** Objekt på filens toppnivå. */
  objects: number;
  images: number;
  contentStreams: number;
  problems: string[];
  ok: boolean;
}

/** Namn som får förekomma i filens objektförteckning (sidträd + uppgifter om hur filen skapats). */
const ALLOWED_NAMES = new Set([
  'Type',
  'Catalog',
  'Pages',
  'Page',
  'Kids',
  'Count',
  'Parent',
  'Resources',
  'XObject',
  'MediaBox',
  'Contents',
  'Producer',
  'Creator',
  'CreationDate',
  'ModDate'
]);
const IMAGE_NAME = /^Im-?\d+$/;
const IMAGE_DICT_KEYS = new Set(['Type', 'Subtype', 'Width', 'Height', 'ColorSpace', 'BitsPerComponent', 'Filter', 'Length']);
const IMAGE_DICT_VALUES = new Set(['XObject', 'Image', 'DeviceRGB', 'FlateDecode']);
/** En sidas ritinstruktion: spara läge, skala, rita bilden, återställ. */
const CONTENT_STREAM = /^q\s+[\d.]+ 0 0 [\d.]+ 0 0 cm\s+\/Im-?\d+ Do\s+Q\s*$/;
const OBJECT_HEAD = /^(\d+) (\d+) obj\s*<<([\s\S]*?)>>\s*stream(?:\r\n|\n)/;
const HEAD_WINDOW = 8192;

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09 || byte === 0x0c || byte === 0x00;
}

function namesIn(text: string): string[] {
  return [...text.matchAll(/\/([^\s/<>[\]()]+)/g)].map((m) => m[1]);
}

function inflateCapped(data: Uint8Array, max: number): string | null {
  try {
    return Buffer.from(inflateSync(data, { maxOutputLength: max })).toString('latin1');
  } catch {
    return null;
  }
}

export function inspectMaskedPdfStructure(bytes: Uint8Array, expectedPages: number): MaskedPdfStructure {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const problems: string[] = [];
  let revisions = 0;
  let objects = 0;
  let images = 0;
  let contentStreams = 0;
  let objectStreams = 0;
  let xrefStreams = 0;
  let lastXrefOffset = -1;
  let declaredXrefOffset = -1;
  let afterEnd = false;

  const done = (): MaskedPdfStructure => ({ revisions, objects, images, contentStreams, problems, ok: problems.length === 0 });

  if (buf.length < 16 || buf.toString('latin1', 0, 5) !== '%PDF-') {
    problems.push('Filen börjar inte som en PDF.');
    return done();
  }

  let pos = 0;
  // Filhuvudet: kommentarsrader överst.
  while (pos < buf.length && buf[pos] === 0x25 /* % */) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break;
    pos = nl + 1;
    while (pos < buf.length && isWhitespace(buf[pos])) pos++;
  }

  for (;;) {
    while (pos < buf.length && isWhitespace(buf[pos])) pos++;
    if (pos >= buf.length) break;

    if (afterEnd) {
      // Något följer efter filens avslutning: en senare revision eller tillagd data.
      problems.push('Filen innehåller data efter sin avslutning (en senare revision eller tillagt innehåll).');
    }

    const head = buf.toString('latin1', pos, Math.min(buf.length, pos + HEAD_WINDOW));

    const end = /^startxref\s+(\d+)\s+%%EOF/.exec(head);
    if (end) {
      revisions++;
      declaredXrefOffset = Number(end[1]);
      pos += end[0].length;
      afterEnd = true;
      continue;
    }

    const m = OBJECT_HEAD.exec(head);
    if (!m) {
      problems.push('Filen innehåller något annat än de objekt maskningen skapar.');
      // Räkna ändå avslutningar i resten, så att antalet revisioner går att redovisa.
      for (let at = buf.indexOf('startxref', pos, 'latin1'); at !== -1; at = buf.indexOf('startxref', at + 9, 'latin1')) {
        if (/^startxref\s+\d+\s+%%EOF/.test(buf.toString('latin1', at, Math.min(buf.length, at + 64)))) revisions++;
      }
      break;
    }
    objects++;
    const dict = m[3];
    const length = /\/Length (\d+)(?!\s+\d+\s+R)/.exec(dict);
    if (!length) {
      problems.push('Ett objekt i filen saknar längduppgift.');
      break;
    }
    const dataStart = pos + m[0].length;
    const dataEnd = dataStart + Number(length[1]);
    if (dataEnd > buf.length) {
      problems.push('Ett objekt i filen är avklippt.');
      break;
    }
    const tail = /^\s*endstream\s*endobj/.exec(buf.toString('latin1', dataEnd, Math.min(buf.length, dataEnd + 40)));
    if (!tail) {
      problems.push('Ett objekt i filen har fel längd.');
      break;
    }
    const data = buf.subarray(dataStart, dataEnd);
    const names = namesIn(dict);

    if (/\/Type\s*\/XRef\b/.test(dict)) {
      xrefStreams++;
      lastXrefOffset = pos;
      // /Prev pekar på en TIDIGARE revision i samma fil.
      if (names.includes('Prev')) problems.push('Filens innehållsförteckning pekar på en tidigare revision.');
    } else if (/\/Type\s*\/ObjStm\b/.test(dict)) {
      objectStreams++;
      const text = inflateCapped(data, 4_000_000);
      if (text === null) {
        problems.push('Filens objektförteckning kunde inte läsas.');
      } else {
        // Tomma platshållare från äldre versioner av bygget innehåller ingenting.
        const cleaned = text
          .replace(/\/Font\s*<<\s*>>/g, '')
          .replace(/\/ExtGState\s*<<\s*>>/g, '')
          .replace(/\/Annots\s*\[\s*\]/g, '');
        const unexpected = [...new Set(namesIn(cleaned).filter((n) => !ALLOWED_NAMES.has(n) && !IMAGE_NAME.test(n)))];
        if (unexpected.length > 0) {
          problems.push(`Filen innehåller oväntade uppgifter (${unexpected.slice(0, 6).map((n) => `/${n}`).join(', ')}).`);
        }
      }
    } else if (/\/Subtype\s*\/Image\b/.test(dict)) {
      images++;
      const unexpected = names.filter((n) => !IMAGE_DICT_KEYS.has(n) && !IMAGE_DICT_VALUES.has(n));
      if (unexpected.length > 0) problems.push('En sidbild har oväntade egenskaper.');
    } else if (names.some((n) => n === 'Type' || n === 'Subtype')) {
      problems.push('Filen innehåller ett objekt av okänd sort.');
    } else {
      contentStreams++;
      const text = inflateCapped(data, 4096);
      if (text === null || !CONTENT_STREAM.test(text.trim())) {
        problems.push('En sida innehåller ritinstruktioner utöver sidbilden.');
      }
    }
    pos = dataEnd + tail[0].length;
  }

  if (revisions !== 1) {
    problems.push(
      revisions === 0
        ? 'Filen saknar avslutning.'
        : `Filen har ${revisions} PDF-revisioner. Den ska ha en — tidigare innehåll kan ligga kvar i filen.`
    );
  }
  if (xrefStreams !== 1) problems.push('Filen har inte exakt en innehållsförteckning.');
  if (xrefStreams === 1 && revisions === 1 && declaredXrefOffset !== lastXrefOffset) {
    problems.push('Filens avslutning pekar inte på dess innehållsförteckning.');
  }
  if (objectStreams < 1) problems.push('Filens objektförteckning saknas.');
  if (images !== expectedPages) problems.push(`Filen har ${images} bilder, väntat ${expectedPages} (en per sida).`);
  if (contentStreams !== expectedPages) {
    problems.push(`Filen har ${contentStreams} ritinstruktioner, väntat ${expectedPages} (en per sida).`);
  }
  return { revisions, objects, images, contentStreams, problems: [...new Set(problems)], ok: problems.length === 0 };
}
