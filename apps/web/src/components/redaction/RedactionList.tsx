'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  REDACTION_MAX_ORIGINAL_BYTES,
  REDACTION_STATUS_LABELS,
  redactionCaseHref,
  type RedactionStatus
} from '@platform/shared';
import { FileDropZone } from '@/components/FileDropZone';
import { Icon } from '@/components/proto';
import { Notice, apiJson, btnGhost, btnPrimary, formatBytes, inputClass } from './ui';

export interface RedactionListItem {
  id: string;
  title: string;
  supplier: string;
  originalName: string;
  originalSize: number;
  pageCount: number;
  maskCount: number;
  status: RedactionStatus;
  created: string;
  createdByName: string | null;
  canManage: boolean;
  /** Upphandlingen ärendet hör till — tomt för ett fristående ärende. */
  procurementId: string;
  procurementTitle: string | null;
  /** Datum då ärendet tas bort automatiskt (`null` = tas inte bort). */
  expiresOn: string | null;
}

const STATUS_TONE: Record<RedactionStatus, string> = {
  draft: 'bg-canvas-muted text-foreground-muted',
  processing: 'bg-movexum-pastell-gul text-movexum-morkgul dark:bg-movexum-morkgul/40 dark:text-movexum-pastell-gul',
  done: 'bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/40 dark:text-movexum-pastell-gron'
};

/**
 * Handlingar för maskning: lägg upp, öppna, ta bort. Med `procurementId`
 * hamnar nya handlingar under upphandlingen; utan blir de fristående.
 * `showSample` visar knappen som skapar ett påhittat provanbud att öva på.
 */
export function RedactionList({
  procurementId,
  items,
  showSample = false
}: {
  procurementId: string | null;
  items: RedactionListItem[];
  showSample?: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [supplier, setSupplier] = useState('');
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload() {
    const files = Array.from(fileRef.current?.files ?? []);
    if (files.length === 0) {
      setError('Välj en eller flera PDF-filer först.');
      return;
    }
    setError(null);
    const failures: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploading(`Laddar upp ${i + 1} av ${files.length}…`);
      if (file.size > REDACTION_MAX_ORIGINAL_BYTES) {
        failures.push(`${file.name}: filen är för stor (max 30 MB).`);
        continue;
      }
      const fd = new FormData();
      fd.append('file', file);
      if (procurementId) fd.append('procurement_id', procurementId);
      fd.append('supplier', supplier);
      try {
        const res = await fetch('/api/procurements/redactions', { method: 'POST', body: fd });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          failures.push(`${file.name}: ${data.error || 'uppladdningen misslyckades.'}`);
        }
      } catch {
        failures.push(`${file.name}: servern gick inte att nå.`);
      }
    }
    setUploading(null);
    if (fileRef.current) fileRef.current.value = '';
    if (failures.length > 0) setError(failures.join(' '));
    router.refresh();
  }

  async function createSample() {
    setError(null);
    setUploading('Skapar provfil…');
    const res = await apiJson<{ id: string }>('/api/procurements/redactions/sample', 'POST');
    setUploading(null);
    if (!res.ok) setError(res.error);
    else router.push(redactionCaseHref(null, res.data.id));
  }

  async function remove(item: RedactionListItem) {
    if (!window.confirm(`Ta bort "${item.title}" med original, maskningar och maskad fil? Det går inte att ångra.`)) return;
    const res = await apiJson(`/api/procurements/redactions/${item.id}`, 'DELETE');
    if (!res.ok) setError(res.error);
    else router.refresh();
  }

  return (
    <div className="space-y-5">
      {error && <Notice kind="error">{error}</Notice>}

      <FileDropZone inputRef={fileRef} disabled={uploading !== null} className="rounded-2xl border border-default bg-surface p-4">
        <h2 className="text-sm font-semibold text-foreground">Lägg upp handlingar</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <label className="block text-xs font-semibold text-foreground-muted">
            PDF-filer (max 30 MB per fil)
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple className={`${inputClass} mt-1`} />
          </label>
          <label className="block text-xs font-semibold text-foreground-muted">
            Anbudsgivare (valfritt)
            <input value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={200} className={`${inputClass} mt-1`} placeholder="Företagets namn" />
          </label>
          <button type="button" className={btnPrimary} onClick={upload} disabled={uploading !== null}>
            <Icon name="upload" size={14} /> {uploading ?? 'Ladda upp'}
          </button>
        </div>
        {showSample && (
          <p className="mt-3 text-xs text-foreground-subtle">
            Vill du bara prova?{' '}
            <button type="button" className="text-link hover:underline" onClick={createSample} disabled={uploading !== null}>
              Skapa ett påhittat provanbud
            </button>{' '}
            och maska det. I editorn: sök på HEMLIGT, kryssa i Maska hela raden och välj Maska alla omaskade träffar.
          </p>
        )}
      </FileDropZone>

      {items.length === 0 ? (
        <p className="text-sm text-foreground-subtle">Inga handlingar upplagda för maskning.</p>
      ) : (
        <ul className="divide-y divide-default rounded-2xl border border-default bg-surface">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <Link href={redactionCaseHref(item.procurementId, item.id)} className="font-semibold text-foreground hover:underline">
                  {item.title}
                </Link>
                <div className="mt-0.5 text-xs text-foreground-subtle mx-tnum">
                  {[
                    item.procurementTitle,
                    item.supplier || null,
                    `${item.pageCount} sidor`,
                    formatBytes(item.originalSize),
                    `${item.maskCount} maskningar`,
                    item.createdByName ? `upplagd av ${item.createdByName}` : null,
                    item.created ? item.created.slice(0, 10) : null,
                    item.expiresOn ? `tas bort automatiskt ${item.expiresOn}` : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[item.status]}`}>
                {REDACTION_STATUS_LABELS[item.status]}
              </span>
              {item.status === 'done' && (
                <a href={`/api/procurements/redactions/${item.id}/file?kind=masked`} className={btnGhost} download>
                  <Icon name="download" size={12} /> Maskad fil
                </a>
              )}
              <Link href={redactionCaseHref(item.procurementId, item.id)} className={btnGhost}>
                {item.status === 'done' ? 'Visa' : 'Maska'}
              </Link>
              {item.canManage && (
                <button type="button" className={btnGhost} onClick={() => remove(item)} aria-label={`Ta bort ${item.title}`}>
                  <Icon name="trash" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
