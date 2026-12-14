/**
 * Sidbilder för maskning (CLAUDE.md § 71) — ren logik utan IO.
 *
 * Webbläsaren skickar varje sida som en PNG. Servern litar inte på att
 * klienten har maskat något: den avkodar bilden till råa pixlar, målar själv
 * över de maskerade ytorna och kontrollerar resultatet. Bara pixlarna går
 * vidare — inga övriga PNG-block (text, EXIF, färgprofiler) kopieras.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import {
  REDACTION_MAX_PAGE_EDGE,
  REDACTION_MAX_PAGE_PIXELS,
  redactionPixelRect,
  type PixelRect,
  type RedactionMask
} from '@platform/shared';

export class RasterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RasterError';
  }
}

export interface RgbImage {
  width: number;
  height: number;
  /** width × height × 3 byte, rad för rad, R G B. */
  rgb: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function channelsFor(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1; // gråskala
    case 2:
      return 3; // RGB
    case 4:
      return 2; // gråskala + alfa
    case 6:
      return 4; // RGBA
    default:
      return 0;
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Avkodar en PNG (8 bitar per kanal, ej interlaced — det en canvas ger) till
 * RGB. Genomskinliga pixlar läggs mot vit bakgrund. Storleken prövas INNAN
 * något packas upp, och uppackningen har ett hårt tak (skydd mot bomber).
 */
export function decodePngToRgb(bytes: Uint8Array): RgbImage {
  if (bytes.length < 33) throw new RasterError('Sidbilden är inte en giltig PNG.');
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) throw new RasterError('Sidbilden är inte en giltig PNG.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let sawHeader = false;
  let sawEnd = false;
  const idat: Uint8Array[] = [];
  let idatBytes = 0;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new RasterError('Sidbilden är avklippt.');
    if (!sawHeader && type !== 'IHDR') throw new RasterError('Sidbilden saknar bildhuvud.');
    if (type === 'IHDR') {
      if (sawHeader || length !== 13) throw new RasterError('Sidbilden har ett ogiltigt bildhuvud.');
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const interlace = bytes[dataStart + 12];
      channels = channelsFor(colorType);
      if (bitDepth !== 8 || channels === 0 || interlace !== 0 || bytes[dataStart + 10] !== 0 || bytes[dataStart + 11] !== 0) {
        throw new RasterError('Sidbildens format stöds inte.');
      }
      if (
        width < 1 ||
        height < 1 ||
        width > REDACTION_MAX_PAGE_EDGE ||
        height > REDACTION_MAX_PAGE_EDGE ||
        width * height > REDACTION_MAX_PAGE_PIXELS
      ) {
        throw new RasterError('Sidbilden är för stor.');
      }
      sawHeader = true;
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(dataStart, dataEnd));
      idatBytes += length;
    } else if (type === 'IEND') {
      sawEnd = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawHeader || !sawEnd || idat.length === 0) throw new RasterError('Sidbilden är ofullständig.');

  const stride = width * channels;
  const expected = (stride + 1) * height;
  const packed = new Uint8Array(idatBytes);
  let p = 0;
  for (const chunk of idat) {
    packed.set(chunk, p);
    p += chunk.length;
  }
  let raw: Uint8Array;
  try {
    raw = inflateSync(packed, { maxOutputLength: expected });
  } catch {
    throw new RasterError('Sidbilden kunde inte packas upp.');
  }
  if (raw.length !== expected) throw new RasterError('Sidbildens innehåll stämmer inte med dess storlek.');

  // Ta bort radfiltren på plats.
  const bpp = channels;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const cur = rowStart + 1;
    const prev = cur - (stride + 1);
    switch (filter) {
      case 0:
        break;
      case 1:
        for (let i = bpp; i < stride; i++) raw[cur + i] = (raw[cur + i] + raw[cur + i - bpp]) & 0xff;
        break;
      case 2:
        if (y > 0) for (let i = 0; i < stride; i++) raw[cur + i] = (raw[cur + i] + raw[prev + i]) & 0xff;
        break;
      case 3:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? raw[cur + i - bpp] : 0;
          const up = y > 0 ? raw[prev + i] : 0;
          raw[cur + i] = (raw[cur + i] + ((left + up) >> 1)) & 0xff;
        }
        break;
      case 4:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? raw[cur + i - bpp] : 0;
          const up = y > 0 ? raw[prev + i] : 0;
          const upLeft = y > 0 && i >= bpp ? raw[prev + i - bpp] : 0;
          raw[cur + i] = (raw[cur + i] + paeth(left, up, upLeft)) & 0xff;
        }
        break;
      default:
        throw new RasterError('Sidbilden har ett okänt radfilter.');
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  let o = 0;
  for (let y = 0; y < height; y++) {
    let i = y * (stride + 1) + 1;
    for (let x = 0; x < width; x++) {
      let r: number;
      let g: number;
      let b: number;
      let a = 255;
      if (channels === 1) {
        r = g = b = raw[i];
      } else if (channels === 2) {
        r = g = b = raw[i];
        a = raw[i + 1];
      } else {
        r = raw[i];
        g = raw[i + 1];
        b = raw[i + 2];
        if (channels === 4) a = raw[i + 3];
      }
      if (a !== 255) {
        // Mot vit bakgrund.
        r = Math.round((r * a + 255 * (255 - a)) / 255);
        g = Math.round((g * a + 255 * (255 - a)) / 255);
        b = Math.round((b * a + 255 * (255 - a)) / 255);
      }
      rgb[o++] = r;
      rgb[o++] = g;
      rgb[o++] = b;
      i += channels;
    }
  }
  return { width, height, rgb };
}

/** Maskningarnas ytor i pixlar för en bild av given storlek. */
export function pixelRectsFor(masks: readonly RedactionMask[], width: number, height: number): PixelRect[] {
  return masks.map((m) => redactionPixelRect(m, width, height));
}

/** Målar över ytorna med svart, direkt i pixeldatan. Det som låg där finns inte kvar. */
export function burnRects(image: RgbImage, rects: readonly PixelRect[]): void {
  const { width, rgb } = image;
  for (const r of rects) {
    if (r.x1 <= r.x0) continue;
    for (let y = r.y0; y < r.y1; y++) {
      const start = (y * width + r.x0) * 3;
      rgb.fill(0, start, start + (r.x1 - r.x0) * 3);
    }
  }
}

/** Antal pixlar inom ytorna som INTE är helsvarta (ska vara 0). */
export function countUnmaskedPixels(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  bytesPerPixel: number,
  rects: readonly PixelRect[]
): number {
  let bad = 0;
  for (const r of rects) {
    for (let y = r.y0; y < r.y1; y++) {
      let i = (y * width + r.x0) * bytesPerPixel;
      for (let x = r.x0; x < r.x1; x++) {
        if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0) bad++;
        i += bytesPerPixel;
      }
    }
  }
  return bad;
}

/* ── Mellanlagrad sida ("del") ──────────────────────────────────────────── */

const PART_MAGIC = [0x4d, 0x58, 0x52, 0x31]; // "MXR1"
const PART_HEADER_BYTES = 20;

export interface PagePart {
  width: number;
  height: number;
  /** Sidans storlek i punkter (1/72 tum). */
  widthPt: number;
  heightPt: number;
  /** zlib-packade RGB-pixlar — läggs oförändrade i PDF:en. */
  deflated: Uint8Array;
}

/** Sidans storlek måste vara rimlig och ha samma proportioner som bilden. */
export function validPageSize(widthPt: number, heightPt: number, width: number, height: number): boolean {
  if (![widthPt, heightPt].every((n) => Number.isFinite(n) && n >= 20 && n <= 14400)) return false;
  const pageRatio = widthPt / heightPt;
  const imageRatio = width / height;
  return Math.abs(pageRatio - imageRatio) / imageRatio < 0.02;
}

export function encodePagePart(image: RgbImage, widthPt: number, heightPt: number): Uint8Array {
  const deflated = deflateSync(image.rgb, { level: 6 });
  const out = new Uint8Array(PART_HEADER_BYTES + deflated.length);
  out.set(PART_MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, image.width);
  view.setUint32(8, image.height);
  view.setFloat32(12, widthPt);
  view.setFloat32(16, heightPt);
  out.set(deflated, PART_HEADER_BYTES);
  return out;
}

export function decodePagePart(bytes: Uint8Array): PagePart {
  if (bytes.length <= PART_HEADER_BYTES) throw new RasterError('Den mellanlagrade sidan är tom.');
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== PART_MAGIC[i]) throw new RasterError('Den mellanlagrade sidan har fel format.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4);
  const height = view.getUint32(8);
  const widthPt = view.getFloat32(12);
  const heightPt = view.getFloat32(16);
  if (
    width < 1 ||
    height < 1 ||
    width > REDACTION_MAX_PAGE_EDGE ||
    height > REDACTION_MAX_PAGE_EDGE ||
    width * height > REDACTION_MAX_PAGE_PIXELS ||
    !validPageSize(widthPt, heightPt, width, height)
  ) {
    throw new RasterError('Den mellanlagrade sidan har ogiltiga mått.');
  }
  return { width, height, widthPt, heightPt, deflated: bytes.subarray(PART_HEADER_BYTES) };
}

/** Packar upp en mellanlagrad sidas pixlar (för kontroll). */
export function inflatePagePart(part: PagePart): Uint8Array {
  const expected = part.width * part.height * 3;
  let rgb: Uint8Array;
  try {
    rgb = inflateSync(part.deflated, { maxOutputLength: expected });
  } catch {
    throw new RasterError('Den mellanlagrade sidan kunde inte packas upp.');
  }
  if (rgb.length !== expected) throw new RasterError('Den mellanlagrade sidan har fel storlek.');
  return rgb;
}
