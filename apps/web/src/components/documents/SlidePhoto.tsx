'use client';

import { useCallback, useEffect, useState } from 'react';
import { statementPatternBox } from '@/lib/documents/doc-layout';
import { Icon } from '@/components/proto/Icon';
import { useDocLogos } from './DocLogo';

// Foton i dokumentpanelens bilder (§ 68): ett foto rakt i sin yta, symbolen
// som mönster på budskapsbilden och väljaren som byter en bilds foto mot ett
// annat ur bildbanken.

/** Ett foto som fyller sin yta rakt av (beskuret). Utan foto: accentfärgad yta. */
export function FillPhoto({ photo }: { photo?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!photo || broken === photo) return <div style={{ position: 'absolute', inset: 0, background: 'var(--doc-accent)' }} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(photo)} />;
}

/** Mönstret på budskapsbilden: organisationens uppladdade symbol, stor och svag (6 em = 1 tum). Aldrig en ordbild. */
export function LogoPattern() {
  const logo = useDocLogos().symbolDark;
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

/** Miniatyren för ett foto i bildbanken (Kommunikationsportalens tenant-scopade proxy, § 62). */
export const bankPhotoUrl = (id: string) => `/api/kommunikation/resources/${id}/file?thumb=1`;

/**
 * Bildbankens foton till fotoväljaren: hämtas första gången väljaren öppnas
 * och behålls sedan. `retry` nollställer ett fel så nästa öppning försöker igen.
 */
export function usePhotoBank(open: boolean): { photos: PickerPhoto[] | null; error: string | null; retry: () => void } {
  const [photos, setPhotos] = useState<PickerPhoto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || photos !== null || error) return;
    let alive = true;
    fetch('/api/documents/photos', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { photos?: PickerPhoto[] };
        if (alive) setPhotos(Array.isArray(body.photos) ? body.photos : []);
      })
      .catch(() => {
        if (alive) setError('Bildbanken kunde inte hämtas. Stäng väljaren och försök igen.');
      });
    return () => {
      alive = false;
    };
  }, [open, photos, error]);
  const retry = useCallback(() => setError(null), []);
  return { photos, error, retry };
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
