'use client';

import { useRef, useState } from 'react';
import {
  HR_DOCUMENT_KINDS,
  HR_DOCUMENT_KIND_LABELS,
  HR_SIGN_INTENT_EMPLOYEE,
  HR_SIGN_INTENT_EMPLOYER,
  formatDateKey
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { FileDropZone } from '@/components/FileDropZone';
import {
  BTN_DANGER,
  BTN_GHOST,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  CardTitle,
  EmptyState,
  INPUT,
  IconTile,
  LABEL,
  Notice,
  StatusChip,
  type ChipTone
} from '@/components/hr/ui';
import { useHrAction } from '@/components/hr/useHrAction';
import { hrApi, hrUpload } from '@/lib/hr/client';
import type { DocumentView, DocumentsView } from '@/lib/hr/flow-views.server';

const STATUS_TONE: Record<DocumentView['status'], ChipTone> = {
  no_signature: 'neutral',
  awaiting_employee: 'yellow',
  awaiting_employer: 'yellow',
  signed: 'green'
};

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

export function DocumentsWorkspace({ view }: { view: DocumentsView }) {
  const isHr = view.access.isHr;
  const action = useHrAction();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [user, setUser] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<string>('anstallningsavtal');
  const [signEmployee, setSignEmployee] = useState(true);
  const [signEmployer, setSignEmployer] = useState(true);
  const [signing, setSigning] = useState<{ id: string; party: 'employee' | 'employer' } | null>(null);
  const [signName, setSignName] = useState('');
  const [confirmRead, setConfirmRead] = useState(false);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (action.busy) return;
    const file = fileRef.current?.files?.[0] ?? null;
    if (!file) {
      action.setError('Bifoga dokumentet.');
      return;
    }
    const ok = await action.run(
      () =>
        hrUpload(
          'document-create',
          {
            user,
            title,
            kind,
            requiresEmployeeSignature: String(signEmployee),
            requiresEmployerSignature: String(signEmployer)
          },
          file
        ),
      'Dokumentet är uppladdat och personen har fått en notis.'
    );
    if (ok) {
      setTitle('');
      setFileName('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function sign(e: React.FormEvent) {
    e.preventDefault();
    if (!signing || action.busy) return;
    const ok = await action.run(
      () => hrApi('document-sign', { id: signing.id, party: signing.party, name: signName }),
      'Dokumentet är signerat.'
    );
    if (ok) {
      setSigning(null);
      setSignName('');
      setConfirmRead(false);
    }
  }

  async function remove(d: DocumentView) {
    if (!window.confirm(`Ta bort "${d.title}"?`)) return;
    await action.run(() => hrApi('document-delete', { id: d.id }));
  }

  const mine = view.documents.filter((d) => d.mine);
  const others = view.documents.filter((d) => !d.mine);

  function renderDoc(d: DocumentView) {
    const isSigning = signing?.id === d.id;
    return (
      <li key={d.id} className={`${CARD} p-4`}>
        <div className="flex items-start gap-3">
          <IconTile icon={d.status === 'signed' ? 'signature' : 'doc'} tone={d.status === 'signed' ? 'green' : 'blue'} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-sm font-semibold text-foreground">{d.title}</p>
              <StatusChip tone={STATUS_TONE[d.status]}>{d.statusLabel}</StatusChip>
            </div>
            <p className="mt-0.5 text-[13px] text-foreground-muted">
              {d.kindLabel}
              {!d.mine ? ` · ${d.userName}` : ''} · {sizeLabel(d.sizeBytes)} · uppladdat {formatDateKey(d.created.slice(0, 10))}
            </p>
            {(d.employeeSignature || d.employerSignature) && (
              <ul className="mt-2 space-y-0.5 text-[12px] text-foreground-muted">
                {d.employeeSignature && (
                  <li>
                    <Icon name="check" size={11} className="mr-1 inline" />
                    Medarbetare: {d.employeeSignature.name}, {formatDateKey(d.employeeSignature.at.slice(0, 10))}
                  </li>
                )}
                {d.employerSignature && (
                  <li>
                    <Icon name="check" size={11} className="mr-1 inline" />
                    Arbetsgivare: {d.employerSignature.name}, {formatDateKey(d.employerSignature.at.slice(0, 10))}
                  </li>
                )}
              </ul>
            )}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
            <a className={BTN_GHOST} href={`/api/personal/file/dokument/${d.id}`}>
              <Icon name="download" size={13} />
              Ladda ned
            </a>
            {d.canDelete && (
              <button type="button" className={BTN_DANGER} onClick={() => void remove(d)}>
                Ta bort
              </button>
            )}
          </div>
        </div>

        {!isSigning && (d.canSignAsEmployee || d.canSignAsEmployer) && (
          <div className="mt-3 border-t border-default pt-3">
            <button
              type="button"
              className={BTN_PRIMARY}
              onClick={() => {
                setSigning({ id: d.id, party: d.canSignAsEmployee ? 'employee' : 'employer' });
                setSignName('');
                setConfirmRead(false);
              }}
            >
              <Icon name="signature" size={16} />
              {d.canSignAsEmployee ? 'Signera' : 'Signera för arbetsgivaren'}
            </button>
          </div>
        )}

        {isSigning && signing && (
          <form onSubmit={sign} className="mt-3 space-y-3 rounded-xl bg-canvas-subtle p-4">
            <p className="text-[13px] font-semibold text-foreground">
              {signing.party === 'employee' ? HR_SIGN_INTENT_EMPLOYEE : HR_SIGN_INTENT_EMPLOYER}
            </p>
            <p className="text-[12px] text-foreground-muted">
              Ladda ned och läs dokumentet först. Signaturen sparas med ditt namn, tidpunkt och filens kontrollsumma.
            </p>
            <div>
              <label className={LABEL} htmlFor={`sign-${d.id}`}>
                Skriv ditt fullständiga namn
              </label>
              <input
                id={`sign-${d.id}`}
                className={INPUT}
                value={signName}
                onChange={(e) => setSignName(e.target.value)}
                autoComplete="name"
                maxLength={120}
                required
              />
            </div>
            <label className="flex items-start gap-2 text-[13px] text-foreground">
              <input type="checkbox" className="mt-0.5" checked={confirmRead} onChange={(e) => setConfirmRead(e.target.checked)} />
              Jag har läst dokumentet
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={BTN_PRIMARY} disabled={action.busy || !confirmRead || signName.trim().length < 3}>
                {action.busy ? 'Signerar…' : 'Signera dokumentet'}
              </button>
              <button type="button" className={BTN_SECONDARY} onClick={() => setSigning(null)}>
                Avbryt
              </button>
            </div>
          </form>
        )}
      </li>
    );
  }

  return (
    <div className={`grid gap-6 ${isHr ? 'xl:grid-cols-[minmax(0,1fr)_420px]' : ''}`}>
      <div className="min-w-0 space-y-6">
        {action.error && <Notice tone="orange">{action.error}</Notice>}
        {action.done && (
          <Notice tone="green" icon="check">
            {action.done}
          </Notice>
        )}

        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Mina dokument</h2>
          {mine.length === 0 ? (
            <EmptyState
              icon="signature"
              title="Inga dokument än"
              text="Anställningsavtal, tillägg och intyg som HR lägger upp åt dig visas här."
            />
          ) : (
            <ul className="space-y-3">{mine.map(renderDoc)}</ul>
          )}
        </section>

        {isHr && (
          <section>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
              Personalens dokument
            </h2>
            {others.length === 0 ? (
              <EmptyState icon="doc" title="Inga dokument uppladdade" text="Ladda upp ett dokument åt en person i formuläret." />
            ) : (
              <ul className="space-y-3">{others.map(renderDoc)}</ul>
            )}
          </section>
        )}
      </div>

      {isHr && (
        <aside className="min-w-0">
          <form onSubmit={upload} className={`${CARD} sticky top-4 space-y-4 p-5`}>
            <CardTitle
              icon="upload"
              tone="blue"
              title="Ladda upp dokument"
              hint="Bara personen själv och HR-ansvariga kan öppna dokumentet."
            />
            <div>
              <label className={LABEL} htmlFor="doc-user">
                Gäller
              </label>
              <select id="doc-user" className={INPUT} value={user} onChange={(e) => setUser(e.target.value)} required>
                <option value="">Välj person</option>
                {view.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL} htmlFor="doc-title">
                Rubrik
              </label>
              <input
                id="doc-title"
                className={INPUT}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Till exempel Anställningsavtal 2027"
                maxLength={160}
                required
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="doc-kind">
                Typ
              </label>
              <select id="doc-kind" className={INPUT} value={kind} onChange={(e) => setKind(e.target.value)}>
                {HR_DOCUMENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {HR_DOCUMENT_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2 text-[13px] text-foreground">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={signEmployee} onChange={(e) => setSignEmployee(e.target.checked)} />
                Medarbetaren ska signera
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={signEmployer} onChange={(e) => setSignEmployer(e.target.checked)} />
                Arbetsgivaren ska signera
              </label>
            </div>
            <div>
              <span className={LABEL}>Fil (PDF för dokument som ska signeras, högst 25 MB)</span>
              <FileDropZone inputRef={fileRef}>
                <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-strong bg-canvas-subtle px-4 py-6 text-center text-[13px] text-foreground-muted transition hover:bg-canvas-muted">
                  <Icon name="upload" size={20} />
                  <span className="font-semibold text-foreground">{fileName || 'Välj fil eller släpp den här'}</span>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp"
                    className="sr-only"
                    onChange={(e) => setFileName(e.target.files?.[0]?.name ?? '')}
                  />
                </label>
              </FileDropZone>
            </div>
            <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={action.busy}>
              <Icon name="upload" size={16} />
              {action.busy ? 'Laddar upp…' : 'Ladda upp'}
            </button>
            <p className="text-[12px] leading-snug text-foreground-subtle">
              Ladda inte upp läkarintyg här. Plattformen läser inte dokumentets text och ingen AI når det. Ett signerat
              dokument kan inte tas bort.
            </p>
          </form>
        </aside>
      )}
    </div>
  );
}
