// PNG-version av en logotyp, gjord i webbläsaren (canvas) — § 66.
//
// Dokumenten (PowerPoint, PDF, Word) kan bara bädda in PNG och JPEG, och
// servern har ingen rasterare (ren JS, EU-suveränt). En logotyp i SVG eller
// WEBP — eller en mycket stor bild — ritas därför om till en PNG med
// genomskinlig bakgrund när den laddas upp. Originalfilen rörs inte.
//
// Fail-soft: kan bilden inte ritas (trasig fil, okänt format) returneras
// null och logotypen sparas utan PNG-version; portalen säger då att den
// inte kan användas i dokument.

import {
  COMM_LOGO_RASTER_MAX_BYTES,
  COMM_LOGO_RASTER_MAX_EDGE,
  COMM_LOGO_RASTERIZABLE_MIMES
} from '@platform/shared';

export function canRasterizeLogo(mime: string): boolean {
  return (COMM_LOGO_RASTERIZABLE_MIMES as readonly string[]).includes(mime);
}

function parseLength(raw: string | null): number {
  if (!raw) return 0;
  const m = /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/i.exec(raw);
  return m ? Number(m[1]) : 0;
}

/** En SVG med uttalad bredd och höjd — annars ritar webbläsaren den i 300×150 eller inte alls. */
function sizedSvg(text: string): { blob: Blob; width: number; height: number } | null {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  } catch {
    return null;
  }
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) return null;
  let w = parseLength(svg.getAttribute('width'));
  let h = parseLength(svg.getAttribute('height'));
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    w = vb[2];
    h = vb[3];
  }
  if (!w || !h) return null;
  if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const scale = COMM_LOGO_RASTER_MAX_EDGE / Math.max(w, h);
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  const xml = new XMLSerializer().serializeToString(svg);
  return { blob: new Blob([xml], { type: 'image/svg+xml' }), width, height };
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Bilden kunde inte läsas.'));
    };
    img.src = url;
  });
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/**
 * Ritar logotypen till en PNG (genomskinlig bakgrund, längsta sida högst
 * 1 600 bildpunkter). null = kunde inte göras.
 */
export async function rasterizeLogo(source: Blob, mime: string): Promise<Blob | null> {
  if (typeof window === 'undefined' || !canRasterizeLogo(mime)) return null;
  try {
    let img: HTMLImageElement;
    let width: number;
    let height: number;
    if (mime === 'image/svg+xml') {
      const sized = sizedSvg(await source.text());
      if (!sized) return null;
      img = await loadImage(sized.blob);
      width = sized.width;
      height = sized.height;
    } else {
      img = await loadImage(source);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h) return null;
      const scale = Math.min(1, COMM_LOGO_RASTER_MAX_EDGE / Math.max(w, h));
      width = Math.max(1, Math.round(w * scale));
      height = Math.max(1, Math.round(h * scale));
    }
    // Blir filen för stor provas en mindre bild — en logotyp på ett omslag
    // är aldrig bredare än några hundra bildpunkter.
    for (const factor of [1, 0.6, 0.35]) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * factor));
      canvas.height = Math.max(1, Math.round(height * factor));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await toPng(canvas);
      if (blob && blob.size > 0 && blob.size <= COMM_LOGO_RASTER_MAX_BYTES) return blob;
    }
    return null;
  } catch {
    return null;
  }
}
