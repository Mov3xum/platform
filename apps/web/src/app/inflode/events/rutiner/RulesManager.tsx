'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  EVENT_RULE_ACTIONS,
  EVENT_RULE_ACTION_LABELS,
  EVENT_RULE_ANCHORS,
  EVENT_RULE_ANCHOR_LABELS,
  EVENT_RULE_CONDITIONS,
  EVENT_RULE_CONDITION_LABELS,
  EVENT_RULE_REPEATS,
  EVENT_RULE_REPEAT_LABELS,
  EVENT_RULE_TASK_KINDS,
  EVENT_TYPES,
  EVENT_TYPE_LABEL,
  type EventRule
} from '@platform/shared';
import { deleteEventRuleAction, saveEventRuleAction, type EventRuleFormInput } from '@/lib/actions/event-rules';
import { Icon } from '@/components/proto';
import { Notice, btnGhost, btnPrimary, inputClass, labelClass } from '@/app/upphandlingar/ui';

const TASK_KIND_LABELS: Record<string, string> = { followup: 'Uppföljning', meeting: 'Möte', admin: 'Administration', email: 'E-post', call: 'Samtal', prep: 'Förberedelse', other: 'Övrigt' };

const EMPTY: EventRuleFormInput = { name: '', event_type: null, anchor: 'event_start', offset_days: -7, repeat: 'once', condition: 'always', action: 'none', task_title: '', task_kind: 'prep', active: true };

function offsetLabel(r: EventRule): string {
  const n = Math.abs(r.offset_days);
  const unit = n === 1 ? 'dag' : 'dagar';
  if (r.offset_days === 0) return `samma dag som ${EVENT_RULE_ANCHOR_LABELS[r.anchor].toLowerCase()}`;
  return `${n} ${unit} ${r.offset_days < 0 ? 'före' : 'efter'} ${EVENT_RULE_ANCHOR_LABELS[r.anchor].toLowerCase()}`;
}

/** Eventrutinerna (§ 73) — tenant-breda eller per eventtyp. Ledningen sparar. */
export function RulesManager({ rules, canManage }: { rules: EventRule[]; canManage: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<(EventRuleFormInput & { id: string | null }) | null>(null);
  const [feedback, setFeedback] = useState<{ error?: string; notice?: string }>({});
  const [pending, startTransition] = useTransition();
  const sorted = [...rules].sort((a, b) => a.offset_days - b.offset_days || a.name.localeCompare(b.name, 'sv'));
  const groups = [
    { label: 'Gäller alla event', key: null as string | null, items: sorted.filter((r) => !r.event_type) },
    ...EVENT_TYPES.map((t) => ({ label: `Bara: ${EVENT_TYPE_LABEL[t]}`, key: t as string | null, items: sorted.filter((r) => r.event_type === t) })).filter((g) => g.items.length > 0)
  ];

  return (
    <div className="space-y-5">
      {feedback.error && <Notice kind="error">{feedback.error}</Notice>}
      {feedback.notice && <Notice kind="notice">{feedback.notice}</Notice>}
      {groups.map((g) => (
        <section key={g.key ?? 'global'} className="rounded-3xl border border-default bg-surface p-5">
          <div className="mb-3 flex items-center gap-3">
            <h2 className="text-base font-semibold text-foreground">{g.label}</h2>
            <span className="flex-1" />
            {canManage && (
              <button type="button" className={btnGhost} onClick={() => setEditing({ ...EMPTY, id: null, event_type: g.key })}>
                <Icon name="plus" size={12} /> Nytt steg
              </button>
            )}
          </div>
          {g.items.length === 0 ? (
            <p className="text-sm text-foreground-subtle">Inga steg.</p>
          ) : (
            <ol className="divide-y divide-default">
              {g.items.map((r) => (
                <li key={r.id} className={`flex flex-wrap items-start gap-3 py-3 text-sm ${r.active ? '' : 'opacity-60'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-foreground">
                      {r.name}
                      {!r.active && <span className="ml-2 text-xs text-foreground-subtle">(inaktiv)</span>}
                    </div>
                    <div className="text-xs text-foreground-muted">
                      {offsetLabel(r)} · {EVENT_RULE_REPEAT_LABELS[r.repeat].toLowerCase()} · {EVENT_RULE_CONDITION_LABELS[r.condition].toLowerCase()}
                    </div>
                    <div className="mt-1 text-xs text-foreground-subtle">
                      → {TASK_KIND_LABELS[r.task_kind] ?? r.task_kind}: &quot;{r.task_title}&quot;
                      {r.action !== 'none' && <> · knapp: {EVENT_RULE_ACTION_LABELS[r.action].toLowerCase()}</>}
                    </div>
                  </div>
                  {canManage && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={btnGhost}
                        aria-label={`Redigera ${r.name}`}
                        onClick={() =>
                          setEditing({
                            id: r.id,
                            name: r.name,
                            event_type: r.event_type ?? null,
                            anchor: r.anchor,
                            offset_days: r.offset_days,
                            repeat: r.repeat,
                            condition: r.condition,
                            action: r.action,
                            task_title: r.task_title,
                            task_kind: r.task_kind,
                            active: r.active
                          })
                        }
                      >
                        <Icon name="pencil" size={12} />
                      </button>
                      <button
                        type="button"
                        className={btnGhost}
                        aria-label={`Ta bort ${r.name}`}
                        disabled={pending}
                        onClick={() => {
                          if (!confirm(`Ta bort steget "${r.name}"? Öppna kort för steget stängs vid nästa uppdatering av checklistan.`)) return;
                          startTransition(async () => {
                            const res = await deleteEventRuleAction(r.id);
                            setFeedback({ error: res.error, notice: res.notice });
                            router.refresh();
                          });
                        }}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
      {editing && (
        <RuleForm
          value={editing}
          pending={pending}
          onCancel={() => setEditing(null)}
          onSubmit={(v) =>
            startTransition(async () => {
              const res = await saveEventRuleAction(editing.id, v);
              setFeedback({ error: res.error, notice: res.notice });
              if (res.ok) {
                setEditing(null);
                router.refresh();
              }
            })
          }
        />
      )}
    </div>
  );
}

function RuleForm({ value, pending, onCancel, onSubmit }: { value: EventRuleFormInput & { id: string | null }; pending: boolean; onCancel: () => void; onSubmit: (v: EventRuleFormInput) => void }) {
  const uid = useId();
  const [v, setV] = useState<EventRuleFormInput>(value);
  const set = <K extends keyof EventRuleFormInput>(k: K, val: EventRuleFormInput[K]) => setV((s) => ({ ...s, [k]: val }));
  return (
    <form
      className="space-y-3 rounded-3xl border border-default bg-canvas-subtle p-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(v);
      }}
    >
      <h3 className="text-sm font-semibold text-foreground">{value.id ? 'Redigera steg' : 'Nytt steg'}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor={`${uid}-n`} className={labelClass}>Namn på steget</label>
          <input id={`${uid}-n`} className={inputClass} value={String(v.name ?? '')} onChange={(e) => set('name', e.target.value)} required />
        </div>
        <div>
          <label className={labelClass}>Gäller</label>
          <select className={inputClass} value={String(v.event_type ?? '')} onChange={(e) => set('event_type', e.target.value || null)}>
            <option value="">Alla eventtyper</option>
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Räknas från</label>
          <select className={inputClass} value={String(v.anchor)} onChange={(e) => set('anchor', e.target.value)}>
            {EVENT_RULE_ANCHORS.map((a) => (
              <option key={a} value={a}>{EVENT_RULE_ANCHOR_LABELS[a]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Dagar (minus = före)</label>
          <input className={inputClass} inputMode="numeric" value={String(v.offset_days ?? 0)} onChange={(e) => set('offset_days', Number(e.target.value))} />
        </div>
        <div>
          <label className={labelClass}>Upprepning</label>
          <select className={inputClass} value={String(v.repeat)} onChange={(e) => set('repeat', e.target.value)}>
            {EVENT_RULE_REPEATS.map((r) => (
              <option key={r} value={r}>{EVENT_RULE_REPEAT_LABELS[r]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Stängs av sig självt när</label>
          <select className={inputClass} value={String(v.condition)} onChange={(e) => set('condition', e.target.value)}>
            {EVENT_RULE_CONDITIONS.map((c) => (
              <option key={c} value={c}>{EVENT_RULE_CONDITION_LABELS[c]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Knapp på steget</label>
          <select className={inputClass} value={String(v.action)} onChange={(e) => set('action', e.target.value)}>
            {EVENT_RULE_ACTIONS.map((a) => (
              <option key={a} value={a}>{EVENT_RULE_ACTION_LABELS[a]}</option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass}>Uppgiftstitel — {'{{event}}'}, {'{{date}}'}, {'{{type}}'}</label>
          <input className={inputClass} value={String(v.task_title ?? '')} onChange={(e) => set('task_title', e.target.value)} required />
        </div>
        <div>
          <label className={labelClass}>Uppgiftstyp</label>
          <select className={inputClass} value={String(v.task_kind)} onChange={(e) => set('task_kind', e.target.value)}>
            {EVENT_RULE_TASK_KINDS.map((k) => (
              <option key={k} value={k}>{TASK_KIND_LABELS[k] ?? k}</option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 pt-6 text-sm text-foreground"><input type="checkbox" checked={Boolean(v.active)} onChange={(e) => set('active', e.target.checked)} /> Aktiv</label>
      </div>
      <div className="flex gap-2">
        <button type="submit" className={btnPrimary} disabled={pending}>Spara</button>
        <button type="button" className={btnGhost} onClick={onCancel}>Avbryt</button>
      </div>
    </form>
  );
}
