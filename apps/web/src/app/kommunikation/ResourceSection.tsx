'use client';

import { useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  COMM_ALBUM_MAX,
  COMM_BULK_UPLOAD_MAX,
  COMM_LOGO_BACKDROPS,
  COMM_LOGO_BACKDROP_LABEL,
  COMM_PHOTO_MAX_EDGE,
  COMM_RESOURCE_BADGES,
  COMM_RESOURCE_BADGE_LABEL,
  COMM_RESOURCE_DESCRIPTION_MAX,
  COMM_RESOURCE_TITLE_MAX,
  commLogoNeedsRaster,
  commResourceKindLabel,
  commTitleFromFilename,
  groupCommPhotosByAlbum,
  isCommLogoPreviewable,
  pickDocumentLogos,
  resolveCommResourceMime,
  validateCommLogo,
  validateCommPhoto,
  validateCommResourceFile,
  type CommLogoBackdrop,
  type CommResourceSection
} from '@platform/shared';
import { resizeImageFile } from '@/lib/image-resize';
import { rasterizeLogo } from '@/lib/logo-raster';
import { deleteCommResourceAction, saveCommResourceAction } from '@/lib/actions/communication';
import { actionErrorMessage } from '@/lib/action-error';
import type { CommResourceRow } from '@/lib/communication/data';
import { CELL_GRID, Cell, LABEL, LINK, LOGO_GRID, LogoFrame, Notice, QUIET } from './ui';

// Material i en sektion av Kommunikationsportalen (§ 62): länk eller
// nedladdning, och — för admin/incubator_lead/coach — lägg till / ändra /
// ta bort. Filer laddas upp via route-handlern (inte server action, § 18.2);
// länk-material sparas med server action. Klienten förvaliderar; servern är
// gränsen.
//
// Bildbanken och logotyperna laddas upp MÅNGA åt gången (en rad per fil,
// rubriken ur filnamnet). Bildbankens foton ligger i album som visas
// hopfällda — en rad miniatyrer per album tills man väljer att se alla.

const FIELD = 'block text-[12px] font-semibold text-foreground';
const INPUT =
  'mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila';

const PHOTO_ACCEPT = '.jpg,.jpeg,.png';
const LOGO_ACCEPT = '.svg,.png,.jpg,.jpeg,.webp,.eps,.ai,.pdf,.zip';
const FILE_ACCEPT = '.pdf,.pptx,.potx,.docx,.dotx,.xlsx,.png,.jpg,.jpeg,.webp,.svg,.eps,.ai,.zip,.txt,.md';

function formatSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function isInternal(href: string) {
  return href.startsWith('/');
}

/** Märkning som neutral text: "Extern" (får delas utåt) eller "Intern". */
function badgeText(badge: string): string | null {
  if (badge === 'extern') return 'Extern';
  if (badge === 'intern') return 'Intern';
  return null;
}

function fileHrefOf(row: CommResourceRow): string | null {
  return row.file ? `/api/kommunikation/resources/${row.id}/file` : null;
}

/** Miniatyr via proxyn; `v` gör att ett bytt foto får en ny adress. */
function thumbSrc(row: CommResourceRow): string {
  return `/api/kommunikation/resources/${row.id}/file?thumb=1&v=${encodeURIComponent(row.updated)}`;
}

function metaOf(row: CommResourceRow): string {
  return [
    badgeText(row.badge),
    row.file ? commResourceKindLabel(row.mime, row.filename) : null,
    row.size_bytes ? formatSize(row.size_bytes) : null
  ]
    .filter(Boolean)
    .join(' · ');
}

type Prepared = { ok: true; file: File; raster?: Blob } | { ok: false; error: string };

/** Förvaliderar en fil för sektionen; bildbankens foton skalas ned först. */
async function prepareFile(section: CommResourceSection, input: File): Promise<Prepared> {
  let file = input;
  const mime = resolveCommResourceMime(file.type, file.name) || file.type;
  if (section === 'bildbank') {
    const check = validateCommPhoto(mime);
    if (!check.ok) return check;
    // JPEG/PNG — aldrig WebP, som dokumenten inte kan bädda in.
    file = await resizeImageFile(file, { maxEdge: COMM_PHOTO_MAX_EDGE, allowWebp: false, skipBelowBytes: 1_500_000 });
  }
  let raster: Blob | undefined;
  if (section === 'logotyper') {
    const check = validateCommLogo(mime);
    if (!check.ok) return check;
    // Dokumenten kan bara bädda in PNG/JPEG: en logotyp i SVG eller WEBP (eller
    // en mycket stor bild) får en PNG-version som ritas här i webbläsaren (§ 66).
    if (commLogoNeedsRaster({ mime, size_bytes: file.size, file: file.name })) {
      raster = (await rasterizeLogo(file, mime)) ?? undefined;
    }
  }
  const check = validateCommResourceFile({ type: file.type, size: file.size, name: file.name });
  if (!check.ok) return check;
  return { ok: true, file, raster };
}

/** Skapar PNG-versionen av en redan uppladdad logotyp (hämtas via proxyn, ritas här, sparas). */
async function createLogoRaster(row: CommResourceRow): Promise<string | null> {
  const href = fileHrefOf(row);
  if (!href) return 'Logotypen saknar fil.';
  let blob: Blob;
  try {
    const res = await fetch(href, { cache: 'no-store' });
    if (!res.ok) return `Kunde inte hämta logotypen (HTTP ${res.status}).`;
    blob = await res.blob();
  } catch {
    return 'Kunde inte hämta logotypen — kontrollera uppkopplingen.';
  }
  const png = await rasterizeLogo(blob, row.mime);
  if (!png) return 'Logotypen kunde inte ritas om till PNG — ladda upp en PNG-version i stället.';
  const fd = new FormData();
  fd.set('raster', png, 'logotyp.png');
  try {
    const res = await fetch(`/api/kommunikation/resources/${row.id}/raster`, { method: 'POST', body: fd });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error || `Kunde inte spara PNG-versionen (HTTP ${res.status}).`;
  } catch {
    return 'Kunde inte spara PNG-versionen — kontrollera uppkopplingen.';
  }
}

type UploadResult = { ok: true; warning?: string } | { ok: false; error: string };

async function uploadResource(fd: FormData): Promise<UploadResult> {
  const res = await fetch('/api/kommunikation/resources', { method: 'POST', body: fd });
  let body: { ok?: boolean; error?: string; warning?: string } = {};
  try {
    body = await res.json();
  } catch {
    body = { error: `Servern svarade ${res.status}${res.status === 413 ? ' — filen är för stor för servern' : ''}.` };
  }
  if (!res.ok || !body.ok) return { ok: false, error: body.error || 'Kunde inte ladda upp filen.' };
  return { ok: true, warning: body.warning };
}

function BadgeSelect({ defaultValue, disabled }: { defaultValue?: string; disabled?: boolean }) {
  return (
    <label className={FIELD}>
      Får användas
      <select name="badge" defaultValue={defaultValue || ''} disabled={disabled} className={INPUT}>
        <option value="">Ingen märkning</option>
        {COMM_RESOURCE_BADGES.map((b) => (
          <option key={b} value={b}>
            {COMM_RESOURCE_BADGE_LABEL[b]} {b === 'extern' ? '— får delas utåt' : '— bara internt'}
          </option>
        ))}
      </select>
    </label>
  );
}

function BackdropSelect({ defaultValue, disabled }: { defaultValue?: CommLogoBackdrop; disabled?: boolean }) {
  return (
    <label className={FIELD}>
      Visas på
      <select name="backdrop" defaultValue={defaultValue || 'light'} disabled={disabled} className={INPUT}>
        {COMM_LOGO_BACKDROPS.map((b) => (
          <option key={b} value={b}>
            {COMM_LOGO_BACKDROP_LABEL[b]} {b === 'dark' ? '— för vita logotyper' : '— för mörka logotyper'}
          </option>
        ))}
      </select>
    </label>
  );
}

function AlbumInput({
  section,
  albums,
  defaultValue,
  disabled
}: {
  section: CommResourceSection;
  albums: string[];
  defaultValue?: string;
  disabled?: boolean;
}) {
  const listId = `album-forslag-${section}`;
  return (
    <label className={FIELD}>
      Album
      <input
        name="album"
        list={listId}
        maxLength={COMM_ALBUM_MAX}
        defaultValue={defaultValue}
        disabled={disabled}
        className={INPUT}
        placeholder="T.ex. Porträtt, Event 2026, Bolag"
      />
      <datalist id={listId}>
        {albums.map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
    </label>
  );
}

/** Lägg till ETT material (länk eller fil), eller ändra ett befintligt. */
function ResourceForm({
  section,
  initial,
  albums,
  onDone
}: {
  section: CommResourceSection;
  initial?: CommResourceRow;
  albums: string[];
  onDone: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const isPhoto = section === 'bildbank';
  const isLogo = section === 'logotyper';
  const fileOnly = isPhoto || isLogo;
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formRef.current) return;
    setError(null);
    setWarning(null);
    const fd = new FormData(formRef.current);
    fd.set('section', section);
    if (initial) fd.set('id', initial.id);
    const picked = fd.get('file');
    const hasFile = picked instanceof File && picked.size > 0;
    if (!hasFile) fd.delete('file');
    setBusy(true);
    try {
      if (hasFile && picked instanceof File) {
        const prepared = await prepareFile(section, picked);
        if (!prepared.ok) {
          setError(prepared.error);
          return;
        }
        fd.set('file', prepared.file);
        if (prepared.raster) fd.set('raster', prepared.raster, 'logotyp.png');
        const res = await uploadResource(fd);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        if (res.warning) {
          // Sparat, men något fastnade inte i schemat — visa det och låt formuläret stå kvar.
          setWarning(res.warning);
          router.refresh();
          return;
        }
      } else {
        const res = await saveCommResourceAction(fd);
        if (!res.ok) {
          setError(res.error);
          return;
        }
      }
      router.refresh();
      onDone();
    } catch (err) {
      setError(actionErrorMessage(err, 'Kunde inte spara materialet.'));
    } finally {
      setBusy(false);
    }
  }

  const fileLabel = isPhoto
    ? initial?.file
      ? 'Byt foto (valfritt)'
      : 'Foto (JPEG eller PNG)'
    : isLogo
      ? initial?.file
        ? 'Byt fil (valfritt)'
        : 'Logotypfil'
      : initial?.file
        ? 'Byt fil (valfritt)'
        : 'eller ladda upp en fil';

  return (
    <form ref={formRef} onSubmit={onSubmit} className="max-w-3xl space-y-3 border-t border-foreground pt-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={FIELD}>
          Rubrik
          <input
            name="title"
            required
            maxLength={COMM_RESOURCE_TITLE_MAX}
            defaultValue={initial?.title}
            className={INPUT}
            placeholder={isLogo ? 'T.ex. Wordmark svart' : isPhoto ? 'T.ex. Demodag 2026' : 'T.ex. Grafisk manual'}
          />
        </label>
        <BadgeSelect defaultValue={initial?.badge} />
      </div>
      <label className={FIELD}>
        Beskrivning
        <input
          name="description"
          maxLength={COMM_RESOURCE_DESCRIPTION_MAX}
          defaultValue={initial?.description}
          className={INPUT}
          placeholder="Vad är det och när används det?"
        />
      </label>
      {isPhoto ? <AlbumInput section={section} albums={albums} defaultValue={initial?.album} /> : null}
      {isLogo ? <BackdropSelect defaultValue={initial?.backdrop} /> : null}
      <div className={`grid gap-3 ${fileOnly ? 'sm:grid-cols-[1fr_110px]' : 'sm:grid-cols-[1fr_1fr_110px]'}`}>
        {fileOnly ? null : (
          <label className={FIELD}>
            Länk (Drive, Canva, webb eller sida i plattformen)
            <input name="link_url" defaultValue={initial?.link_url} className={INPUT} placeholder="https://…" />
          </label>
        )}
        <label className={FIELD}>
          {fileLabel}
          <input
            name="file"
            type="file"
            accept={isPhoto ? PHOTO_ACCEPT : isLogo ? LOGO_ACCEPT : FILE_ACCEPT}
            className="mt-1 block w-full text-[12px] font-normal text-foreground-muted file:mr-2 file:rounded-md file:border file:border-default file:bg-canvas-subtle file:px-2 file:py-1 file:text-[12px]"
          />
        </label>
        <label className={FIELD}>
          Ordning
          <input
            name="sort_order"
            type="number"
            min={0}
            max={9999}
            defaultValue={initial?.sort_order ?? 100}
            className={INPUT}
          />
        </label>
      </div>
      <p className="text-[11px] text-foreground-subtle">
        {isPhoto
          ? 'JPEG eller PNG. Stora foton skalas ned före uppladdning. Ladda bara upp bilder ni har rätt att använda — materialet syns för all personal.'
          : isLogo
            ? 'SVG, PNG, JPG, WEBP, EPS/AI, PDF eller ZIP, max 50 MB.'
            : 'Max 50 MB. PDF, PowerPoint, Word, Excel, bilder (PNG/JPG/WEBP/SVG), EPS, ZIP eller text. Ladda inte upp personuppgifter — materialet syns för all personal.'}
      </p>
      {error ? <Notice>{error}</Notice> : null}
      {warning ? <Notice>{warning}</Notice> : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy} className="mx-btn">
          {busy ? 'Sparar…' : initial ? 'Spara' : 'Lägg till'}
        </button>
        <button type="button" onClick={onDone} className="mx-btn mx-ghost" disabled={busy}>
          {warning ? 'Stäng' : 'Avbryt'}
        </button>
      </div>
    </form>
  );
}

type QueueStatus = 'queued' | 'uploading' | 'done' | 'error';

interface QueueItem {
  key: string;
  file: File;
  status: QueueStatus;
  error?: string;
}

const QUEUE_STATUS_LABEL: Record<QueueStatus, string> = {
  queued: 'Väntar',
  uploading: 'Laddar upp…',
  done: 'Klar',
  error: 'Gick inte'
};

/**
 * Ladda upp många foton eller logotyper på en gång: välj eller släpp filer,
 * ange album (foton) eller bakgrund (logotyper) för hela omgången. Varje fil
 * blir ett eget material med rubriken ur filnamnet — den kan ändras efteråt.
 */
function BulkUploadForm({
  section,
  albums,
  onDone
}: {
  section: 'bildbank' | 'logotyper';
  albums: string[];
  onDone: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const isPhoto = section === 'bildbank';
  const noun = isPhoto ? ['foto', 'foton'] : ['logotyp', 'logotyper'];
  const [items, setItems] = useState<QueueItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const pending = items.filter((i) => i.status === 'queued' || i.status === 'error');
  const doneCount = items.filter((i) => i.status === 'done').length;
  const totalBytes = items.reduce((sum, i) => sum + i.file.size, 0);

  function addFiles(list: FileList | File[] | null) {
    if (!list) return;
    const incoming = Array.from(list).filter((f) => f.size > 0);
    if (!incoming.length) return;
    const room = Math.max(0, COMM_BULK_UPLOAD_MAX - items.length);
    setNote(
      incoming.length > room
        ? `Högst ${COMM_BULK_UPLOAD_MAX} filer per omgång — ${incoming.length - room} valdes bort. Ladda upp dem i nästa omgång.`
        : null
    );
    const added = incoming
      .slice(0, room)
      .map((file) => ({ key: `f${(seq.current += 1)}`, file, status: 'queued' as const }));
    setItems((prev) => [...prev, ...added]);
  }

  function patch(key: string, change: Partial<QueueItem>) {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...change } : i)));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formRef.current || busy) return;
    const todo = items.filter((i) => i.status === 'queued' || i.status === 'error');
    if (!todo.length) return;
    const base = new FormData(formRef.current);
    const shared = {
      badge: String(base.get('badge') || ''),
      album: String(base.get('album') || ''),
      backdrop: String(base.get('backdrop') || '')
    };
    setBusy(true);
    setNote(null);
    let failed = 0;
    let warning: string | undefined;
    for (const item of todo) {
      patch(item.key, { status: 'uploading', error: undefined });
      try {
        const prepared = await prepareFile(section, item.file);
        if (!prepared.ok) {
          failed += 1;
          patch(item.key, { status: 'error', error: prepared.error });
          continue;
        }
        const fd = new FormData();
        fd.set('section', section);
        fd.set('title', commTitleFromFilename(item.file.name));
        fd.set('badge', shared.badge);
        fd.set('sort_order', '100');
        if (isPhoto) fd.set('album', shared.album);
        else fd.set('backdrop', shared.backdrop);
        fd.set('file', prepared.file);
        if (prepared.raster) fd.set('raster', prepared.raster, 'logotyp.png');
        const res = await uploadResource(fd);
        if (!res.ok) {
          failed += 1;
          patch(item.key, { status: 'error', error: res.error });
          continue;
        }
        if (res.warning) warning = res.warning;
        patch(item.key, { status: 'done' });
      } catch (err) {
        failed += 1;
        patch(item.key, { status: 'error', error: actionErrorMessage(err, 'Kunde inte ladda upp filen.') });
      }
    }
    setBusy(false);
    router.refresh();
    if (failed === 0 && !warning) {
      onDone();
      return;
    }
    setNote(
      [
        failed > 0
          ? `${failed} av ${todo.length} ${todo.length === 1 ? 'fil' : 'filer'} kunde inte laddas upp — se listan, ta bort eller försök igen.`
          : null,
        warning
      ]
        .filter(Boolean)
        .join(' ')
    );
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="max-w-3xl space-y-3 border-t border-foreground pt-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!busy) addFiles(e.dataTransfer.files);
        }}
        className={`rounded-lg border border-dashed px-4 py-7 text-center text-[13px] ${
          dragging ? 'border-foreground bg-canvas-subtle' : 'border-strong'
        }`}
      >
        <p className="text-foreground">
          Släpp {noun[1]} här, eller{' '}
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className={LINK}>
            välj filer
          </button>
        </p>
        <p className="mt-1 text-[12px] text-foreground-subtle">
          {isPhoto
            ? `JPEG eller PNG, upp till ${COMM_BULK_UPLOAD_MAX} foton åt gången. Stora foton skalas ned före uppladdning.`
            : `SVG, PNG, JPG, WEBP, EPS/AI, PDF eller ZIP, upp till ${COMM_BULK_UPLOAD_MAX} filer åt gången.`}
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={isPhoto ? PHOTO_ACCEPT : LOGO_ACCEPT}
          className="sr-only"
          aria-label={`Välj ${noun[1]}`}
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {items.length > 0 ? (
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <span className={LABEL}>
              {items.length} {items.length === 1 ? 'fil' : 'filer'}
              {totalBytes ? ` · ${formatSize(totalBytes)}` : ''}
              {doneCount ? ` · ${doneCount} klara` : ''}
            </span>
            {!busy ? (
              <button type="button" onClick={() => setItems([])} className={`text-[12.5px] ${QUIET}`}>
                Rensa listan
              </button>
            ) : null}
          </div>
          <ul className="mt-1 max-h-56 divide-y divide-default overflow-y-auto border-y border-default text-[12.5px]">
            {items.map((i) => (
              <li key={i.key} className="flex items-baseline gap-3 py-1.5">
                <span className="min-w-0 flex-1 truncate text-foreground">{i.file.name}</span>
                <span className="shrink-0 text-foreground-subtle">{formatSize(i.file.size)}</span>
                <span
                  className={`shrink-0 ${i.status === 'error' ? 'font-semibold text-foreground' : 'text-foreground-muted'}`}
                  title={i.error}
                >
                  {i.status === 'error' && i.error ? i.error : QUEUE_STATUS_LABEL[i.status]}
                </span>
                {!busy && i.status !== 'done' ? (
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.filter((p) => p.key !== i.key))}
                    className={`shrink-0 ${QUIET}`}
                    aria-label={`Ta bort ${i.file.name} ur listan`}
                  >
                    Ta bort
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {isPhoto ? <AlbumInput section={section} albums={albums} disabled={busy} /> : <BackdropSelect disabled={busy} />}
        <BadgeSelect disabled={busy} />
      </div>
      <p className="text-[11px] text-foreground-subtle">
        {isPhoto
          ? 'Albumet gäller alla foton i omgången. Rubriken tas från filnamnet och kan ändras efteråt. Ladda bara upp bilder ni har rätt att använda — materialet syns för all personal.'
          : 'Bakgrunden gäller alla filer i omgången — ladda upp vita logotyper för sig med mörk bakgrund. Rubriken tas från filnamnet och kan ändras efteråt.'}
      </p>
      {note ? <Notice>{note}</Notice> : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy || pending.length === 0} className="mx-btn">
          {busy
            ? `Laddar upp ${Math.min(doneCount + 1, items.length)} av ${items.length}…`
            : pending.length > 0
              ? `Ladda upp ${pending.length} ${pending.length === 1 ? noun[0] : noun[1]}`
              : 'Ladda upp'}
        </button>
        <button type="button" onClick={onDone} className="mx-btn mx-ghost" disabled={busy}>
          {doneCount > 0 ? 'Stäng' : 'Avbryt'}
        </button>
      </div>
    </form>
  );
}

/** Ladda ned / öppna + (för den som får) ändra och ta bort. */
function ItemActions({ row, canManage, onEdit }: { row: CommResourceRow; canManage: boolean; onEdit: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const fileHref = fileHrefOf(row);
  const link = row.link_url;

  function remove() {
    if (!window.confirm(`Ta bort "${row.title}" från portalen?`)) return;
    setError(null);
    start(async () => {
      try {
        const res = await deleteCommResourceAction(row.id);
        if (!res.ok) setError(res.error);
        else router.refresh();
      } catch (err) {
        setError(actionErrorMessage(err, 'Kunde inte ta bort materialet.'));
      }
    });
  }

  return (
    <>
      <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {fileHref ? (
          <a href={fileHref} className={LINK}>
            Ladda ned
          </a>
        ) : null}
        {link ? (
          isInternal(link) ? (
            <a href={link} className={LINK}>
              Öppna
            </a>
          ) : (
            <a href={link} target="_blank" rel="noopener noreferrer" className={LINK}>
              Öppna
            </a>
          )
        ) : null}
        {canManage ? (
          <>
            <button type="button" onClick={onEdit} className={QUIET} aria-label={`Ändra ${row.title}`}>
              Ändra
            </button>
            <button type="button" onClick={remove} disabled={pending} className={QUIET} aria-label={`Ta bort ${row.title}`}>
              Ta bort
            </button>
          </>
        ) : null}
      </span>
      {error ? (
        <div className="mt-2">
          <Notice>{error}</Notice>
        </div>
      ) : null}
    </>
  );
}

function PhotoCard({ row, canManage, onEdit }: { row: CommResourceRow; canManage: boolean; onEdit: () => void }) {
  const meta = metaOf(row);
  return (
    <figure className="min-w-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- skyddad fil via samma-origin-proxyn */}
      <img src={thumbSrc(row)} alt={row.title} loading="lazy" className="aspect-[4/3] w-full rounded-lg bg-canvas-muted object-cover" />
      <figcaption className="mt-2 space-y-1 text-[13px]">
        <div className="font-semibold text-foreground">{row.title}</div>
        {row.description ? <p className="text-foreground-muted">{row.description}</p> : null}
        {meta ? <div className={LABEL}>{meta}</div> : null}
        <div className="text-[12.5px]">
          <ItemActions row={row} canManage={canManage} onEdit={onEdit} />
        </div>
      </figcaption>
    </figure>
  );
}

/**
 * Vilka logotyper dokumenten använder (§ 66): den första i ordningen per
 * bakgrund som går att bädda in. Visar också vad som saknas, och låter den
 * som hanterar portalen skapa PNG-versioner av logotyper i SVG/WEBP.
 */
function LogoDocumentStatus({ rows, canManage }: { rows: CommResourceRow[]; canManage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const picked = pickDocumentLogos(rows);
  const pending = rows.filter((r) => commLogoNeedsRaster(r));

  async function createAll() {
    setBusy(true);
    setNote(null);
    const failed: string[] = [];
    for (const row of pending) {
      const error = await createLogoRaster(row);
      if (error) failed.push(`${row.title}: ${error}`);
    }
    setBusy(false);
    setNote(failed.length ? failed.join(' ') : null);
    router.refresh();
  }

  const line = (label: string, row: CommResourceRow | null, hint: string) => (
    <li>
      <span className="text-foreground">{label}:</span>{' '}
      {row ? <span className="font-semibold text-foreground">{row.title}</span> : <span>{hint}</span>}
    </li>
  );
  return (
    <div className="max-w-prose space-y-2 text-[12.5px] text-foreground-muted">
      <div className={LABEL}>I dokument</div>
      <p>
        Dokument, mejl, sidmenyn och inloggningen visar de här logotyperna — den första i ordningen för varje bakgrund. En
        logotyp märkt Intern används aldrig.
      </p>
      <ul className="space-y-1">
        {line('På ljus yta', picked.light, 'ingen logotyp passar — plattformens inbyggda bild används')}
        {line('På mörk yta', picked.dark, 'ingen logotyp passar — ladda upp en vit logotyp med mörk bakgrund')}
      </ul>
      {pending.length > 0 ? (
        <p>
          {pending.length === 1 ? 'En logotyp saknar' : `${pending.length} logotyper saknar`} den PNG-version som dokumenten
          behöver (SVG och WEBP kan inte bäddas in som de är).{' '}
          {canManage ? (
            <button type="button" onClick={() => void createAll()} disabled={busy} className={LINK}>
              {busy ? 'Skapar …' : pending.length === 1 ? 'Skapa PNG-versionen' : 'Skapa PNG-versionerna'}
            </button>
          ) : null}
        </p>
      ) : null}
      {note ? <Notice>{note}</Notice> : null}
    </div>
  );
}

function LogoTile({
  row,
  canManage,
  onEdit,
  usedInDocuments
}: {
  row: CommResourceRow;
  canManage: boolean;
  onEdit: () => void;
  usedInDocuments?: boolean;
}) {
  const dark = row.backdrop === 'dark';
  const meta = [metaOf(row), usedInDocuments ? 'Används i dokument' : null].filter(Boolean).join(' · ');
  return (
    <figure className="min-w-0">
      <LogoFrame dark={dark}>
        {isCommLogoPreviewable(row.mime) ? (
          // eslint-disable-next-line @next/next/no-img-element -- skyddad fil via samma-origin-proxyn
          <img src={thumbSrc(row)} alt={row.title} loading="lazy" className="max-h-full max-w-full object-contain" />
        ) : (
          <span
            className={`text-[11px] font-semibold uppercase tracking-[0.14em] ${dark ? 'text-movexum-vit' : 'text-movexum-svart'}`}
          >
            {commResourceKindLabel(row.mime, row.filename)}
          </span>
        )}
      </LogoFrame>
      <figcaption className="mt-2 space-y-1 text-[13px]">
        <div className="font-semibold text-foreground">{row.title}</div>
        {row.description ? <p className="text-foreground-muted">{row.description}</p> : null}
        {meta ? <div className={LABEL}>{meta}</div> : null}
        <div className="text-[12.5px]">
          <ItemActions row={row} canManage={canManage} onEdit={onEdit} />
        </div>
      </figcaption>
    </figure>
  );
}

/** Miniatyrraden visar så många foton som ryms på en rad; resten bakom "Visa alla". */
const STRIP_MAX = 8;
const STRIP_GRID = 'grid grid-cols-3 gap-2 @xl:grid-cols-4 @3xl:grid-cols-6 @6xl:grid-cols-8';
function stripItemClass(index: number): string {
  if (index >= 6) return 'hidden @6xl:block';
  if (index >= 4) return 'hidden @3xl:block';
  if (index >= 3) return 'hidden @xl:block';
  return '';
}
const PHOTO_GRID = 'grid gap-x-5 gap-y-7 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5';

/**
 * Bildbanken: ett avsnitt per album med en rad miniatyrer. Hela albumet —
 * med rubriker, nedladdning och hantering — visas först när man öppnar det.
 */
function PhotoGallery({
  rows,
  canManage,
  editing,
  setEditing,
  albums
}: {
  rows: CommResourceRow[];
  canManage: boolean;
  editing: string | 'new' | null;
  setEditing: (v: string | 'new' | null) => void;
  albums: string[];
}) {
  const groups = useMemo(() => groupCommPhotosByAlbum(rows), [rows]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  function toggle(album: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(album)) next.delete(album);
      else next.add(album);
      return next;
    });
  }

  return (
    <div className="space-y-7">
      {groups.map((g) => {
        const isOpen = open.has(g.album);
        const count = g.items.length;
        return (
          <section key={g.album || '__utan'} className="border-t border-default pt-3">
            <div className="flex items-baseline justify-between gap-4">
              <h3 className="min-w-0 font-heading text-[15px] font-semibold text-foreground">
                {g.label}
                <span className="ml-2 font-body text-[12.5px] font-normal text-foreground-subtle">
                  {count} {count === 1 ? 'foto' : 'foton'}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => toggle(g.album)}
                aria-expanded={isOpen}
                className={`shrink-0 text-[13px] ${isOpen ? QUIET : LINK}`}
              >
                {isOpen ? 'Fäll ihop' : count === 1 ? 'Visa fotot' : `Visa alla ${count}`}
              </button>
            </div>
            {isOpen ? (
              <div className={`mt-4 ${PHOTO_GRID}`}>
                {g.items.map((row) =>
                  editing === row.id ? (
                    <div key={row.id} className="col-span-full">
                      <ResourceForm section="bildbank" initial={row} albums={albums} onDone={() => setEditing(null)} />
                    </div>
                  ) : (
                    <PhotoCard key={row.id} row={row} canManage={canManage} onEdit={() => setEditing(row.id)} />
                  )
                )}
              </div>
            ) : (
              <div className={`mt-3 ${STRIP_GRID}`}>
                {g.items.slice(0, STRIP_MAX).map((row, i) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => toggle(g.album)}
                    className={`min-w-0 ${stripItemClass(i)}`}
                    aria-label={`Öppna albumet ${g.label}`}
                    title={row.title}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- skyddad fil via samma-origin-proxyn */}
                    <img
                      src={thumbSrc(row)}
                      alt=""
                      loading="lazy"
                      className="aspect-[4/3] w-full rounded-md bg-canvas-muted object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Uppladdat material i en sektion + formuläret för att lägga till/ändra. */
export function ResourceSection({
  section,
  rows,
  canManage,
  emptyText,
  empty
}: {
  section: CommResourceSection;
  rows: CommResourceRow[];
  canManage: boolean;
  emptyText?: string;
  /** Visas i stället för `emptyText` när sektionen saknar material (t.ex. inbyggda logotyper). */
  empty?: React.ReactNode;
}) {
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const isPhotos = section === 'bildbank';
  const isLogos = section === 'logotyper';
  const albums = useMemo(
    () => (isPhotos ? groupCommPhotosByAlbum(rows).map((g) => g.album).filter(Boolean) : []),
    [isPhotos, rows]
  );

  let body: React.ReactNode = null;
  if (rows.length === 0) {
    body = empty ?? (emptyText ? <p className="text-[13px] text-foreground-subtle">{emptyText}</p> : null);
  } else if (isPhotos) {
    body = <PhotoGallery rows={rows} canManage={canManage} editing={editing} setEditing={setEditing} albums={albums} />;
  } else if (isLogos) {
    const used = pickDocumentLogos(rows);
    body = (
      <div className="space-y-6">
        <div className={LOGO_GRID}>
          {rows.map((row) =>
            editing === row.id ? (
              <div key={row.id} className="col-span-full">
                <ResourceForm section={section} initial={row} albums={albums} onDone={() => setEditing(null)} />
              </div>
            ) : (
              <LogoTile
                key={row.id}
                row={row}
                canManage={canManage}
                onEdit={() => setEditing(row.id)}
                usedInDocuments={used.light?.id === row.id || used.dark?.id === row.id}
              />
            )
          )}
        </div>
        <LogoDocumentStatus rows={rows} canManage={canManage} />
      </div>
    );
  } else {
    body = (
      <div>
        <div className={LABEL}>Material</div>
        <ul className={`mt-2 ${CELL_GRID.three}`}>
          {rows.map((row) =>
            editing === row.id ? (
              <li key={row.id} className="col-span-full py-3.5">
                <ResourceForm section={section} initial={row} albums={albums} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <Cell
                key={row.id}
                title={row.title}
                text={row.description || undefined}
                meta={metaOf(row) || undefined}
                action={<ItemActions row={row} canManage={canManage} onEdit={() => setEditing(row.id)} />}
              />
            )
          )}
        </ul>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {body}
      {canManage ? (
        editing === 'new' ? (
          section === 'bildbank' || section === 'logotyper' ? (
            <BulkUploadForm section={section} albums={albums} onDone={() => setEditing(null)} />
          ) : (
            <ResourceForm section={section} albums={albums} onDone={() => setEditing(null)} />
          )
        ) : (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className={`text-[13px] ${isPhotos || isLogos ? LINK : QUIET}`}
          >
            {isPhotos ? 'Ladda upp foton' : isLogos ? 'Ladda upp logotyper' : 'Lägg till material'}
          </button>
        )
      ) : null}
    </div>
  );
}
