'use client';

import { useState } from 'react';
import { HR_REVIEW_STATUS_LABELS, formatDateKey } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  CardTitle,
  EmptyState,
  INPUT,
  IconTile,
  LABEL,
  Notice,
  PersonBadge,
  StatusChip,
  statusTone
} from '@/components/hr/ui';
import { useHrAction } from '@/components/hr/useHrAction';
import { hrApi } from '@/lib/hr/client';
import type { ReviewView, ReviewsView } from '@/lib/hr/flow-views.server';

export function ReviewsWorkspace({ view }: { view: ReviewsView }) {
  const action = useHrAction();
  const canBook = view.people.length > 0;
  const [open, setOpen] = useState<string | null>(view.reviews.find((r) => r.status !== 'completed')?.id ?? null);
  const [person, setPerson] = useState('');
  const [title, setTitle] = useState('Medarbetarsamtal');
  const [date, setDate] = useState('');

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (action.busy) return;
    const ok = await action.run(
      () => hrApi('review-create', { user: person, title, scheduledOn: date }),
      'Samtalet är bokat. Medarbetaren har fått frågorna att förbereda.'
    );
    if (ok) setPerson('');
  }

  return (
    <div className={`grid gap-6 ${canBook ? 'xl:grid-cols-[minmax(0,1fr)_400px]' : ''}`}>
      <div className="min-w-0 space-y-6">
        <Notice tone="blue" icon="lock">
          <strong>Det som skrivs här läses bara av medarbetaren och chefen.</strong> HR ser att ett samtal är bokat eller
          genomfört, inte vad som sagts. Ingen AI läser samtalen.
        </Notice>

        {action.error && <Notice tone="orange">{action.error}</Notice>}
        {action.done && (
          <Notice tone="green" icon="check">
            {action.done}
          </Notice>
        )}

        {view.reviews.length === 0 ? (
          <EmptyState
            icon="chat"
            title="Inget samtal bokat"
            text={canBook ? 'Boka ett samtal i formuläret. Medarbetaren får frågorna i förväg.' : 'När din chef bokar ett medarbetarsamtal visas det här.'}
          />
        ) : (
          <ul className="space-y-4">
            {view.reviews.map((r) => (
              <ReviewCard
                key={r.id}
                review={r}
                open={open === r.id}
                onToggle={() => setOpen(open === r.id ? null : r.id)}
                action={action}
              />
            ))}
          </ul>
        )}

        {view.overview.length > 0 && (
          <section className={`${CARD} p-5`}>
            <CardTitle icon="table" tone="ink" title="Överblick för HR" hint="Vem som haft samtal och när. Innehållet visas inte här." />
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-default text-[11px] uppercase tracking-wide text-foreground-subtle">
                    <th className="py-2 pr-3 font-semibold">Person</th>
                    <th className="py-2 pr-3 font-semibold">Chef</th>
                    <th className="py-2 pr-3 font-semibold">Senaste samtal</th>
                    <th className="py-2 pr-3 font-semibold">Nästa planerat</th>
                    <th className="py-2 font-semibold">Läge</th>
                  </tr>
                </thead>
                <tbody>
                  {view.overview.map((row) => (
                    <tr key={row.user} className="border-b border-default last:border-0">
                      <td className="py-2.5 pr-3 font-semibold text-foreground">{row.name}</td>
                      <td className="py-2.5 pr-3 text-foreground-muted">{row.managerName || '–'}</td>
                      <td className="py-2.5 pr-3 text-foreground-muted">{row.lastHeldOn ? formatDateKey(row.lastHeldOn) : '–'}</td>
                      <td className="py-2.5 pr-3 text-foreground-muted">{row.nextPlannedOn ? formatDateKey(row.nextPlannedOn) : '–'}</td>
                      <td className="py-2.5">
                        {row.status === 'none' ? (
                          <StatusChip>Inget samtal</StatusChip>
                        ) : (
                          <StatusChip tone={statusTone(row.status)}>{HR_REVIEW_STATUS_LABELS[row.status]}</StatusChip>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {canBook && (
        <aside className="min-w-0">
          <form onSubmit={book} className={`${CARD} sticky top-4 space-y-4 p-5`}>
            <CardTitle icon="chat" tone="purple" title="Boka samtal" hint="Medarbetaren får Movexums frågor att förbereda sig på." />
            <div>
              <label className={LABEL} htmlFor="rev-person">
                Medarbetare
              </label>
              <select id="rev-person" className={INPUT} value={person} onChange={(e) => setPerson(e.target.value)} required>
                <option value="">Välj person</option>
                {view.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL} htmlFor="rev-title">
                Rubrik
              </label>
              <input id="rev-title" className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required />
            </div>
            <div>
              <label className={LABEL} htmlFor="rev-date">
                Datum (kan sättas senare)
              </label>
              <input id="rev-date" type="date" className={INPUT} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={action.busy}>
              {action.busy ? 'Bokar…' : 'Boka samtal'}
            </button>
          </form>
        </aside>
      )}
    </div>
  );
}

function ReviewCard({
  review,
  open,
  onToggle,
  action
}: {
  review: ReviewView;
  open: boolean;
  onToggle: () => void;
  action: ReturnType<typeof useHrAction>;
}) {
  const isEmployee = review.role === 'employee';
  const [answers, setAnswers] = useState<Record<string, string>>(review.answers);
  const [share, setShare] = useState(review.shared);
  const [date, setDate] = useState(review.scheduledOn);
  const [notes, setNotes] = useState(review.managerNotes);
  const [summary, setSummary] = useState(review.summary);
  const [agreements, setAgreements] = useState(review.agreements);
  const planned = review.status === 'planned';
  const locked = review.status === 'completed';

  async function saveAnswers(shareNow: boolean) {
    setShare(shareNow);
    await action.run(
      () => hrApi('review-answers', { id: review.id, answers, share: shareNow }),
      shareNow ? 'Sparat och delat med din chef.' : 'Sparat. Bara du ser svaren tills du delar dem.'
    );
  }

  async function saveManager(markHeld: boolean) {
    await action.run(
      () => hrApi('review-manager', { id: review.id, scheduledOn: date, managerNotes: notes, summary, agreements, markHeld }),
      markHeld ? 'Samtalet är markerat som genomfört. Medarbetaren bekräftar sammanfattningen.' : 'Sparat.'
    );
  }

  async function confirm() {
    await action.run(() => hrApi('review-confirm', { id: review.id }), 'Du har bekräftat sammanfattningen.');
  }

  async function remove() {
    if (!window.confirm('Ta bort det bokade samtalet?')) return;
    await action.run(() => hrApi('review-delete', { id: review.id }));
  }

  return (
    <li className={`${CARD} p-5`}>
      <button type="button" className="flex w-full items-start gap-3 text-left" onClick={onToggle} aria-expanded={open}>
        <IconTile icon="chat" tone="purple" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[15px] font-semibold text-foreground">{review.title}</span>
            <StatusChip tone={statusTone(review.status)}>{review.statusLabel}</StatusChip>
            {review.canConfirm && <StatusChip tone="yellow">Väntar på din bekräftelse</StatusChip>}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-foreground-muted">
            <PersonBadge name={review.otherName} size={22} />
            {isEmployee ? `Med ${review.otherName}` : review.otherName}
            <span>· {review.scheduledOn ? formatDateKey(review.scheduledOn) : 'datum inte satt'}</span>
          </span>
        </span>
        <Icon name={open ? 'chevdown' : 'chevron'} size={14} className="mt-1 shrink-0 text-foreground-subtle" />
      </button>

      {open && (
        <div className="mt-5 space-y-6 border-t border-default pt-5">
          {/* Förberedelsen */}
          <section>
            <h3 className="text-sm font-semibold text-foreground">{isEmployee ? 'Din förberedelse' : 'Medarbetarens förberedelse'}</h3>
            {!isEmployee && !review.shared && (
              <p className="mt-2 text-[13px] text-foreground-muted">Medarbetaren har inte delat sin förberedelse ännu.</p>
            )}
            {(isEmployee || review.shared) && (
              <ol className="mt-3 space-y-4">
                {review.questions.map((q, index) => (
                  <li key={q.id}>
                    <label className="block text-[13px] font-semibold text-foreground" htmlFor={`${review.id}-${q.id}`}>
                      {index + 1}. {q.prompt}
                    </label>
                    {q.hint && <p className="mt-0.5 text-[12px] text-foreground-subtle">{q.hint}</p>}
                    {isEmployee && planned ? (
                      <textarea
                        id={`${review.id}-${q.id}`}
                        className={`${INPUT} mt-2 min-h-20`}
                        value={answers[q.id] ?? ''}
                        onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                      />
                    ) : (
                      <p className="mt-1.5 whitespace-pre-wrap rounded-xl bg-canvas-subtle px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground">
                        {review.answers[q.id] || '–'}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {isEmployee && planned && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button type="button" className={BTN_SECONDARY} disabled={action.busy} onClick={() => void saveAnswers(share)}>
                  Spara
                </button>
                {!share ? (
                  <button type="button" className={BTN_PRIMARY} disabled={action.busy} onClick={() => void saveAnswers(true)}>
                    <Icon name="send" size={15} />
                    Spara och dela med {review.otherName.split(/\s+/)[0]}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[13px] text-foreground-muted">
                    <Icon name="check" size={13} />
                    Delad med din chef
                  </span>
                )}
              </div>
            )}
          </section>

          {/* Chefens del */}
          {!isEmployee && (
            <section className="space-y-4">
              <h3 className="text-sm font-semibold text-foreground">Samtalet</h3>
              <div className="max-w-xs">
                <label className={LABEL} htmlFor={`${review.id}-date`}>
                  Datum
                </label>
                <input id={`${review.id}-date`} type="date" className={INPUT} value={date} onChange={(e) => setDate(e.target.value)} disabled={locked} />
              </div>
              <div>
                <label className={LABEL} htmlFor={`${review.id}-notes`}>
                  Dina egna anteckningar (bara du ser dem)
                </label>
                <textarea id={`${review.id}-notes`} className={`${INPUT} min-h-20`} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={locked} />
              </div>
              <div>
                <label className={LABEL} htmlFor={`${review.id}-summary`}>
                  Sammanfattning (medarbetaren läser och bekräftar)
                </label>
                <textarea id={`${review.id}-summary`} className={`${INPUT} min-h-28`} value={summary} onChange={(e) => setSummary(e.target.value)} disabled={locked} />
              </div>
              <div>
                <label className={LABEL} htmlFor={`${review.id}-agree`}>
                  Det här kom vi överens om
                </label>
                <textarea id={`${review.id}-agree`} className={`${INPUT} min-h-20`} value={agreements} onChange={(e) => setAgreements(e.target.value)} disabled={locked} />
              </div>
              {!locked && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={BTN_SECONDARY} disabled={action.busy} onClick={() => void saveManager(false)}>
                    Spara
                  </button>
                  {planned && (
                    <button type="button" className={BTN_PRIMARY} disabled={action.busy} onClick={() => void saveManager(true)}>
                      <Icon name="check" size={15} />
                      Samtalet är genomfört
                    </button>
                  )}
                  {planned && (
                    <button type="button" className={`${BTN_DANGER} ml-auto`} onClick={() => void remove()}>
                      Ta bort samtalet
                    </button>
                  )}
                </div>
              )}
              {review.status === 'held' && (
                <p className="text-[13px] text-foreground-muted">Väntar på att medarbetaren bekräftar sammanfattningen.</p>
              )}
            </section>
          )}

          {/* Medarbetarens vy av resultatet */}
          {isEmployee && !planned && (
            <section className="space-y-4">
              <h3 className="text-sm font-semibold text-foreground">Sammanfattning</h3>
              <p className="whitespace-pre-wrap rounded-xl bg-canvas-subtle px-3.5 py-3 text-[13px] leading-relaxed text-foreground">
                {review.summary || '–'}
              </p>
              {review.agreements && (
                <>
                  <h3 className="text-sm font-semibold text-foreground">Det här kom vi överens om</h3>
                  <p className="whitespace-pre-wrap rounded-xl bg-canvas-subtle px-3.5 py-3 text-[13px] leading-relaxed text-foreground">
                    {review.agreements}
                  </p>
                </>
              )}
              {review.canConfirm && (
                <div>
                  <button type="button" className={BTN_PRIMARY} disabled={action.busy} onClick={() => void confirm()}>
                    <Icon name="check" size={15} />
                    Jag har läst sammanfattningen
                  </button>
                  <p className="mt-2 text-[12px] text-foreground-subtle">Stämmer något inte? Prata med din chef innan du bekräftar.</p>
                </div>
              )}
            </section>
          )}

          {locked && (
            <p className="text-[12px] text-foreground-subtle">
              Genomfört {review.heldOn ? formatDateKey(review.heldOn) : ''}
              {review.confirmedOn ? ` · bekräftat ${formatDateKey(review.confirmedOn)}` : ''}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
