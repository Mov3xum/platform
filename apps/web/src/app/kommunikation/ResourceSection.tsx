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
import { Icon } from '@/components/proto';
import { deleteCommResourceAction, saveCommResourceAction } from '@/lib/actions/communication';
import { actionErrorMessage } from '@/lib/action-error';
import type { CommResourceRow } from '@/lib/communication/data';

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

export function BadgeChip({ badge }: { badge: string }) {
  if (badge === 'extern') {
    return (
      <span className="rounded-md bg-movexum-pastell-gron px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-movexum-morkgron">
        Extern
      </span>
    );
  }
  if (badge === 'intern') {
    return (
      <span className="rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground-muted">
        Intern
      </span>
    );
  }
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
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3 rounded-2xl border border-default bg-surface p-4">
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
      {error ? (
        <p className="rounded-lg bg-movexum-pastell-orange px-3 py-2 text-[12px] text-movexum-morkorange">{error}</p>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy} className="mx-btn mx-primary">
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

  const isPhoto = row.section === 'bildbank' && !!fileHref;
  return (
    <article className="flex h-full flex-col rounded-2xl border border-default bg-surface px-4 py-3.5">
      {isPhoto && fileHref ? (
        // eslint-disable-next-line @next/next/no-img-element -- skyddad fil via samma-origin-proxyn
        <img src={fileHref} alt={row.title} loading="lazy" className="-mx-1 mb-3 aspect-[4/3] w-[calc(100%+0.5rem)] rounded-xl object-cover" />
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <BadgeChip badge={row.badge} />
        {row.file ? (
          <span className="rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground-muted">
            {commResourceKindLabel(row.mime, row.filename)}
          </span>
        ) : null}
      </div>
      <h3 className="mt-2 font-heading text-[14px] font-semibold leading-snug text-foreground">{row.title}</h3>
      {row.description ? <p className="mt-1 text-[12.5px] text-foreground-muted">{row.description}</p> : null}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-[12px]">
        {fileHref ? (
          <a href={fileHref} className="inline-flex items-center gap-1 font-semibold text-link hover:underline">
            <Icon name="download" size={12} /> Ladda ned
            {row.size_bytes ? <span className="font-normal text-foreground-subtle">({formatSize(row.size_bytes)})</span> : null}
          </a>
        ) : null}
        {link ? (
          isInternal(link) ? (
            <a href={link} className="inline-flex items-center gap-1 font-semibold text-link hover:underline">
              Öppna <Icon name="arrow" size={12} />
            </a>
          ) : (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-link hover:underline"
            >
              Öppna <Icon name="external" size={12} />
            </a>
          )
        ) : null}
        {canManage ? (
          <span className="ml-auto flex items-center gap-1">
            <button type="button" onClick={onEdit} className="mx-btn mx-ghost" aria-label={`Ändra ${row.title}`} title="Ändra">
              <Icon name="pencil" size={12} />
            </button>
            <button
              type="button"
              onClick={remove}
              disabled={pending}
              className="mx-btn mx-ghost"
              aria-label={`Ta bort ${row.title}`}
              title="Ta bort"
            >
              <Icon name="trash" size={12} />
            </button>
          </span>
        ) : null}
      </div>
      {error ? <p className="mt-2 text-[11px] text-movexum-morkorange">{error}</p> : null}
    </article>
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

  return (
    <div className="space-y-3">
      {rows.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) =>
            editing === row.id ? (
              <div key={row.id} className="sm:col-span-2 xl:col-span-3">
                <ResourceForm section={section} initial={row} onDone={() => setEditing(null)} />
              </div>
            ) : (
              <ResourceCard key={row.id} row={row} canManage={canManage} onEdit={() => setEditing(row.id)} />
            )
          )}
        </div>
      ) : emptyText ? (
        <p className="text-[12.5px] text-foreground-subtle">{emptyText}</p>
      ) : null}
      {canManage ? (
        editing === 'new' ? (
          <ResourceForm section={section} onDone={() => setEditing(null)} />
        ) : (
          <button type="button" onClick={() => setEditing('new')} className="mx-btn">
            <Icon name="plus" size={12} /> Lägg till material
          </button>
        )
      ) : null}
    </div>
  );
}
