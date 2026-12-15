'use client';

import { useState } from 'react';
import {
  WORK_ENV_KINDS,
  WORK_ENV_KIND_META,
  WORK_ENV_SEVERITIES,
  WORK_ENV_SEVERITY_LABELS,
  WORK_ENV_STATUSES,
  WORK_ENV_STATUS_LABELS,
  formatDateKey,
  type WorkEnvKind,
  type WorkEnvSeverity,
  type WorkEnvStatus
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import {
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
  statusTone,
  type ChipTone,
  type HrTone
} from '@/components/hr/ui';
import { useHrAction } from '@/components/hr/useHrAction';
import { hrApi } from '@/lib/hr/client';
import type { WorkEnvPageView, WorkEnvView } from '@/lib/hr/flow-views.server';

const KIND_TONE: Record<WorkEnvKind, HrTone> = { tillbud: 'yellow', olycka: 'orange', risk: 'purple', forbattring: 'green' };
const SEVERITY_TONE: Record<WorkEnvSeverity, ChipTone> = { lag: 'neutral', medel: 'yellow', hog: 'orange' };

interface Handling {
  id: string;
  status: WorkEnvStatus;
  investigation: string;
  actions: string;
  responsible: string;
  dueDate: string;
  authorityReported: boolean;
  authorityNote: string;
}

export function WorkEnvWorkspace({ view }: { view: WorkEnvPageView }) {
  const action = useHrAction();
  const [kind, setKind] = useState<WorkEnvKind>('tillbud');
  const [severity, setSeverity] = useState<WorkEnvSeverity>('lag');
  const [occurredOn, setOccurredOn] = useState(view.today);
  const [location, setLocation] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [immediate, setImmediate] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [open, setOpen] = useState<string | null>(null);
  const [handling, setHandling] = useState<Handling | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (action.busy) return;
    const ok = await action.run(
      () =>
        hrApi('workenv-create', {
          kind,
          severity,
          occurredOn,
          location,
          title,
          description,
          immediateAction: immediate,
          anonymous
        }),
      anonymous
        ? 'Rapporten är inlämnad anonymt. Den går inte att koppla till dig, så du kan inte följa den här.'
        : 'Rapporten är inlämnad. Du får en notis när den hanteras.'
    );
    if (ok) {
      setTitle('');
      setDescription('');
      setImmediate('');
      setLocation('');
      setAnonymous(false);
    }
  }

  async function saveHandling(e: React.FormEvent) {
    e.preventDefault();
    if (!handling || action.busy) return;
    const ok = await action.run(() => hrApi('workenv-handle', { ...handling }), 'Rapporten är uppdaterad.');
    if (ok) setHandling(null);
  }

  function startHandling(r: WorkEnvView) {
    setOpen(r.id);
    setHandling({
      id: r.id,
      status: r.status === 'reported' ? 'investigating' : r.status,
      investigation: r.investigation,
      actions: r.actions,
      responsible: r.responsible,
      dueDate: r.dueDate,
      authorityReported: r.authorityReported,
      authorityNote: r.authorityNote
    });
  }

  const shown = view.reports.filter((r) => filter === 'all' || r.status !== 'closed');
  const summary = view.summary;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-6">
        {summary && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat icon="inbox" tone="blue" value={summary.open} label="Öppna rapporter" />
            <Stat icon="clock" tone={summary.overdue > 0 ? 'orange' : 'green'} value={summary.overdue} label="Åtgärder över tiden" />
            <Stat icon="alert" tone="yellow" value={summary.byKind.tillbud + summary.byKind.olycka} label={`Tillbud och olyckor ${summary.year}`} />
            <Stat icon="eye" tone="purple" value={summary.byKind.risk + summary.byKind.forbattring} label={`Risker och förslag ${summary.year}`} />
          </div>
        )}

        {action.error && <Notice tone="orange">{action.error}</Notice>}
        {action.done && (
          <Notice tone="green" icon="check">
            {action.done}
          </Notice>
        )}

        <section>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
              {view.canHandle ? 'Rapporter' : 'Mina rapporter'}
            </h2>
            <div className="flex gap-1">
              <button type="button" className={`${BTN_GHOST} ${filter === 'open' ? 'bg-canvas-muted text-foreground' : ''}`} onClick={() => setFilter('open')}>
                Öppna
              </button>
              <button type="button" className={`${BTN_GHOST} ${filter === 'all' ? 'bg-canvas-muted text-foreground' : ''}`} onClick={() => setFilter('all')}>
                Alla
              </button>
            </div>
          </div>
          {shown.length === 0 ? (
            <EmptyState
              icon="helmet"
              title={filter === 'open' ? 'Inga öppna rapporter' : 'Inga rapporter'}
              text="Rapportera tillbud, olyckor, risker och förslag i formuläret. Det tar en minut och hjälper oss förebygga."
            />
          ) : (
            <ul className="space-y-3">
              {shown.map((r) => {
                const expanded = open === r.id;
                const editing = handling?.id === r.id;
                return (
                  <li key={r.id} className={`${CARD} p-4`}>
                    <button type="button" className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded}>
                      <IconTile icon={r.icon} tone={KIND_TONE[r.kind]} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-semibold text-foreground">{r.title}</span>
                          <StatusChip tone={statusTone(r.status)}>{r.statusLabel}</StatusChip>
                          <StatusChip tone={SEVERITY_TONE[r.severity]}>{r.severityLabel}</StatusChip>
                          {r.overdue && <StatusChip tone="orange">Åtgärd över tiden</StatusChip>}
                        </span>
                        <span className="mt-0.5 block text-[13px] text-foreground-muted">
                          {r.kindLabel} · {formatDateKey(r.occurredOn)}
                          {r.location ? ` · ${r.location}` : ''}
                          {view.canHandle ? ` · ${r.reporterName}` : ''}
                        </span>
                      </span>
                      <Icon name={expanded ? 'chevdown' : 'chevron'} size={14} className="mt-1 shrink-0 text-foreground-subtle" />
                    </button>

                    {expanded && (
                      <div className="mt-4 space-y-3 border-t border-default pt-4 text-[13px]">
                        <Field label="Vad hände">{r.description}</Field>
                        {r.immediateAction && <Field label="Det här gjordes direkt">{r.immediateAction}</Field>}
                        {r.investigation && <Field label="Utredning">{r.investigation}</Field>}
                        {r.actions && <Field label="Åtgärder">{r.actions}</Field>}
                        {(r.responsibleName || r.dueDate) && (
                          <Field label="Ansvarig">
                            {r.responsibleName || 'Inte utsedd'}
                            {r.dueDate ? ` · klart senast ${formatDateKey(r.dueDate)}` : ''}
                          </Field>
                        )}
                        {r.authorityReported && (
                          <Field label="Anmälan">Anmält till Arbetsmiljöverket eller Försäkringskassan{r.authorityNote ? ` — ${r.authorityNote}` : ''}</Field>
                        )}
                        {view.canHandle && r.authorityCheck && !r.authorityReported && (
                          <Notice tone="yellow">
                            <strong>Kontrollera om händelsen ska anmälas.</strong> Allvarliga olyckor och tillbud anmäls till
                            Arbetsmiljöverket utan dröjsmål, och arbetsskador till Försäkringskassan (anmalarbetsskada.se).
                          </Notice>
                        )}

                        {view.canHandle && !editing && (
                          <button type="button" className={BTN_SECONDARY} onClick={() => startHandling(r)}>
                            <Icon name="pencil" size={14} />
                            {r.status === 'reported' ? 'Börja hantera' : 'Uppdatera'}
                          </button>
                        )}

                        {editing && handling && (
                          <form onSubmit={saveHandling} className="space-y-3 rounded-xl bg-canvas-subtle p-4">
                            <div className="grid gap-3 sm:grid-cols-3">
                              <div>
                                <label className={LABEL} htmlFor={`we-status-${r.id}`}>
                                  Status
                                </label>
                                <select
                                  id={`we-status-${r.id}`}
                                  className={INPUT}
                                  value={handling.status}
                                  onChange={(e) => setHandling({ ...handling, status: e.target.value as WorkEnvStatus })}
                                >
                                  {WORK_ENV_STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                      {WORK_ENV_STATUS_LABELS[s]}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className={LABEL} htmlFor={`we-resp-${r.id}`}>
                                  Ansvarig för åtgärden
                                </label>
                                <select
                                  id={`we-resp-${r.id}`}
                                  className={INPUT}
                                  value={handling.responsible}
                                  onChange={(e) => setHandling({ ...handling, responsible: e.target.value })}
                                >
                                  <option value="">Ingen vald</option>
                                  {view.people.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className={LABEL} htmlFor={`we-due-${r.id}`}>
                                  Klart senast
                                </label>
                                <input
                                  id={`we-due-${r.id}`}
                                  type="date"
                                  className={INPUT}
                                  value={handling.dueDate}
                                  onChange={(e) => setHandling({ ...handling, dueDate: e.target.value })}
                                />
                              </div>
                            </div>
                            <div>
                              <label className={LABEL} htmlFor={`we-inv-${r.id}`}>
                                Utredning — vad låg bakom?
                              </label>
                              <textarea
                                id={`we-inv-${r.id}`}
                                className={`${INPUT} min-h-20`}
                                value={handling.investigation}
                                onChange={(e) => setHandling({ ...handling, investigation: e.target.value })}
                              />
                            </div>
                            <div>
                              <label className={LABEL} htmlFor={`we-act-${r.id}`}>
                                Åtgärder
                              </label>
                              <textarea
                                id={`we-act-${r.id}`}
                                className={`${INPUT} min-h-20`}
                                value={handling.actions}
                                onChange={(e) => setHandling({ ...handling, actions: e.target.value })}
                              />
                            </div>
                            <label className="flex items-start gap-2 text-[13px] text-foreground">
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={handling.authorityReported}
                                onChange={(e) => setHandling({ ...handling, authorityReported: e.target.checked })}
                              />
                              Anmält till Arbetsmiljöverket eller Försäkringskassan
                            </label>
                            {handling.authorityReported && (
                              <input
                                className={INPUT}
                                value={handling.authorityNote}
                                onChange={(e) => setHandling({ ...handling, authorityNote: e.target.value })}
                                placeholder="Datum och ärendenummer"
                                aria-label="Datum och ärendenummer för anmälan"
                              />
                            )}
                            <div className="flex flex-wrap gap-2">
                              <button type="submit" className={BTN_PRIMARY} disabled={action.busy}>
                                {action.busy ? 'Sparar…' : 'Spara'}
                              </button>
                              <button type="button" className={BTN_SECONDARY} onClick={() => setHandling(null)}>
                                Avbryt
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <aside className="min-w-0">
        <form onSubmit={submit} className={`${CARD} sticky top-4 space-y-4 p-5`}>
          <CardTitle icon="helmet" tone="orange" title="Rapportera" hint="Rapporten går till HR-ansvariga och ledningen." />
          <fieldset>
            <legend className={LABEL}>Vad gäller det?</legend>
            <div className="grid grid-cols-2 gap-2">
              {WORK_ENV_KINDS.map((k) => {
                const meta = WORK_ENV_KIND_META[k];
                const selected = kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKind(k)}
                    aria-pressed={selected}
                    title={meta.description}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-[13px] font-semibold transition focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila ${
                      selected ? 'border-brand bg-canvas-muted text-foreground' : 'border-default bg-surface text-foreground-muted hover:border-strong'
                    }`}
                  >
                    <IconTile icon={meta.icon} tone={KIND_TONE[k]} size="sm" />
                    {meta.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[12px] text-foreground-subtle">{WORK_ENV_KIND_META[kind].description}</p>
          </fieldset>
          <div>
            <label className={LABEL} htmlFor="we-title">
              Kort rubrik
            </label>
            <input id="we-title" className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required />
          </div>
          <div>
            <label className={LABEL} htmlFor="we-desc">
              Vad hände?
            </label>
            <textarea
              id="we-desc"
              className={`${INPUT} min-h-28`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Beskriv händelsen eller risken. Skriv inte diagnoser eller andra uppgifter om hälsa."
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL} htmlFor="we-date">
                När
              </label>
              <input id="we-date" type="date" className={INPUT} value={occurredOn} max={view.today} onChange={(e) => setOccurredOn(e.target.value)} required />
            </div>
            <div>
              <label className={LABEL} htmlFor="we-sev">
                Hur allvarligt
              </label>
              <select id="we-sev" className={INPUT} value={severity} onChange={(e) => setSeverity(e.target.value as WorkEnvSeverity)}>
                {WORK_ENV_SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {WORK_ENV_SEVERITY_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={LABEL} htmlFor="we-loc">
              Var (valfritt)
            </label>
            <input id="we-loc" className={INPUT} value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} />
          </div>
          <div>
            <label className={LABEL} htmlFor="we-imm">
              Gjordes något direkt? (valfritt)
            </label>
            <input id="we-imm" className={INPUT} value={immediate} onChange={(e) => setImmediate(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-[13px] text-foreground">
            <input type="checkbox" className="mt-0.5" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
            <span>
              Lämna in anonymt
              <span className="block text-[12px] text-foreground-subtle">Ditt namn sparas inte. Du kan då inte följa rapporten.</span>
            </span>
          </label>
          <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={action.busy}>
            <Icon name="send" size={16} />
            {action.busy ? 'Skickar…' : 'Skicka rapport'}
          </button>
          <p className="text-[12px] leading-snug text-foreground-subtle">Vid akut fara: ring 112 och säkra platsen först.</p>
        </form>
      </aside>
    </div>
  );
}

function Stat({ icon, tone, value, label }: { icon: string; tone: HrTone; value: number; label: string }) {
  return (
    <div className={`${CARD} flex items-center gap-3 p-4`}>
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0">
        <p className="font-heading text-2xl font-semibold tabular-nums text-foreground">{value}</p>
        <p className="text-[12px] leading-tight text-foreground-muted">{label}</p>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">{label}</p>
      <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-foreground">{children}</p>
    </div>
  );
}
