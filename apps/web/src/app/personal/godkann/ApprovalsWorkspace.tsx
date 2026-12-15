'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateKey, formatDateRange, formatHrDays, formatHrSek } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import {
  BTN_GHOST,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  EmptyState,
  INPUT,
  IconTile,
  LABEL,
  PersonBadge,
  StatusChip,
  statusTone
} from '@/components/hr/ui';
import { hrApi } from '@/lib/hr/client';
import type { ApprovalsView } from '@/lib/hr/views.server';

export function ApprovalsWorkspace({ view }: { view: ApprovalsView }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const refresh = () => startTransition(() => router.refresh());
  const nothing = view.absences.length === 0 && view.claims.length === 0;

  return (
    <div className="space-y-8">
      {nothing && (
        <EmptyState icon="check" title="Inget väntar på dig" text="Ansökningar om ledighet och friskvårdskvitton som du ska ta ställning till visas här." />
      )}

      {view.absences.length > 0 && (
        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            Ledighet ({view.absences.length})
          </h2>
          <ul className="grid gap-4 lg:grid-cols-2">
            {view.absences.map((a) => (
              <DecisionCard
                key={a.id}
                op="absence-decide"
                id={a.id}
                onDone={refresh}
                head={
                  <>
                    <PersonBadge name={a.userName} size={44} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold text-foreground">{a.userName}</p>
                      <p className="text-[13px] text-foreground-muted">
                        {a.kindLabel} · {formatDateRange(a.start, a.end)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-heading text-2xl font-semibold tabular-nums text-foreground">{formatHrDays(a.days).split(' ')[0]}</p>
                      <p className="text-[11px] text-foreground-muted">{a.days === 1 ? 'dag' : 'dagar'}</p>
                    </div>
                  </>
                }
                body={
                  <>
                    {a.note && <p className="whitespace-pre-wrap rounded-xl bg-canvas-subtle px-3.5 py-2.5 text-[13px] text-foreground">{a.note}</p>}
                    {a.vacation && a.afterDays !== null && (
                      <p className={`text-[13px] ${a.afterDays < 0 ? 'font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange' : 'text-foreground-muted'}`}>
                        Saldo efter godkännande: {formatHrDays(a.afterDays)} av {formatHrDays(a.vacation.total)}.
                        {a.afterDays < 0 ? ' Ansökan går över årets dagar.' : ''}
                      </p>
                    )}
                  </>
                }
              />
            ))}
          </ul>
        </section>
      )}

      {view.claims.length > 0 && (
        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            Friskvårdskvitton ({view.claims.length})
          </h2>
          <ul className="grid gap-4 lg:grid-cols-2">
            {view.claims.map((c) => {
              const fits = c.amountSek <= c.summary.remaining + 0.004;
              return (
                <DecisionCard
                  key={c.id}
                  op="wellness-decide"
                  id={c.id}
                  onDone={refresh}
                  head={
                    <>
                      <IconTile icon="receipt" tone="green" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-semibold text-foreground">{c.userName}</p>
                        <p className="text-[13px] text-foreground-muted">
                          {c.description} · kvitto {formatDateKey(c.receiptDate)}
                        </p>
                      </div>
                      <p className="font-heading text-xl font-semibold tabular-nums text-foreground">{formatHrSek(c.amountSek)}</p>
                    </>
                  }
                  body={
                    <>
                      <p className={`text-[13px] ${fits ? 'text-foreground-muted' : 'font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange'}`}>
                        Kvar av bidraget {c.year} före det här kvittot: {formatHrSek(c.summary.remaining)}.
                        {fits ? '' : ' Beloppet ryms inte och kan inte godkännas.'}
                      </p>
                      {c.hasReceipt && (
                        <a className={BTN_SECONDARY} href={`/api/personal/file/kvitto/${c.id}`}>
                          <Icon name="download" size={15} />
                          Öppna kvittot
                        </a>
                      )}
                    </>
                  }
                />
              );
            })}
          </ul>
        </section>
      )}

      {view.recent.length > 0 && (
        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Senast avgjort av dig</h2>
          <ul className="space-y-2">
            {view.recent.map((a) => (
              <li key={a.id} className={`${CARD} flex flex-wrap items-center gap-3 px-4 py-3`}>
                <PersonBadge name={a.userName} size={28} />
                <p className="min-w-0 flex-1 truncate text-[13px] text-foreground">
                  <strong>{a.userName}</strong> · {a.kindLabel} · {formatDateRange(a.start, a.end || a.start)}
                </p>
                <StatusChip tone={statusTone(a.status)}>{a.statusLabel}</StatusChip>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DecisionCard({
  op,
  id,
  head,
  body,
  onDone
}: {
  op: string;
  id: string;
  head: React.ReactNode;
  body: React.ReactNode;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'approved' | 'declined') {
    setBusy(true);
    setError(null);
    const res = await hrApi(op, { id, decision, note });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else onDone();
  }

  return (
    <li className={`${CARD} flex flex-col gap-4 p-5`}>
      <div className="flex items-center gap-3">{head}</div>
      <div className="space-y-3">{body}</div>
      {declining && (
        <div>
          <label className={LABEL} htmlFor={`note-${id}`}>
            Motivering (visas för medarbetaren)
          </label>
          <textarea id={`note-${id}`} rows={2} maxLength={500} className={INPUT} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
        </div>
      )}
      {error && <p className="text-[13px] font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange">{error}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-default pt-4">
        {declining ? (
          <>
            <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void decide('declined')}>
              Avslå
            </button>
            <button type="button" className={BTN_GHOST} onClick={() => setDeclining(false)}>
              Avbryt
            </button>
          </>
        ) : (
          <>
            <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void decide('approved')}>
              <Icon name="check" size={16} />
              Godkänn
            </button>
            <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setDeclining(true)}>
              Avslå
            </button>
          </>
        )}
      </div>
    </li>
  );
}
