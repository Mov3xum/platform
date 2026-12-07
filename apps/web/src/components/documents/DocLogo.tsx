'use client';

import { createContext, useContext, useState } from 'react';
import type { DocumentLogoRefs } from '@/lib/documents/doc-edit';
import { LOGO_RATIO } from '@/lib/documents/brand';
import { fitLogo } from '@/lib/documents/deck-layout';

// Logotypen i dokumentpanelen (§ 66): samma bild som filen bär — tenantens
// uppladdade logotyp ur Kommunikationsportalen, annars plattformens inbyggda
// bild. Logotypen är alltid en bild; saknas den (eller kan den inte läsas)
// visas ingenting — aldrig text.

const DocLogosContext = createContext<DocumentLogoRefs>({ light: null, dark: null });

export function DocLogosProvider({ logos, children }: { logos: DocumentLogoRefs; children: React.ReactNode }) {
  return <DocLogosContext.Provider value={logos}>{children}</DocLogosContext.Provider>;
}

/** Dokumentets logotyper (för former och mönster, § 67). */
export function useDocLogos(): DocumentLogoRefs {
  return useContext(DocLogosContext);
}

/**
 * `dark` = logotypen för mörk yta. `em` är platsens höjd i em — logotypen
 * passas in med samma regel som i filen (`fitLogo`), så en kvadratisk symbol
 * får växa på höjden och en bred ordbild håller platsens höjd.
 */
export function DocLogo({ dark, em = 1.26 }: { dark: boolean; em?: number }) {
  const logos = useContext(DocLogosContext);
  const logo = dark ? logos.dark : logos.light;
  const [broken, setBroken] = useState(false);
  if (!logo || broken) return null;
  const box = fitLogo(logo, em, LOGO_RATIO);
  return (
    // Dokumentets yta är alltid ljus eller mörk oavsett appens tema — därför
    // bilden direkt, inte <Logo />.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="mx-doc-wordmark"
      style={{ height: `${box.h.toFixed(3)}em`, width: `${box.w.toFixed(3)}em`, marginBlock: `${box.dy.toFixed(3)}em` }}
      src={logo.url}
      alt="Logotyp"
      draggable={false}
      onError={() => setBroken(true)}
    />
  );
}
