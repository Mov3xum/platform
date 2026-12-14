/**
 * pdf.js i webbläsaren för maskningseditorn (CLAUDE.md § 71).
 *
 * Sidorna ritas lokalt i webbläsaren — originalfilen lämnar aldrig plattformen.
 * (Sidornas TEXT skickas till AI-tjänsten bara när användaren själv ber om
 * förslag, § 71.7.)
 * pdf.js, dess arbetartråd och standardtypsnitten serveras som statiska filer
 * från appens egen origin (`public/pdfjs/`, inga CDN). Biblioteket laddas med
 * webbläsarens egen `import()` och går INTE genom bundlern: serverbygget får
 * då aldrig en import av webbläsarvarianten av pdf.js (den kräver nyare Node
 * än produktionsimagen kör). Ett test (lib/redaction/pdfjs-assets.test.ts)
 * låser att filerna är desamma som i installerad pdfjs-dist. Det är
 * LEGACY-bygget som serveras: det fungerar även i äldre Safari och Firefox,
 * som saknar funktioner det vanliga bygget förutsätter.
 * `isEvalSupported: false` krävs av CSP:n.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { RedactionTextItem } from '@platform/shared';

type Pdfjs = typeof import('pdfjs-dist');

const PDFJS_BASE = '/pdfjs';

let pdfjsPromise: Promise<Pdfjs> | null = null;

export function loadPdfjs(): Promise<Pdfjs> {
  if (typeof window === 'undefined') return Promise.reject(new Error('pdf.js laddas bara i webbläsaren.'));
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = (await import(/* webpackIgnore: true */ `${PDFJS_BASE}/pdf.min.mjs`)) as Pdfjs;
      if (!pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.mjs`;
      }
      return pdfjs;
    })();
    pdfjsPromise.catch(() => {
      pdfjsPromise = null;
    });
  }
  return pdfjsPromise;
}

export interface PageSize {
  /** Sidans bredd och höjd i punkter, efter rotation. */
  width: number;
  height: number;
}

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  sizes: PageSize[];
}

export async function openPdf(bytes: ArrayBuffer): Promise<OpenedPdf> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    standardFontDataUrl: `${PDFJS_BASE}/standard_fonts/`,
    enableXfa: false
  }).promise;
  const sizes: PageSize[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height });
  }
  return { doc, sizes };
}

/** Ritar en sida på en canvas mot vit bakgrund. Samma väg för visning och för den maskade filen. */
export async function renderPage(
  page: PDFPageProxy,
  scale: number,
  canvas: HTMLCanvasElement
): Promise<{ cancel: () => void; done: Promise<void> }> {
  const viewport = page.getViewport({ scale });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Webbläsaren kunde inte skapa en rityta.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({ canvasContext: ctx, viewport });
  return {
    cancel: () => task.cancel(),
    done: task.promise.then(
      () => undefined,
      (err: unknown) => {
        if ((err as { name?: string } | null)?.name === 'RenderingCancelledException') return;
        throw err;
      }
    )
  };
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Sidan kunde inte göras om till en bild.'))), 'image/png');
  });
}

export interface TextHit {
  page: number;
  /** Andelar av sidan. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Hela textradens (textstyckets) vågräta utsträckning, som andelar av sidan. */
  lineX: number;
  lineW: number;
  snippet: string;
}

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/**
 * Letar efter en text på en sida och ger träffarnas ungefärliga läge. Läget
 * räknas ur textstyckets bredd (tecknen antas lika breda), så träffens ruta
 * tas till med marginal och ska alltid kontrolleras med ögat.
 */
export async function findTextOnPage(page: PDFPageProxy, pageNumber: number, term: string): Promise<TextHit[]> {
  const needle = term.trim().toLowerCase();
  if (needle.length < 2) return [];
  const pdfjs = await loadPdfjs();
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const hits: TextHit[] = [];
  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const item = raw as unknown as TextItemLike;
    const text = item.str;
    if (!text) continue;
    const lower = text.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(needle, from);
      if (idx === -1) break;
      from = idx + needle.length;
      const tx = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
      // Bara vågrät text får en ruta; roterad text rapporteras med hela sidan
      // som läge så att den inte missas.
      const rotated = Math.abs(tx[1]) > 0.01 || Math.abs(tx[2]) > 0.01;
      const fontHeight = Math.hypot(tx[2], tx[3]) || item.height || 10;
      const snippet = text.slice(Math.max(0, idx - 20), idx + needle.length + 20).trim();
      if (rotated || text.length === 0 || item.width <= 0) {
        hits.push({ page: pageNumber, x: 0, y: 0, w: 0, h: 0, lineX: 0, lineW: 0, snippet });
        continue;
      }
      const charWidth = item.width / text.length;
      const left = tx[4] + charWidth * idx - charWidth;
      const right = tx[4] + charWidth * (idx + needle.length) + charWidth;
      const top = tx[5] - fontHeight * 1.05;
      const bottom = tx[5] + fontHeight * 0.3;
      const x = Math.max(0, left / viewport.width);
      const y = Math.max(0, top / viewport.height);
      const lineX = Math.max(0, (tx[4] - charWidth) / viewport.width);
      hits.push({
        page: pageNumber,
        x,
        y,
        w: Math.min(1, right / viewport.width) - x,
        h: Math.min(1, bottom / viewport.height) - y,
        lineX,
        lineW: Math.min(1, (tx[4] + item.width + charWidth) / viewport.width) - lineX,
        snippet
      });
    }
  }
  return hits;
}

/**
 * Sidans text som stycken med läge (andelar av sidan) — underlaget för
 * AI-förslagen (§ 71.7). Roterad text får inget läge och räknas i `rotated`;
 * den läses inte av AI:n och får maskas för hand.
 */
export async function readPageTextItems(page: PDFPageProxy): Promise<{ items: RedactionTextItem[]; rotated: number }> {
  const pdfjs = await loadPdfjs();
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items: RedactionTextItem[] = [];
  let rotated = 0;
  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const item = raw as unknown as TextItemLike;
    if (!item.str || !item.str.trim()) continue;
    const tx = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
    if (Math.abs(tx[1]) > 0.01 || Math.abs(tx[2]) > 0.01 || item.width <= 0) {
      rotated++;
      continue;
    }
    const fontHeight = Math.hypot(tx[2], tx[3]) || item.height || 10;
    items.push({
      str: item.str,
      x: tx[4] / viewport.width,
      y: (tx[5] - fontHeight * 0.9) / viewport.height,
      w: item.width / viewport.width,
      h: (fontHeight * 1.1) / viewport.height
    });
  }
  return { items, rotated };
}
