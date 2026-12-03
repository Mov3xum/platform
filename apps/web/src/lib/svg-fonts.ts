// Movexums typsnitt i SVG-bilder (CLAUDE.md § 17.9 / § 62).
//
// En SVG som visas som bild (<img>, eller ritas på en canvas inför
// PNG/JPEG-nedladdning) laddar inga externa resurser och når inte sidans
// typsnitt — utan åtgärd faller texten tillbaka på Arial/Helvetica. Därför
// bäddas Sora och Nunito Sans in som data-URL i en <style> i själva SVG:n
// innan den visas eller rastreras. Typsnitten hämtas en gång per sidladdning
// från appens egna /fonts (self-hosted, inga CDN-anrop) och läggs aldrig i
// den SPARADE bilden — den lagrade SVG:n anger bara typsnitten vid namn.

/** Typsnittsfilerna (variabla WOFF2) och namnen SVG:erna anger. */
const BRAND_FONTS = [
  { family: 'Sora', weight: '100 800', url: '/fonts/sora-variable.woff2' },
  { family: 'Nunito Sans', weight: '200 1000', url: '/fonts/nunito-sans-variable.woff2' }
] as const;

/** @font-face-regler med typsnitten inbäddade som base64. */
export function brandFontFaceCss(fonts: Array<{ family: string; weight: string; base64: string }>): string {
  return fonts
    .filter((f) => f.base64)
    .map(
      (f) =>
        `@font-face{font-family:"${f.family}";font-style:normal;font-weight:${f.weight};src:url(data:font/woff2;base64,${f.base64}) format("woff2")}`
    )
    .join('');
}

/**
 * Lägger typsnittsreglerna först i SVG:n. Utan regler (typsnitten kunde inte
 * hämtas) eller utan <svg>-tagg returneras SVG:n oförändrad.
 */
export function embedSvgFonts(svg: string, css: string): string {
  if (!css) return svg;
  const m = svg.match(/<svg\b[^>]*>/);
  if (!m || m.index === undefined) return svg;
  const at = m.index + m[0].length;
  return `${svg.slice(0, at)}<defs><style>${css}</style></defs>${svg.slice(at)}`;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

let cssPromise: Promise<string> | null = null;

/**
 * Typsnittsreglerna för inbäddning (bara i webbläsaren). Hämtas en gång och
 * delas av alla bilder. Kan ett typsnitt inte hämtas utelämnas det — bilden
 * visas ändå, med reservtypsnitt för just den familjen.
 */
export function loadBrandFontCss(): Promise<string> {
  if (typeof window === 'undefined') return Promise.resolve('');
  if (!cssPromise) {
    cssPromise = Promise.all(
      BRAND_FONTS.map(async (f) => {
        try {
          const res = await fetch(f.url, { cache: 'force-cache' });
          if (!res.ok) return { ...f, base64: '' };
          return { ...f, base64: toBase64(await res.arrayBuffer()) };
        } catch {
          return { ...f, base64: '' };
        }
      })
    ).then((fonts) => {
      const css = brandFontFaceCss(fonts);
      // Misslyckades allt: försök igen vid nästa bild i stället för att
      // låsa fast reservtypsnittet för resten av sidladdningen.
      if (!css) cssPromise = null;
      return css;
    });
  }
  return cssPromise;
}

/** Data-URL för en SVG (utan typsnitt — använd `embedSvgFonts` först). */
export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
