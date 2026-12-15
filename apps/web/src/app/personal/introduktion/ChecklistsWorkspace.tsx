'use client';

import { useState } from 'react';
import {
  HR_CHECKLIST_KIND_LABELS,
  HR_CHECKLIST_MAX_ITEMS,
  HR_CHECKLIST_OWNERS,
  HR_CHECKLIST_OWNER_LABELS,
  formatDateKey,
  type HrChecklistKind,
  type HrChecklistOwner,
  type HrChecklistTemplate
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import {
  BTN_DANGER,
  BTN_GHOST,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  CardTitle,
  EmptyState,
  INPUT,
  LABEL,
  Notice,
  PersonBadge,
  Ring,
  StatusChip,
  type ChipTone
} from '@/components/hr/ui';
import { useHrAction } from '@/components/hr/useHrAction';
import { hrApi } from '@/lib/hr/client';
import type { ChecklistRunView, ChecklistsView } from '@/lib/hr/flow-views.server';

const OWNER_TONE: Record<HrChecklistOwner, ChipTone> = { employee: 'blue', manager: 'purple', hr: 'green' };

interface DraftItem {
  id: string;
  title: string;
  description: string;
  owner: HrChecklistOwner;
  dueDays: string;
}

interface TemplateDraft {
  id: string;
  kind: HrChecklistKind;
  title: string;
  description: string;
  active: boolean;
  items: DraftItem[];
}

function toDraft(t: HrChecklistTemplate): TemplateDraft {
  return {
    id: t.id,
    kind: t.kind,
    title: t.title,
    description: t.description,
    active: t.active,
    items: t.items.map((i) => ({
      id: i.id,
      title: i.title,
      description: i.description,
      owner: i.owner,
      dueDays: i.dueDays === null ? '' : String(i.dueDays)
    }))
  };
}

export function ChecklistsWorkspace({ view }: { view: ChecklistsView }) {
  const isHr = view.access.isHr;
  const canStart = view.people.length > 0 && view.templates.some((t) => t.active);
  const action = useHrAction();
  const [person, setPerson] = useState('');
  const [template, setTemplate] = useState(view.templates.find((t) => t.active)?.id ?? '');
  const [anchor, setAnchor] = useState(view.today);
  const [showDone, setShowDone] = useState(false);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);

  const active = view.runs.filter((r) => r.status === 'active');
  const completed = view.runs.filter((r) => r.status === 'completed');
  const selectedTemplate = view.templates.find((t) => t.id === template);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (action.busy) return;
    const ok = await action.run(
      () => hrApi('checklist-start', { user: person, template, anchorDate: anchor }),
      'Checklistan är startad. Personen och chefen har fått en notis.'
    );
    if (ok) setPerson('');
  }

  async function tick(run: ChecklistRunView, item: string, done: boolean) {
    await action.run(() => hrApi('checklist-tick', { run: run.id, item, done }));
  }

  async function remove(run: ChecklistRunView) {
    if (!window.confirm(`Ta bort checklistan för ${run.userName}?`)) return;
    await action.run(() => hrApi('checklist-delete', { id: run.id }));
  }

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || action.busy) return;
    const ok = await action.run(
      () =>
        hrApi('checklist-template-save', {
          id: draft.id || undefined,
          kind: draft.kind,
          title: draft.title,
          description: draft.description,
          active: draft.active,
          items: draft.items.map((i) => ({ ...i, dueDays: i.dueDays.trim() === '' ? null : Number(i.dueDays) }))
        }),
      'Mallen är sparad. Den gäller checklistor som startas från nu.'
    );
    if (ok) setDraft(null);
  }

  function patchItem(index: number, patch: Partial<DraftItem>) {
    if (!draft) return;
    setDraft({ ...draft, items: draft.items.map((it, i) => (i === index ? { ...it, ...patch } : it)) });
  }

  function renderRun(run: ChecklistRunView) {
    return (
      <li key={run.id} className={`${CARD} p-5`}>
        <div className="flex flex-wrap items-center gap-4">
          <Ring value={run.done} max={Math.max(run.total, 1)} tone={run.kind === 'onboarding' ? 'green' : 'orange'} size={76}>
            <span className="font-heading text-base font-semibold tabular-nums text-foreground">{run.pct}%</span>
          </Ring>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="text-[15px] font-semibold text-foreground">{run.title}</h3>
              <StatusChip tone={run.kind === 'onboarding' ? 'green' : 'orange'}>{run.kindLabel}</StatusChip>
              {run.status === 'completed' && <StatusChip tone="green">Klar</StatusChip>}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-foreground-muted">
              <PersonBadge name={run.userName} size={22} />
              {run.mine ? 'Din checklista' : run.userName}
              {run.anchorDate && (
                <span>
                  · {run.kind === 'onboarding' ? 'första dag' : 'sista dag'} {formatDateKey(run.anchorDate)}
                </span>
              )}
              <span>
                · {run.done} av {run.total} klara
              </span>
            </p>
          </div>
          {isHr && (
            <button type="button" className={BTN_DANGER} onClick={() => void remove(run)}>
              Ta bort
            </button>
          )}
        </div>
        <ul className="mt-4 divide-y divide-default border-t border-default">
          {run.items.map((item) => (
            <li key={item.id} className="flex items-start gap-3 py-3">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 shrink-0"
                checked={item.done}
                disabled={!item.canTick || action.busy}
                onChange={(e) => void tick(run, item.id, e.target.checked)}
                aria-label={item.title}
              />
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${item.done ? 'text-foreground-subtle line-through' : 'font-semibold text-foreground'}`}>
                  {item.title}
                </p>
                {item.description && <p className="mt-0.5 text-[13px] text-foreground-muted">{item.description}</p>}
                {item.done && item.doneByName && (
                  <p className="mt-0.5 text-[12px] text-foreground-subtle">Avbockad av {item.doneByName}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <StatusChip tone={OWNER_TONE[item.owner]}>{HR_CHECKLIST_OWNER_LABELS[item.owner]}</StatusChip>
                {item.due && !item.done && (
                  <span className={`text-[12px] ${item.overdue ? 'font-semibold text-movexum-morkorange dark:text-movexum-orange' : 'text-foreground-subtle'}`}>
                    {item.overdue ? 'Skulle vara klar ' : 'Senast '}
                    {formatDateKey(item.due, { year: false })}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </li>
    );
  }

  return (
    <div className={`grid gap-6 ${canStart || isHr ? 'xl:grid-cols-[minmax(0,1fr)_420px]' : ''}`}>
      <div className="min-w-0 space-y-6">
        {action.error && <Notice tone="orange">{action.error}</Notice>}
        {action.done && (
          <Notice tone="green" icon="check">
            {action.done}
          </Notice>
        )}

        <section>
          <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Pågår</h2>
          {active.length === 0 ? (
            <EmptyState
              icon="clipboard"
              title="Ingen checklista pågår"
              text={
                canStart
                  ? 'Starta en checklista när någon börjar eller slutar. Varje punkt har en ansvarig.'
                  : 'När du börjar en ny roll eller slutar visas din checklista här.'
              }
            />
          ) : (
            <ul className="space-y-4">{active.map(renderRun)}</ul>
          )}
        </section>

        {completed.length > 0 && (
          <section>
            <button type="button" className={BTN_GHOST} onClick={() => setShowDone(!showDone)}>
              <Icon name={showDone ? 'chevdown' : 'chevron'} size={13} />
              {completed.length} {completed.length === 1 ? 'klar checklista' : 'klara checklistor'}
            </button>
            {showDone && <ul className="mt-3 space-y-4">{completed.map(renderRun)}</ul>}
          </section>
        )}

        {draft && (
          <form onSubmit={saveTemplate} className={`${CARD} space-y-4 p-5`}>
            <CardTitle icon="pencil" tone="green" title={draft.id ? 'Ändra mall' : 'Ny mall'} hint="Ändringen gäller checklistor som startas efter att mallen sparats." />
            <div className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
              <div>
                <label className={LABEL} htmlFor="tpl-kind">
                  Gäller
                </label>
                <select
                  id="tpl-kind"
                  className={INPUT}
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value as HrChecklistKind })}
                >
                  <option value="onboarding">{HR_CHECKLIST_KIND_LABELS.onboarding}</option>
                  <option value="offboarding">{HR_CHECKLIST_KIND_LABELS.offboarding}</option>
                </select>
              </div>
              <div>
                <label className={LABEL} htmlFor="tpl-title">
                  Namn
                </label>
                <input id="tpl-title" className={INPUT} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required />
              </div>
            </div>
            <ul className="space-y-3">
              {draft.items.map((item, index) => (
                <li key={item.id} className="grid gap-2 rounded-xl bg-canvas-subtle p-3 sm:grid-cols-[minmax(0,1fr)_150px_110px_auto]">
                  <div className="space-y-2">
                    <input
                      className={INPUT}
                      value={item.title}
                      onChange={(e) => patchItem(index, { title: e.target.value })}
                      placeholder="Vad ska göras?"
                      aria-label={`Punkt ${index + 1}`}
                      required
                    />
                    <input
                      className={INPUT}
                      value={item.description}
                      onChange={(e) => patchItem(index, { description: e.target.value })}
                      placeholder="Förklaring (valfritt)"
                      aria-label={`Förklaring till punkt ${index + 1}`}
                    />
                  </div>
                  <select
                    className={INPUT}
                    value={item.owner}
                    onChange={(e) => patchItem(index, { owner: e.target.value as HrChecklistOwner })}
                    aria-label="Vem gör det"
                  >
                    {HR_CHECKLIST_OWNERS.map((o) => (
                      <option key={o} value={o}>
                        {HR_CHECKLIST_OWNER_LABELS[o]}
                      </option>
                    ))}
                  </select>
                  <input
                    className={INPUT}
                    inputMode="numeric"
                    value={item.dueDays}
                    onChange={(e) => patchItem(index, { dueDays: e.target.value })}
                    placeholder="Dag ±"
                    title="Antal dagar från första dagen (introduktion) eller sista dagen (avslut). Minus betyder före."
                    aria-label="Dagar från startdagen"
                  />
                  <button
                    type="button"
                    className={BTN_DANGER}
                    onClick={() => setDraft({ ...draft, items: draft.items.filter((_, i) => i !== index) })}
                    aria-label={`Ta bort punkt ${index + 1}`}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-[12px] text-foreground-subtle">
              Kolumnen Dag anger när punkten ska vara klar, räknat från första dagen (introduktion) eller sista dagen (avslut).
              -3 betyder tre dagar före.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={draft.items.length >= HR_CHECKLIST_MAX_ITEMS}
                onClick={() =>
                  setDraft({
                    ...draft,
                    items: [...draft.items, { id: `n${Date.now().toString(36)}`, title: '', description: '', owner: 'hr', dueDays: '' }]
                  })
                }
              >
                <Icon name="plus" size={14} />
                Lägg till punkt
              </button>
              <label className="ml-2 inline-flex items-center gap-2 text-[13px] text-foreground">
                <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
                Mallen kan användas
              </label>
              <span className="ml-auto flex gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => setDraft(null)}>
                  Avbryt
                </button>
                <button type="submit" className={BTN_PRIMARY} disabled={action.busy}>
                  {action.busy ? 'Sparar…' : 'Spara mall'}
                </button>
              </span>
            </div>
          </form>
        )}
      </div>

      {(canStart || isHr) && (
        <aside className="min-w-0 space-y-6">
          {canStart && (
            <form onSubmit={start} className={`${CARD} space-y-4 p-5`}>
              <CardTitle icon="clipboard" tone="green" title="Starta checklista" hint="Punkterna kopieras från mallen. Personen och chefen får en notis." />
              <div>
                <label className={LABEL} htmlFor="run-person">
                  Vem gäller det?
                </label>
                <select id="run-person" className={INPUT} value={person} onChange={(e) => setPerson(e.target.value)} required>
                  <option value="">Välj person</option>
                  {view.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL} htmlFor="run-template">
                  Checklista
                </label>
                <select id="run-template" className={INPUT} value={template} onChange={(e) => setTemplate(e.target.value)} required>
                  {view.templates
                    .filter((t) => t.active)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {HR_CHECKLIST_KIND_LABELS[t.kind]}: {t.title}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={LABEL} htmlFor="run-anchor">
                  {selectedTemplate?.kind === 'offboarding' ? 'Sista arbetsdag' : 'Första arbetsdag'}
                </label>
                <input id="run-anchor" type="date" className={INPUT} value={anchor} onChange={(e) => setAnchor(e.target.value)} required />
              </div>
              <button type="submit" className={`${BTN_PRIMARY} w-full`} disabled={action.busy}>
                {action.busy ? 'Startar…' : 'Starta'}
              </button>
            </form>
          )}

          {isHr && (
            <section className={`${CARD} p-5`}>
              <CardTitle icon="gear" tone="ink" title="Mallar" hint="Movexums förslag. Ändra dem så att de stämmer med hur ni gör." />
              <ul className="mt-4 space-y-2">
                {view.templates.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 rounded-xl bg-canvas-subtle px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">{t.title}</p>
                      <p className="text-[12px] text-foreground-muted">
                        {HR_CHECKLIST_KIND_LABELS[t.kind]} · {t.items.length} punkter{t.active ? '' : ' · används inte'}
                      </p>
                    </div>
                    <button type="button" className={BTN_GHOST} onClick={() => setDraft(toDraft(t))}>
                      <Icon name="pencil" size={13} />
                      Ändra
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className={`${BTN_SECONDARY} mt-4 w-full`}
                onClick={() => setDraft({ id: '', kind: 'onboarding', title: '', description: '', active: true, items: [] })}
              >
                <Icon name="plus" size={14} />
                Ny mall
              </button>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}
