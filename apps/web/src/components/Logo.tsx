/*
 * Logotypen (CLAUDE.md § 2.1, § 66).
 *
 * Logotypen är ALLTID en bild — aldrig ordet "movexum" satt i text. Bilden är
 * den som skickas in (`logoLightUrl`/`logoDarkUrl`: Inställningar → Utseende
 * eller Kommunikationsportalens logotyper), annars organisationens logotyp
 * via den publika logotypadressen, som i sista hand ger plattformens
 * inbyggda bild.
 *
 * Varianter:
 *   - `auto` (default): följer dark mode via `.dark`-klassen på <html> —
 *     logotypen för ljus yta i ljust läge, den för mörk yta i mörkt. Använd
 *     denna överallt där ytan följer temat (rail, header).
 *   - `light` / `dark`: tvingar läget — BARA för ytor som alltid är ljusa
 *     respektive mörka oavsett tema (t.ex. en mörk bildpanel på login).
 *   - `flex`: logotypen för ljus yta (eller den enda som skickats in).
 *
 * Varje läge visar sin EGEN bild. Vi lånar aldrig det andra lägets: en vit
 * logotyp på vit canvas (eller tvärtom) blir osynlig.
 */

import Link from 'next/link';
import Image from 'next/image';

type LogoProps = {
  href?: string;
  className?: string;
  width?: number;
  height?: number;
  variant?: 'auto' | 'light' | 'dark' | 'flex';
  logoLightUrl?: string;
  logoDarkUrl?: string;
};

// Organisationens logotyp utan att anroparen skickat någon: den publika
// adressen svarar alltid med en bild (uppladdad → inställningens → inbyggd).
const DEFAULT_LOGO_SRC = { light: '/api/public/logo/default/light', dark: '/api/public/logo/default/dark' } as const;

export function Logo({
  href = '/',
  className = '',
  width = 140,
  height = 32,
  variant = 'auto',
  logoLightUrl,
  logoDarkUrl
}: LogoProps) {
  const imgStyle: React.CSSProperties = {
    width: 'auto',
    maxWidth: `${width}px`,
    maxHeight: `${height}px`,
    objectFit: 'contain',
    display: 'block'
  };

  const image = (src: string) => (
    <Image src={src} alt="Logotyp" width={width} height={height} style={imgStyle} unoptimized />
  );

  const renderMode = (mode: 'light' | 'dark') =>
    image((mode === 'light' ? logoLightUrl : logoDarkUrl) || DEFAULT_LOGO_SRC[mode]);

  return (
    <Link
      href={href}
      aria-label="Movexum – startsida"
      className={'inline-flex items-center ' + className}
      style={{ textDecoration: 'none' }}
    >
      {variant === 'auto' ? (
        <>
          {/* Ljust läge — döljs av `.dark` på <html> */}
          <span className="block dark:hidden">{renderMode('light')}</span>
          {/* Mörkt läge */}
          <span className="hidden dark:block">{renderMode('dark')}</span>
        </>
      ) : variant === 'light' ? (
        renderMode('light')
      ) : variant === 'dark' ? (
        renderMode('dark')
      ) : (
        /* flex — den logotyp som skickats in, annars den för ljus yta */
        image(logoLightUrl || logoDarkUrl || DEFAULT_LOGO_SRC.light)
      )}
    </Link>
  );
}
