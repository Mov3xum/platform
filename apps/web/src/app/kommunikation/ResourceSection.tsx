'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  COMM_RESOURCE_BADGES,
  COMM_RESOURCE_BADGE_LABEL,
  COMM_RESOURCE_DESCRIPTION_MAX,
  COMM_RESOURCE_TITLE_MAX,
  commResourceKindLabel,
  validateCommResourceFile,
  validateCommPhoto,
  resolveCommResourceMime,
  COMM_PHOTO_MAX_EDGE,
  type CommResourceSection
} from '@platform/shared';
import { resizeImageFile } from '@/lib/image-resize';
import { deleteCommResourceAction, saveCommResourceAction } from '@/lib/actions/communication';
import { actionErrorMessage } from '@/lib/action-error';
import type { CommResourceRow } from '@/lib/communication/data';
import { LABEL, LINK, Notice, QUIET } from './ui';

// Material i en sektion av Kommunikationsportalen (§ 62): kort med länk eller
// nedladdning, och — för admin/incubator_lead/coach — lägg till / ändra /
// ta bort. Fil laddas upp via route-handlern (inte server action, § 18.2);
// länk-material sparas med server action. Klienten förvaliderar; servern är
// gränsen.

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

function ResourceForm({
  section,
  initial,
  onDone
}: {
  section: CommResourceSection;
  initial?: CommResourceRow;
  onDone: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const isPhoto = section === 'bildbank';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formRef.current) return;
    setError(null);
    const fd = new FormData(formRef.current);
    fd.set('section', section);
    if (initial) fd.set('id', initial.id);
    let file = fd.get('file');
    let hasFile = file instanceof File && file.size > 0;
    if (!hasFile) fd.delete('file');
    if (section === 'bildbank' && !hasFile && !initial) {
      setError('Välj ett foto (JPEG eller PNG).');
      return;
    }
    // Bildbankens foton skalas ned i webbläsaren (JPEG/PNG — aldrig WebP, som
    // dokumenten inte kan bädda in) så att presentationerna inte blir tunga.
    if (hasFile && section === 'bildbank' && file instanceof File) {
      const check = validateCommPhoto(resolveCommResourceMime(file.type, file.name) || file.type);
      if (!check.ok) {
        setError(check.error);
        return;
      }
      file = await resizeImageFile(file, { maxEdge: COMM_PHOTO_MAX_EDGE, allowWebp: false, skipBelowBytes: 1_500_000 });
      fd.set('file', file);
      hasFile = true;
    }
    if (hasFile && file instanceof File) {
      const check = validateCommResourceFile({ type: file.type, size: file.size, name: file.name });
      if (!check.ok) {
        setError(check.error);
        return;
      }
    }
    setBusy(true);
    try {
      if (hasFile) {
        const res = await fetch('/api/kommunikation/resources', { method: 'POST', body: fd });
        let body: { ok?: boolean; error?: string } = {};
        try {
          body = await res.json();
        } catch {
          body = { error: `Servern svarade ${res.status}${res.status === 413 ? ' — filen är för stor för servern' : ''}.` };
        }
        if (!res.ok || !body.ok) {
          setError(body.error || 'Kunde inte ladda upp filen.');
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

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3 border-t border-foreground pt-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[12px] font-semibold text-foreground">
          Rubrik
          <input
            name="title"
            required
            maxLength={COMM_RESOURCE_TITLE_MAX}
            defaultValue={initial?.title}
            className="mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
            placeholder="T.ex. Grafisk manual"
          />
        </label>
        <label className="block text-[12px] font-semibold text-foreground">
          Får användas
          <select
            name="badge"
            defaultValue={initial?.badge || ''}
            className="mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal"
          >
            <option value="">Ingen märkning</option>
            {COMM_RESOURCE_BADGES.map((b) => (
              <option key={b} value={b}>
                {COMM_RESOURCE_BADGE_LABEL[b]} {b === 'extern' ? '— får delas utåt' : '— bara internt'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block text-[12px] font-semibold text-foreground">
        Beskrivning
        <input
          name="description"
          maxLength={COMM_RESOURCE_DESCRIPTION_MAX}
          defaultValue={initial?.description}
          className="mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          placeholder="Vad är det och när används det?"
        />
      </label>
      <div className={`grid gap-3 ${isPhoto ? 'sm:grid-cols-[1fr_110px]' : 'sm:grid-cols-[1fr_1fr_110px]'}`}>
        {isPhoto ? null : (
          <label className="block text-[12px] font-semibold text-foreground">
            Länk (Drive, Canva, webb eller sida i plattformen)
            <input
              name="link_url"
              defaultValue={initial?.link_url}
              className="mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
              placeholder="https://…"
            />
          </label>
        )}
        <label className="block text-[12px] font-semibold text-foreground">
          {isPhoto ? (initial?.file ? 'Byt foto (valfritt)' : 'Foto (JPEG eller PNG)') : initial?.file ? 'Byt fil (valfritt)' : 'eller ladda upp en fil'}
          <input
            name="file"
            type="file"
            accept={isPhoto ? '.jpg,.jpeg,.png' : '.pdf,.pptx,.potx,.docx,.dotx,.xlsx,.png,.jpg,.jpeg,.webp,.svg,.eps,.ai,.zip,.txt,.md'}
            className="mt-1 block w-full text-[12px] font-normal text-foreground-muted file:mr-2 file:rounded-md file:border file:border-default file:bg-canvas-subtle file:px-2 file:py-1 file:text-[12px]"
          />
        </label>
        <label className="block text-[12px] font-semibold text-foreground">
          Ordning
          <input
            name="sort_order"
            type="number"
            min={0}
            max={9999}
            defaultValue={initial?.sort_order ?? 100}
            className="mt-1 w-full rounded-lg border border-default bg-canvas px-3 py-2 text-[13px] font-normal"
          />
        </label>
      </div>
      <p className="text-[11px] text-foreground-subtle">
        Max 50 MB. PDF, PowerPoint, Word, Excel, bilder (PNG/JPG/WEBP/SVG), EPS, ZIP eller text. Ladda inte upp
        personuppgifter — materialet syns för all personal.
      </p>
      {error ? <Notice>{error}</Notice> : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy} className="mx-btn">
          {busy ? 'Sparar…' : initial ? 'Spara' : 'Lägg till'}
        </button>
        <button type="button" onClick={onDone} className="mx-btn mx-ghost" disabled={busy}>
          Avbryt
        </button>
      </div>
    </form>
  );
}

function ResourceCard({
  row,
  canManage,
  onEdit
}: {
  row: CommResourceRow;
  canManage: boolean;
  onEdit: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const fileHref = row.file ? `/api/kommunikation/resources/${row.id}/file` : null;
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

  const meta = [badgeText(row.badge), row.file ? commResourceKindLabel(row.mime, row.filename) : null, row.size_bytes ? formatSize(row.size_bytes) : null]
    .filter(Boolean)
    .join(' · ');

  const actions = (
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
  );

  if (row.section === 'bildbank' && fileHref) {
    return (
      <figure className="min-w-0">
        {/* eslint-disable-next-line @next/next/no-img-element -- skyddad fil via samma-origin-proxyn */}
        <img src={fileHref} alt={row.title} loading="lazy" className="aspect-[4/3] w-full rounded-lg object-cover" />
        <figcaption className="mt-2 space-y-1 text-[13px]">
          <div className="font-semibold text-foreground">{row.title}</div>
          {row.description ? <p className="text-foreground-muted">{row.description}</p> : null}
          {meta ? <div className={LABEL}>{meta}</div> : null}
          <div className="text-[12.5px]">{actions}</div>
          {error ? <Notice>{error}</Notice> : null}
        </figcaption>
      </figure>
    );
  }

  return (
    <li className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-8">
      <div className="min-w-0">
        <h3 className="text-[14px] font-semibold text-foreground">{row.title}</h3>
        {row.description ? <p className="mt-0.5 max-w-prose text-[13px] text-foreground-muted">{row.description}</p> : null}
        {error ? <div className="mt-2"><Notice>{error}</Notice></div> : null}
      </div>
      <div className="flex shrink-0 items-baseline gap-5 text-[13px]">
        {meta ? <span className={LABEL}>{meta}</span> : null}
        {actions}
      </div>
    </li>
  );
}

/** Uppladdat material i en sektion + formuläret för att lägga till/ändra. */
export function ResourceSection({
  section,
  rows,
  canManage,
  emptyText
}: {
  section: CommResourceSection;
  rows: CommResourceRow[];
  canManage: boolean;
  emptyText?: string;
}) {
  const [editing, setEditing] = useState<string | 'new' | null>(null);

  const isPhotos = section === 'bildbank';
  const items = rows.map((row) =>
    editing === row.id ? (
      isPhotos ? (
        <div key={row.id} className="sm:col-span-2 xl:col-span-3">
          <ResourceForm section={section} initial={row} onDone={() => setEditing(null)} />
        </div>
      ) : (
        <li key={row.id} className="py-3.5">
          <ResourceForm section={section} initial={row} onDone={() => setEditing(null)} />
        </li>
      )
    ) : (
      <ResourceCard key={row.id} row={row} canManage={canManage} onEdit={() => setEditing(row.id)} />
    )
  );

  return (
    <div className="space-y-3">
      {rows.length > 0 ? (
        isPhotos ? (
          <div className="grid gap-x-5 gap-y-7 sm:grid-cols-2 xl:grid-cols-3">{items}</div>
        ) : (
          <div>
            <div className={LABEL}>Material</div>
            <ul className="mt-2 divide-y divide-default border-y border-default">{items}</ul>
          </div>
        )
      ) : emptyText ? (
        <p className="text-[13px] text-foreground-subtle">{emptyText}</p>
      ) : null}
      {canManage ? (
        editing === 'new' ? (
          <ResourceForm section={section} onDone={() => setEditing(null)} />
        ) : (
          <button type="button" onClick={() => setEditing('new')} className={`text-[13px] ${QUIET}`}>
            {isPhotos ? 'Lägg till foto' : 'Lägg till material'}
          </button>
        )
      ) : null}
    </div>
  );
}
