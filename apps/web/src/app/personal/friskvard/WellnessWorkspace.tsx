'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  WELLNESS_STATUS_LABELS,
  WELLNESS_TAX_FREE_LIMIT_SEK,
  formatDateKey,
  formatHrSek,
  validateHrUpload
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { FileDropZone } from '@/components/FileDropZone';
import {
  BTN_DANGER,
  BTN_GHOST,
  BTN_PRIMARY,
  CARD,
  CardTitle,
  EmptyState,
  HR_TONE_VAR,
  INPUT,
  IconTile,
  LABEL,
  Notice,
  Ring,
  SegmentBar,
  StatusChip,
  statusTone
} from '@/components/hr/ui';
import { hrApi, hrUpload } from '@/lib/hr/client';
import type { WellnessView } from '@/lib/hr/views.server';

export function WellnessWorkspace({ view, focusForm }: { view: WellnessView; focusForm: boolean }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(view.today);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const summary = view.summary;
  const canClaim = !!summary && summary.allowance > 0;

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const file = fileRef.current?.files?.[0] ?? null;
    if (!file) {
      setError('Bifoga kvittot.');
      return;
    }
    const check = validateHrUpload(file);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    setError(null);
    setDone(null);
    const res = await hrUpload('wellness-create', { amountSek: amount, receiptDate: date, description }, file);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone('Kvittot är inlämnat. Du får en notis när det är granskat.');
    setAmount('');
    setDescription('');
    setFileName('');
    if (fileRef.current) fileRef.current.value = '';
    refresh();
  }

  async function cancel(id: string) {
    if (!window.confirm('Ta tillbaka kvittot?')) return;
    const res = await hrApi('wellness-cancel', { id });
    if (!res.ok) setError(res.error);
    refresh();
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-6">
        {!view.me.inRegister && (
          <Notice tone="blue" icon="idcard">
            <strong>Du finns inte i personalregistret ännu.</strong> Be HR lägga upp din anställning.
          </Notice>
        )}
        {view.me.inRegister && !summary && <Notice tone="blue">Friskvårdsbidraget gäller inte din anställningsform.</Notice>}
        {summary && summary.allowance <= 0 && (
          <Notice tone="yellow">
            <strong>Beloppet är inte bestämt ännu.</strong> HR sätter friskvårdsbidraget under Inställningar. Sedan kan du lämna in
            kvitton här.
          </Notice>
        )}

        {summary && summary.allowance > 0 && (
          <section className={`${CARD} flex flex-col gap-6 p-5 sm:flex-row sm:items-center`}>
            <Ring value={summary.remaining} max={summary.allowance} tone="green" size={132}>
              <span className="font-heading text-2xl font-semibold tabular-nums text-foreground">
                {formatHrSek(summary.remaining).replace(/ kr$/, '')}
              </span>
              <span className="text-[11px] text-foreground-muted">kr kvar</span>
            </Ring>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">Friskvård {summary.year}</p>
              <p className="mt-1 text-base font-semibold text-foreground">{formatHrSek(summary.allowance)} per år</p>
              <div className="mt-4">
                <SegmentBar
                  total={summary.allowance}
                  segments={[
                    { value: summary.approved, color: HR_TONE_VAR.green, label: `Godkänt ${formatHrSek(summary.approved)}` },
                    { value: summary.pending, color: HR_TONE_VAR.yellow, label: `Väntar ${formatHrSek(summary.pending)}` },
                    { value: summary.remaining, color: 'var(--color-canvas-muted)', label: `Kvar ${formatHrSek(summary.remaining)}` }
                  ]}
                />
              </div>
            </div>
          </section>
        )}

        {view.info && (
          <section className={`${CARD} p-5`}>
            <CardTitle icon="book" tone="blue" title="Så gäller friskvården hos oss" />
            <p className="mt-3 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">{view.info}</p>
          </section>
        )}

        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Mina kvitton</h2>
          {view.claims.length === 0 ? (
            <EmptyState icon="receipt" title="Inga kvitton än" text="Kvitton du lämnar in visas här med status." />
          ) : (
            <ul className="space-y-3">
              {view.claims.map((c) => (
                <li key={c.id} className={`${CARD} flex items-start gap-3 p-4`}>
                  <IconTile icon="receipt" tone="green" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="text-sm font-semibold text-foreground">{c.description}</p>
                      <StatusChip tone={statusTone(c.status)}>{WELLNESS_STATUS_LABELS[c.status]}</StatusChip>
                    </div>
                    <p className="mt-0.5 text-[13px] text-foreground-muted">
                      {formatHrSek(c.amountSek)} · kvitto {formatDateKey(c.receiptDate)}
                    </p>
                    {c.decisionNote && (
                      <p className="mt-1.5 text-[13px] text-foreground-muted">
                        {c.decidedByName ? `${c.decidedByName}: ` : ''}
                        {c.decisionNote}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                    {c.hasReceipt && (
                      <a className={BTN_GHOST} href={`/api/personal/file/kvitto/${c.id}`}>
                        <Icon name="download" size={13} />
                        Kvitto
                      </a>
                    )}
                    {c.canCancel && (
                      <button type="button" className={BTN_DANGER} onClick={() => void cancel(c.id)}>
                        Ta tillbaka
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <aside className="min-w-0">
        <form onSubmit={submit} className={`${CARD} sticky top-4 space-y-5 p-5`}>
          <CardTitle icon="receipt" tone="green" title="Lämna in kvitto" hint="HR granskar kvittot. Beloppet betalas ut med lönen." />
          <div>
            <label className={LABEL} htmlFor="well-desc">
              Vad gäller kvittot?
            </label>
            <input
              id="well-desc"
              className={INPUT}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Till exempel gymkort eller simhall"
              maxLength={200}
              required
              autoFocus={focusForm}
              disabled={!canClaim}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL} htmlFor="well-amount">
                Belopp du begär (kr)
              </label>
              <input
                id="well-amount"
                inputMode="decimal"
                className={INPUT}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                required
                disabled={!canClaim}
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="well-date">
                Kvittots datum
              </label>
              <input id="well-date" type="date" className={INPUT} value={date} max={view.today} onChange={(e) => setDate(e.target.value)} required disabled={!canClaim} />
            </div>
          </div>
          {summary && summary.allowance > 0 && (
            <p className="text-[12px] text-foreground-subtle">Du kan begära högst {formatHrSek(summary.remaining)} just nu.</p>
          )}
          <div>
            <span className={LABEL}>Kvitto (PDF eller bild, högst 10 MB)</span>
            <FileDropZone inputRef={fileRef}>
              <label
                className={`flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-strong bg-canvas-subtle px-4 py-6 text-center text-[13px] text-foreground-muted transition hover:bg-canvas-muted ${canClaim ? '' : 'pointer-events-none opacity-60'}`}
              >
                <Icon name="upload" size={20} />
                <span className="font-semibold text-foreground">{fileName || 'Välj fil eller släpp den här'}</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                  className="sr-only"
                  disabled={!canClaim}
                  onChange={(e) => setFileName(e.target.files?.[0]?.name ?? '')}
                />
              </label>
            </FileDropZone>
          </div>
          {error && <Notice tone="orange">{error}</Notice>}
          {done && (
            <Notice tone="green" icon="check">
              {done}
            </Notice>
          )}
          <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={busy || !canClaim}>
            <Icon name="send" size={16} />
            {busy ? 'Lämnar in…' : 'Lämna in kvitto'}
          </button>
          <p className="text-[12px] leading-snug text-foreground-subtle">
            Bidrag upp till {formatHrSek(WELLNESS_TAX_FREE_LIMIT_SEK)} per år är skattefritt enligt Skatteverket. Kvittot ska gälla
            motion eller friskvård och vara betalt av dig.
          </p>
        </form>
      </aside>
    </div>
  );
}
