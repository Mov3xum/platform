'use client';

import { useEffect, useState } from 'react';
import { embedSvgFonts, loadBrandFontCss } from '@/lib/svg-fonts';

/**
 * Typsnittsreglerna för inbäddning i SVG-bilder. `null` tills de hämtats
 * (några millisekunder — filerna är cachade av sidan), därefter en sträng
 * (tom om typsnitten inte gick att hämta).
 */
export function useBrandFontCss(): string | null {
  const [css, setCss] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void loadBrandFontCss().then((value) => {
      if (alive) setCss(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return css;
}

/**
 * Visar en server-renderad SVG (diagram, nyckeltal, dokumentförhandsvisning)
 * som bild MED Movexums typsnitt inbäddade (§ 17.9). Bilden laddas via en
 * blob-URL — ingen `dangerouslySetInnerHTML`, och den stora typsnittsdatan
 * kodas inte om vid varje omritning. Visas först när typsnitten är klara så
 * att texten inte hoppar från ett reservtypsnitt.
 */
export default function BrandSvgImage({
  svg,
  alt,
  className,
  width,
  height
}: {
  svg: string;
  alt: string;
  className?: string;
  /** Bildens mått — reserverar rätt höjd innan bilden laddats. */
  width?: number;
  height?: number;
}) {
  const css = useBrandFontCss();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (css === null) return;
    const blob = new Blob([embedSvgFonts(svg, css)], { type: 'image/svg+xml;charset=utf-8' });
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [svg, css]);

  const style = width && height ? { aspectRatio: `${width} / ${height}` } : undefined;
  if (!url) return <span className={className} style={style} role="img" aria-label={alt} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} className={className} style={style} />;
}
