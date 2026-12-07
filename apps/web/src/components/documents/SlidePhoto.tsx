'use client';

import { useEffect, useId, useState } from 'react';
import type { SlidePhotoMask } from '@/lib/documents/types';
import { maskPath, svgPath } from '@/lib/documents/deck-shapes';
import { statementPatternBox } from '@/lib/documents/doc-layout';
import { Icon } from '@/components/proto/Icon';
import { useDocLogos } from './DocLogo';

// Foton i dokumentpanelens bilder (§ 67): ett foto med en form lagd över
// (rundad, cirkel, båge, sned, kryss — eller organisationens logotyp),
// logotypen som mönster på budskapsbilden och väljaren som byter en bilds foto
// mot ett annat ur bildbanken. Formerna kommer ur samma modul som filen ritas
// med (deck-shapes.ts); logotypen läggs som mask i webbläsaren.

const BOX = 100;

/** Ett foto med en form över. Utan foto (eller om det inte kan läsas) ritas formen i accentfärgen. */
export function MaskedPhoto({ mask, photo, style }: { mask: SlidePhotoMask; photo?: string; style?: React.CSSProperties }) {
  const id = `mx-mask-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const logos = useDocLogos();
  const [broken, setBroken] = useState<string | null>(null);
  const show = !!photo && broken !== photo;
  if (mask === 'logo') {
    // Logotypen som form: dess genomskinlighet avgör var fotot syns. Saknas
    // logotypen visas bilden rak — som i filen.
    const logo = logos.light ?? logos.dark;
    const maskCss: React.CSSProperties = logo
      ? {
          WebkitMaskImage: `url("${logo.url}")`,
          maskImage: `url("${logo.url}")`,
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskPosition: 'center'
        }
      : {};
    return (
      <div style={{ position: 'relative', width: '100%', aspectRatio: '1', overflow: 'hidden', background: show ? undefined : 'var(--doc-accent)', ...maskCss, ...style }} role="img" aria-label={show ? 'Foto' : 'Logotypen i accentfärgen'}>
        {show && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(photo ?? null)} />
        )}
      </div>
    );
  }
  const d = svgPath(maskPath(mask, BOX, BOX));
  return (
    <svg viewBox={`0 0 ${BOX} ${BOX}`} style={{ display: 'block', width: '100%', aspectRatio: '1', ...style }} role="img" aria-label={show ? 'Foto' : 'Form i accentfärgen'}>
      <defs>
        <clipPath id={id}>
          <path d={d} />
        </clipPath>
      </defs>
      {show ? (
        <image href={photo} width={BOX} height={BOX} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${id})`} onError={() => setBroken(photo ?? null)} />
      ) : (
        <path d={d} fill="var(--doc-accent)" />
      )}
    </svg>
  );
}

/** Ett foto som fyller sin yta rakt av (beskuret). Utan foto: accentfärgad yta. */
export function FillPhoto({ photo }: { photo?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!photo || broken === photo) return <div style={{ position: 'absolute', inset: 0, background: 'var(--doc-accent)' }} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(photo)} />;
}

/** Mönstret på budskapsbilden: logotypen stor och svag, delvis utanför kanten (6 em = 1 tum). */
export function LogoPattern() {
  const logo = useDocLogos().dark;
  const [broken, setBroken] = useState(false);
  if (!logo || broken) return null;
  const box = statementPatternBox(logo.width / logo.height);
  const em = (inch: number) => `${(inch * 6).toFixed(2)}em`;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="mx-slide-pattern"
      style={{ left: em(box.x), top: em(box.y), width: em(box.w), height: em(box.h) }}
      src={logo.url}
      alt=""
      draggable={false}
      onError={() => setBroken(true)}
    />
  );
}

export interface PickerPhoto {
  id: string;
  title: string;
  album: string;
  url: string;
}

const CHIP =
  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition';
const CHIP_OFF = 'border-default bg-surface text-foreground-muted hover:border-strong hover:text-foreground';
const CHIP_ON = 'border-strong bg-canvas-muted text-foreground';

/**
 * Väljer foto för en bild: ett foto ur bildbanken, "Välj åt mig" (plattformens
 * foton i tur och ordning) eller ingen bild. Listan hämtas en gång per
 * dokument (`photos` ägs av den som öppnar väljaren).
 */
export function PhotoPicker({
  photos,
  error,
  value,
  allowAuto,
  onPick,
  onClose
}: {
  /** null = hämtas. */
  photos: PickerPhoto[] | null;
  error: string | null;
  /** Bildbankens id, 'none', eller undefined (plattformen väljer). */
  value: string | undefined;
  /** Bilden får ett foto även utan val (omslag, avsnitt, citat …). */
  allowAuto: boolean;
  onPick: (next: string | undefined) => void;
  onClose: () => void;
}) {
  const [album, setAlbum] = useState<string>('');
  const albums = Array.from(new Set((photos ?? []).map((p) => p.album).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'sv'));
  useEffect(() => {
    if (album && !albums.includes(album)) setAlbum('');
  }, [album, albums]);
  const shown = (photos ?? []).filter((p) => !album || p.album === album);
  return (
    <div className="mt-3 rounded-xl border border-default bg-surface p-3" role="group" aria-label="Välj foto">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] font-medium text-foreground">Foto på bilden</span>
        {allowAuto && (
          <button type="button" aria-pressed={value === undefined} onClick={() => onPick(undefined)} className={`${CHIP} ${value === undefined ? CHIP_ON : CHIP_OFF}`}>
            Välj åt mig
          </button>
        )}
        <button
          type="button"
          aria-pressed={value === 'none' || (!allowAuto && value === undefined)}
          onClick={() => onPick(allowAuto ? 'none' : undefined)}
          className={`${CHIP} ${value === 'none' || (!allowAuto && value === undefined) ? CHIP_ON : CHIP_OFF}`}
        >
          Ingen bild
        </button>
        <span className="flex-1" />
        <button type="button" onClick={onClose} className={`${CHIP} ${CHIP_OFF}`}>
          <Icon name="check" size={12} /> Klar
        </button>
      </div>
      {albums.length > 1 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
          <button type="button" aria-pressed={!album} onClick={() => setAlbum('')} className={`rounded-full border px-2.5 py-0.5 transition ${!album ? CHIP_ON : CHIP_OFF}`}>
            Alla
          </button>
          {albums.map((a) => (
            <button key={a} type="button" aria-pressed={album === a} onClick={() => setAlbum(a)} className={`rounded-full border px-2.5 py-0.5 transition ${album === a ? CHIP_ON : CHIP_OFF}`}>
              {a}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <p className="mt-3 text-[12.5px] text-movexum-morkorange" role="alert">
          {error}
        </p>
      ) : photos === null ? (
        <p className="mt-3 text-[12.5px] text-foreground-subtle">Hämtar bildbanken …</p>
      ) : photos.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-foreground-muted">
          Bildbanken är tom. Ladda upp foton under Kommunikation → Bildbank, så går de att välja här.
        </p>
      ) : (
        <div className="mt-3 grid max-h-[300px] grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 overflow-y-auto pr-1">
          {shown.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick(p.id)}
              aria-pressed={value === p.id}
              title={p.title}
              aria-label={p.title || 'Foto'}
              className={`group relative overflow-hidden rounded-lg border bg-canvas-muted outline-none transition focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
                value === p.id ? 'border-brand ring-2 ring-brand' : 'border-default hover:border-strong'
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" loading="lazy" draggable={false} className="block aspect-[4/3] w-full object-cover" />
              <span className="block truncate px-1.5 py-1 text-left text-[10.5px] text-foreground-muted">{p.title || 'Foto'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
