import 'server-only';
import { promises as fs } from 'fs';
import path from 'path';
import { readImageInfo } from './image-size';
import type { DocumentLogo, DocumentLogos, DocumentSpec } from './types';

// Brand-asset-laddare för genererade dokument (server-side, on-disk).
//
// Loggor och PDF-typsnitt är OPTIONELLA: saknas filerna renderas dokumentet
// ändå (utan logga / med Helvetica som fallback). Det gör att flödet aldrig
// kraschar om en deploy ännu inte lagt in assets — och att en redaktör kan
// "uppgradera" utseendet bara genom att droppa in filerna (se README i
// apps/web/public/brand/ och apps/web/public/fonts/).
//
// Allt cachas i minnet (inkl. cache-miss) så vi inte slår mot disk per
// dokument.

function candidates(rel: string): string[] {
  const cwd = process.cwd();
  // Täck både dev (cwd = apps/web), monorepo-rot och Next standalone-output.
  return [
    path.join(cwd, 'public', rel),
    path.join(cwd, 'apps', 'web', 'public', rel),
    path.join(cwd, '..', 'public', rel),
    path.join(cwd, '.next', 'standalone', 'apps', 'web', 'public', rel)
  ];
}

async function readFirst(rel: string): Promise<Buffer | null> {
  for (const p of candidates(rel)) {
    try {
      return await fs.readFile(p);
    } catch {
      /* prova nästa kandidat */
    }
  }
  return null;
}

// 1×1 transparent PNG — giltig fallback för inbäddade SVG-diagram i DOCX
// (moderna Word-versioner renderar SVG:n; fallbacken används bara av äldre
// klienter). Undviker beroende av en rasteriserare (EU-suveränt, ren JS).
export const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

export type LogoVariant = 'light' | 'dark';

const logoCache = new Map<LogoVariant, Buffer | null>();

/**
 * Movexum-wordmark som PNG (loggorna i public/brand är SVG, vilka
 * dokument-libsen inte kan bädda in — PNG krävs).
 * - `light` = svart wordmark, för ljusa/vita ytor (innehållssidor, footer).
 * - `dark`  = vit wordmark, för mörka/brandfärgade ytor (omslag).
 */
export async function loadLogoPng(variant: LogoVariant): Promise<Buffer | null> {
  if (logoCache.has(variant)) return logoCache.get(variant) ?? null;
  const buf = await readFirst(`brand/movexum-wordmark-${variant}.png`);
  logoCache.set(variant, buf);
  return buf;
}

const builtinLogoCache = new Map<LogoVariant, DocumentLogo | null>();

/** Plattformens inbyggda bild som `DocumentLogo` (mått ur filhuvudet). */
export async function loadBuiltinLogo(variant: LogoVariant): Promise<DocumentLogo | null> {
  if (builtinLogoCache.has(variant)) return builtinLogoCache.get(variant) ?? null;
  const buf = await loadLogoPng(variant);
  const info = buf ? readImageInfo(buf) : null;
  const logo = buf && info ? { data: buf, type: info.type, width: info.width, height: info.height } : null;
  builtinLogoCache.set(variant, logo);
  return logo;
}

/**
 * Logotyperna ett dokument ritas med: de servern satt på specen (tenantens
 * uppladdade logotyper, § 66), annars plattformens inbyggda bild. Logotypen
 * är alltid en bild — saknas den helt ritas ingenting (aldrig text).
 */
export async function resolveLogos(spec: Pick<DocumentSpec, 'logos'>): Promise<DocumentLogos> {
  const [light, dark] = await Promise.all([
    spec.logos?.light ? Promise.resolve(spec.logos.light) : loadBuiltinLogo('light'),
    spec.logos?.dark ? Promise.resolve(spec.logos.dark) : loadBuiltinLogo('dark')
  ]);
  return {
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
    // Symbolen finns bara när en sådan laddats upp — aldrig en inbyggd reserv (§ 68).
    ...(spec.logos?.symbolLight ? { symbolLight: spec.logos.symbolLight } : {}),
    ...(spec.logos?.symbolDark ? { symbolDark: spec.logos.symbolDark } : {})
  };
}

export interface PdfFontSet {
  /** Nunito Sans Regular — brödtext. */
  regular: Buffer;
  /** Nunito Sans Bold — fetstil i brödtext. */
  bold: Buffer;
  /** Sora Regular — rubriker och stora siffror (normal vikt, som i Movexums kanaler). */
  heading: Buffer;
}

let pdfFontsTried = false;
let pdfFontsCache: PdfFontSet | null = null;

/**
 * TTF/OTF-typsnitt för PDF-inbäddning. pdf-lib/fontkit kan INTE läsa woff2
 * (saknar brotli), så de woff2-filer vi self-hostar för webben fungerar inte
 * här — separata .ttf/.otf krävs. Saknas de faller PDF:en tillbaka på
 * Helvetica (fortfarande snygg, men inte brand-typsnittet).
 */
export async function loadPdfFonts(): Promise<PdfFontSet | null> {
  if (pdfFontsTried) return pdfFontsCache;
  pdfFontsTried = true;
  const [regular, bold, heading] = await Promise.all([
    readFirst('fonts/NunitoSans-Regular.ttf'),
    readFirst('fonts/NunitoSans-Bold.ttf'),
    readFirst('fonts/Sora-Regular.ttf').then((b) => b ?? readFirst('fonts/Sora-SemiBold.ttf'))
  ]);
  if (regular && bold && heading) {
    pdfFontsCache = { regular, bold, heading };
  }
  return pdfFontsCache;
}
