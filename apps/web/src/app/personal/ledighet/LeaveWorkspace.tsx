'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ABSENCE_KINDS,
  ABSENCE_KIND_META,
  countWorkdays,
  formatDateKey,
  formatDateRange,
  formatHrDays,
  holidayName,
  isDateKey,
  type AbsenceKind
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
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
  SegmentBar,
  StatusChip,
  statusTone,
  type HrTone
} from '@/components/hr/ui';
import { hrApi } from '@/lib/hr/client';
import type { AbsenceView, LeaveView } from '@/lib/hr/views.server';

const KIND_TONE: Record<AbsenceKind, HrTone> = {
  semester: 'blue',
  sjuk: 'orange',
  vab: 'purple',
  foraldraledig: 'green',
  tjanstledig: 'yellow',
  annan: 'ink'
};

export function LeaveWorkspace({ view, initialKind }: { view: LeaveView; initialKind: AbsenceKind | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<AbsenceKind>(initialKind ?? 'semester');
  const [start, setStart] = useState(initialKind === 'sjuk' || initialKind === 'vab' ? view.today : '');
  const [end, setEnd] = useState('');
  const [halfDay, setHalfDay] = useState(false);
  const [note, setNote] = useState('');
  const [forUser, setForUser] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const meta = ABSENCE_KIND_META[kind];
  const days = useMemo(() => {
    if (!isDateKey(start)) return null;
    if (halfDay) return 0.5;
    if (!isDateKey(end)) return null;
    return end >= start ? countWorkdays(start, end) : null;
  }, [start, end, halfDay]);
  const holiday = isDateKey(start) ? holidayName(start) : null;
  const vacation = view.vacation;
  const leftAfter = vacation && kind === 'semester' && days !== null && !forUser ? vacation.remaining - vacation.pending - days : null;

  const active = view.absences.filter((a) => (a.status === 'pending' || a.status === 'approved') && (a.end || view.today) >= view.today);
  const history = view.absences.filter((a) => !active.includes(a));

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    const res = await hrApi('absence-create', { kind, start, end: halfDay ? start : end, halfDay, note, user: forUser || undefined });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const warning = typeof res.warning === 'string' ? ` ${res.warning}` : '';
    setDone(
      (forUser
        ? 'Frånvaron är registrerad.'
        : meta.needsApproval
          ? 'Ansökan är skickad. Du får en notis när den är avgjord.'
          : 'Anmälan är registrerad och din chef har fått en notis.') + warning
    );
    setStart('');
    setEnd('');
    setHalfDay(false);
    setNote('');
    refresh();
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-6">
        {!view.me.inRegister && (
          <Notice tone="blue" icon="idcard">
            <strong>Du finns inte i personalregistret ännu.</strong> Be HR lägga upp din anställning, så kan du ansöka om
            ledighet här.
          </Notice>
        )}

        {vacation && (
          <section className={`${CARD} p-5`}>
            <CardTitle
              icon="palm"
              tone="blue"
              title={`Semester ${view.vacationYearLabel}`}
              hint={`${formatHrDays(vacation.entitled)} för året${vacation.saved > 0 ? ` + ${formatHrDays(vacation.saved)} sparade` : ''}`}
              action={
                <div className="text-right">
                  <p className="font-heading text-3xl font-semibold tabular-nums text-foreground">
                    {formatHrDays(vacation.remaining).split(' ')[0]}
                  </p>
                  <p className="text-[11px] text-foreground-muted">dagar kvar</p>
                </div>
              }
            />
            <div className="mt-5">
              <SegmentBar
                total={vacation.total}
                segments={[
                  { value: vacation.taken, color: HR_TONE_VAR.ink, label: `Uttaget ${formatHrDays(vacation.taken)}` },
                  { value: vacation.booked, color: HR_TONE_VAR.blue, label: `Bokat ${formatHrDays(vacation.booked)}` },
                  { value: vacation.pending, color: HR_TONE_VAR.yellow, label: `Väntar ${formatHrDays(vacation.pending)}` },
                  {
                    value: Math.max(0, vacation.remaining - vacation.pending),
                    color: 'var(--color-canvas-muted)',
                    label: `Ledigt ${formatHrDays(Math.max(0, vacation.remaining - vacation.pending))}`
                  }
                ]}
              />
            </div>
            {!vacation.savedKnown && (
              <p className="mt-3 text-[12px] text-foreground-subtle">
                Sparade dagar är inte angivna för året och räknas som 0. HR lägger in dem i personalregistret.
              </p>
            )}
            {vacation.remaining < 0 && (
              <div className="mt-3">
                <Notice tone="orange">Du har bokat fler dagar än du har för året. Stäm av med din chef.</Notice>
              </div>
            )}
          </section>
        )}

        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Pågår och kommande</h2>
          {active.length === 0 ? (
            <EmptyState icon="calendar" title="Ingen ledighet inlagd" text="Det du ansöker om eller anmäler visas här." />
          ) : (
            <ul className="space-y-3">
              {active.map((a) => (
                <AbsenceRow key={a.id} a={a} today={view.today} onChanged={refresh} />
              ))}
            </ul>
          )}
        </section>

        {history.length > 0 && (
          <section>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Tidigare</h2>
            <ul className="space-y-2">
              {history.slice(0, 30).map((a) => (
                <AbsenceRow key={a.id} a={a} today={view.today} onChanged={refresh} compact />
              ))}
            </ul>
          </section>
        )}
      </div>

      <aside className="min-w-0">
        <form onSubmit={submit} className={`${CARD} sticky top-4 space-y-5 p-5`}>
          <CardTitle icon="plus" tone="ink" title="Ny ledighet eller frånvaro" hint="Välj typ och datum." />

          <div className="grid grid-cols-2 gap-2">
            {ABSENCE_KINDS.map((k) => {
              const m = ABSENCE_KIND_META[k];
              const selected = k === kind;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setKind(k);
                    setError(null);
                    if (ABSENCE_KIND_META[k].openEnded && !start) setStart(view.today);
                  }}
                  aria-pressed={selected}
                  className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-[13px] font-semibold transition focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila ${
                    selected ? 'border-brand bg-canvas-subtle text-foreground' : 'border-default text-foreground-muted hover:border-strong'
                  }`}
                >
                  <IconTile icon={m.icon} tone={KIND_TONE[k]} size="sm" />
                  <span className="min-w-0 leading-tight">{m.label}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[13px] leading-snug text-foreground-muted">{meta.description}</p>

          {view.onBehalf.length > 0 && (
            <div>
              <label className={LABEL} htmlFor="abs-for">
                Gäller
              </label>
              <select id="abs-for" className={INPUT} value={forUser} onChange={(e) => setForUser(e.target.value)}>
                <option value="">Mig själv</option>
                {view.onBehalf.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {forUser && <p className="mt-1.5 text-[12px] text-foreground-subtle">Det du registrerar åt någon annan gäller direkt.</p>}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL} htmlFor="abs-start">
                Första dagen
              </label>
              <input id="abs-start" type="date" required className={INPUT} value={start} onChange={(e) => setStart(e.target.value)} />
            </div>
            <div>
              <label className={LABEL} htmlFor="abs-end">
                Sista dagen{meta.openEnded ? ' (om du vet)' : ''}
              </label>
              <input
                id="abs-end"
                type="date"
                className={INPUT}
                value={halfDay ? start : end}
                min={start || undefined}
                disabled={halfDay}
                required={!meta.openEnded && !halfDay}
                onChange={(e) => setEnd(e.target.value)}
              />
            </div>
          </div>
          <label className="flex items-center gap-2.5 text-[13px] text-foreground">
            <input type="checkbox" className="h-4 w-4 accent-brand" checked={halfDay} onChange={(e) => setHalfDay(e.target.checked)} />
            Bara en halv dag
          </label>

          {days !== null && (
            <div className="rounded-xl bg-canvas-subtle px-3.5 py-3 text-[13px] text-foreground">
              <strong>{formatHrDays(days)}</strong> arbetsdagar
              {isDateKey(end) && !halfDay && end > start ? ` (${formatDateRange(start, end)})` : ''}. Helger och röda dagar räknas inte.
              {leftAfter !== null && (
                <span className={leftAfter < 0 ? ' font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange' : ''}>
                  {' '}
                  Kvar efteråt: {formatHrDays(leftAfter)}.
                </span>
              )}
            </div>
          )}
          {holiday && <p className="text-[12px] text-foreground-subtle">Första dagen är {holiday.toLowerCase()}.</p>}

          <div>
            <label className={LABEL} htmlFor="abs-note">
              Meddelande till chefen (frivilligt)
            </label>
            <textarea
              id="abs-note"
              rows={2}
              maxLength={500}
              className={INPUT}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={kind === 'sjuk' ? 'Skriv ingen diagnos här.' : ''}
            />
          </div>

          {kind === 'sjuk' && (
            <Notice tone="blue" icon="shield">
              Din chef och HR ser att du är sjukanmäld. Kollegor ser bara att du är borta. Från dag 8 behövs läkarintyg — lämna
              det till din chef, ladda inte upp det här.
            </Notice>
          )}
          {error && <Notice tone="orange">{error}</Notice>}
          {done && (
            <Notice tone="green" icon="check">
              {done}
            </Notice>
          )}

          <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={busy || pending || (!view.me.inRegister && !forUser)}>
            <Icon name={meta.needsApproval && !forUser ? 'send' : 'check'} size={16} />
            {busy ? 'Skickar…' : forUser ? 'Registrera' : meta.action}
          </button>
        </form>
      </aside>
    </div>
  );
}

export function AbsenceRow({
  a,
  today,
  onChanged,
  compact,
  showPerson
}: {
  a: AbsenceView;
  today: string;
  onChanged: () => void;
  compact?: boolean;
  showPerson?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [lastDay, setLastDay] = useState(today);

  async function run(op: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const res = await hrApi(op, body);
    setBusy(false);
    if (!res.ok) setError(res.error);
    else {
      setClosing(false);
      onChanged();
    }
  }

  return (
    <li className={`${CARD} ${compact ? 'px-4 py-3' : 'p-4'}`}>
      <div className="flex items-start gap-3">
        <IconTile icon={a.icon} tone={KIND_TONE[a.kind]} size={compact ? 'sm' : 'md'} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-sm font-semibold text-foreground">
              {showPerson ? `${a.userName} · ` : ''}
              {a.kindLabel}
            </p>
            <StatusChip tone={statusTone(a.status)}>{a.statusLabel}</StatusChip>
          </div>
          <p className="mt-0.5 text-[13px] text-foreground-muted">
            {a.end ? formatDateRange(a.start, a.end) : `Från ${formatDateKey(a.start)}`}
            {a.end ? ` · ${formatHrDays(a.days)}` : ''}
          </p>
          {!compact && a.note && <p className="mt-1.5 whitespace-pre-wrap text-[13px] text-foreground">{a.note}</p>}
          {a.decisionNote && (
            <p className="mt-1.5 text-[13px] text-foreground-muted">
              {a.decidedByName ? `${a.decidedByName}: ` : ''}
              {a.decisionNote}
            </p>
          )}
          {a.sickNote && !compact && (
            <p className="mt-1.5 text-[12px] font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange">
              Mer än sju dagar: läkarintyg behövs och lämnas till chefen.
            </p>
          )}
          {closing && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div>
                <label className={LABEL} htmlFor={`close-${a.id}`}>
                  Sista frånvarodagen
                </label>
                <input id={`close-${a.id}`} type="date" className={INPUT} value={lastDay} min={a.start} max={today} onChange={(e) => setLastDay(e.target.value)} />
              </div>
              <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => run('absence-close', { id: a.id, lastDay })}>
                Spara
              </button>
              <button type="button" className={BTN_GHOST} onClick={() => setClosing(false)}>
                Avbryt
              </button>
            </div>
          )}
          {error && <p className="mt-2 text-[12px] font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange">{error}</p>}
        </div>
        {(a.canClose || a.canCancel) && !closing && (
          <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
            {a.canClose && (
              <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => setClosing(true)}>
                <Icon name="check" size={13} />
                Tillbaka på jobbet
              </button>
            )}
            {a.canCancel && (
              <button
                type="button"
                className={BTN_DANGER}
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Ta tillbaka den här ledigheten?')) void run('absence-cancel', { id: a.id });
                }}
              >
                Ta tillbaka
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
