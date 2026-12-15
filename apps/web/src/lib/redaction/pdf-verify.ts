/**
 * Kontroll av den maskade PDF:en (CLAUDE.md § 71).
 *
 * Filen byggs av pdf-lib men kontrolleras här med ett ANNAT bibliotek
 * (pdf.js): den färdiga filens byte läses in på nytt, och för varje sida
 * prövas att den består av exakt en bild, att ingen text går att läsa ut och
 * att varje maskerad yta är helsvart i de pixlar filen faktiskt innehåller.
 * Ett fel i bygget kan därför inte dölja sig bakom samma fel i kontrollen.
 * Sist läses filens råa byte utan något bibliotek (pdf-structure.ts): filen
 * ska ha EN revision och inga andra objekt än sidbilderna.
 */
import { masksForPage, type RedactionMask } from '@platform/shared';
import { inspectMaskedPdfStructure } from './pdf-structure';
import { countUnmaskedPixels, pixelRectsFor } from './raster';

export interface MaskedPdfCheck {
  pages: number;
  textChars: number;
  annotations: number;
  attachments: number;
  hasJavascript: boolean;
  hasOutline: boolean;
  hasForms: boolean;
  hasXmpMetadata: boolean;
  /** Dokumentinformation utöver hur filen skapats (titel, författare …). */
  extraInfoKeys: string[];
  imagesOnly: boolean;
  /** Maskerade ytor som kontrollerats pixel för pixel. */
  pixelCheckedMasks: number;
  /** Pixlar inom maskerade ytor som inte är helsvarta. */
  unmaskedPixels: number;
  /** PDF-revisioner i filen (ska vara 1 — fler betyder att tidigare innehåll kan ligga kvar). */
  revisions: number;
  /** Filen består bara av sidbilder, deras ritinstruktioner och sin egen innehållsförteckning. */
  structureOk: boolean;
  problems: string[];
  ok: boolean;
}

const HARMLESS_INFO_KEYS = new Set([
  'PDFFormatVersion',
  'Language',
  'EncryptFilterName',
  'IsLinearized',
  'IsAcroFormPresent',
  'IsXFAPresent',
  'IsCollectionPresent',
  'IsSignaturesPresent',
  'Producer',
  'Creator',
  'CreationDate',
  'ModDate'
]);

interface PdfjsImage {
  data?: Uint8Array | Uint8ClampedArray;
  width?: number;
  height?: number;
  kind?: number;
}

interface PdfjsObjects {
  get(objId: string, callback: (data: unknown) => void): unknown;
}

/** Bilden avkodas asynkront — vänta tills den är klar (högst 30 s). */
function resolveImage(objs: PdfjsObjects, objId: string): Promise<PdfjsImage | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 30_000);
    try {
      objs.get(objId, (data) => {
        clearTimeout(timer);
        resolve((data as PdfjsImage | null) ?? null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // Samma skäl som i lib/ai/attachments.ts: worker-modulen måste importeras
  // med en literal specifier för att följa med i standalone-bygget.
  if (!(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker) {
    // @ts-expect-error — pdfjs-dist skeppar ingen typdeklaration för worker-entryn.
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  }
  return pdfjs;
}

/** Antal sidor i en PDF. Kastar om filen är trasig eller lösenordsskyddad. */
export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false
  }).promise;
  try {
    return doc.numPages;
  } finally {
    await doc.destroy();
  }
}

export async function verifyMaskedPdf(
  bytes: Uint8Array,
  expected: { pages: number; masks: readonly RedactionMask[] }
): Promise<MaskedPdfCheck> {
  const pdfjs = await loadPdfjs();
  const problems: string[] = [];
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false
  }).promise;

  let textChars = 0;
  let annotations = 0;
  let imagesOnly = true;
  let pixelCheckedMasks = 0;
  let unmaskedPixels = 0;

  try {
    if (doc.numPages !== expected.pages) {
      problems.push(`Filen har ${doc.numPages} sidor, väntat ${expected.pages}.`);
    }
    // `dependency` är pdf.js egen markör för att bilden ska laddas — ingen
    // ritoperation i filen.
    const allowedOps = new Set<number>([
      pdfjs.OPS.dependency,
      pdfjs.OPS.save,
      pdfjs.OPS.restore,
      pdfjs.OPS.transform,
      pdfjs.OPS.paintImageXObject
    ]);

    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      try {
        const text = await page.getTextContent();
        for (const item of text.items) {
          if ('str' in item) textChars += item.str.length;
        }
        annotations += (await page.getAnnotations()).length;

        const ops = await page.getOperatorList();
        const imageArgs: unknown[][] = [];
        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          if (!allowedOps.has(fn)) imagesOnly = false;
          if (fn === pdfjs.OPS.paintImageXObject) imageArgs.push(ops.argsArray[i] as unknown[]);
        }
        if (imageArgs.length !== 1) {
          imagesOnly = false;
          continue;
        }

        const pageMasks = masksForPage(expected.masks, n);
        if (pageMasks.length === 0) continue;
        const objId = String(imageArgs[0][0]);
        const image = await resolveImage(objId.startsWith('g_') ? page.commonObjs : page.objs, objId);
        if (!image?.data || !image.width || !image.height) {
          problems.push(`Sidan ${n}: bilden kunde inte läsas för kontroll.`);
          continue;
        }
        const bytesPerPixel = Math.round(image.data.length / (image.width * image.height));
        if (bytesPerPixel !== 3 && bytesPerPixel !== 4) {
          problems.push(`Sidan ${n}: bilden har ett oväntat pixelformat.`);
          continue;
        }
        const rects = pixelRectsFor(pageMasks, image.width, image.height);
        const bad = countUnmaskedPixels(image.data, image.width, bytesPerPixel, rects);
        unmaskedPixels += bad;
        pixelCheckedMasks += pageMasks.length;
        if (bad > 0) problems.push(`Sidan ${n}: ${bad} pixlar i maskerade ytor är inte svarta.`);
      } finally {
        page.cleanup();
      }
    }

    const attachmentsMap = (await doc.getAttachments()) as Record<string, unknown> | null;
    const attachments = attachmentsMap ? Object.keys(attachmentsMap).length : 0;
    const hasJavascript = Boolean(await doc.getJSActions());
    const outline = await doc.getOutline();
    const hasOutline = Array.isArray(outline) && outline.length > 0;
    const fields = (await doc.getFieldObjects()) as Record<string, unknown> | null;
    const hasForms = Boolean(fields && Object.keys(fields).length > 0);
    const meta = await doc.getMetadata();
    const hasXmpMetadata = Boolean(meta.metadata);
    const info = (meta.info ?? {}) as Record<string, unknown>;
    const extraInfoKeys = Object.keys(info).filter((k) => {
      if (HARMLESS_INFO_KEYS.has(k)) return false;
      const v = info[k];
      return !(v === null || v === undefined || v === '' || v === false);
    });

    if (textChars > 0) problems.push(`Filen innehåller ${textChars} tecken läsbar text.`);
    if (annotations > 0) problems.push(`Filen innehåller ${annotations} kommentarer eller länkar.`);
    if (attachments > 0) problems.push(`Filen innehåller ${attachments} bilagor.`);
    if (hasJavascript) problems.push('Filen innehåller skript.');
    if (hasOutline) problems.push('Filen innehåller bokmärken.');
    if (hasForms) problems.push('Filen innehåller formulärfält.');
    if (hasXmpMetadata) problems.push('Filen innehåller inbäddad metadata.');
    if (extraInfoKeys.length > 0) problems.push(`Filen innehåller dokumentuppgifter: ${extraInfoKeys.join(', ')}.`);
    if (!imagesOnly) problems.push('En sida innehåller annat än en bild.');
    if (pixelCheckedMasks !== expected.masks.length) {
      problems.push(`${expected.masks.length - pixelCheckedMasks} maskningar kunde inte kontrolleras.`);
    }
    // Filens råa byte, utan PDF-bibliotek: en revision och inga okända objekt.
    const structure = inspectMaskedPdfStructure(bytes, expected.pages);
    problems.push(...structure.problems);

    return {
      pages: doc.numPages,
      textChars,
      annotations,
      attachments,
      hasJavascript,
      hasOutline,
      hasForms,
      hasXmpMetadata,
      extraInfoKeys,
      imagesOnly,
      pixelCheckedMasks,
      unmaskedPixels,
      revisions: structure.revisions,
      structureOk: structure.ok,
      problems,
      ok: problems.length === 0
    };
  } finally {
    await doc.destroy();
  }
}
