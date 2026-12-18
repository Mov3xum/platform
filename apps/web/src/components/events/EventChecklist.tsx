'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Icon } from '@/components/proto';
import { useCampaignLauncher } from '@/components/invitations/InviteLauncher';
import { actionErrorMessage } from '@/lib/action-error';
import { updateTaskStatusAction } from '@/lib/actions/tasks';
import { syncEventChecklistAction } from '@/lib/actions/event-rules';
import { EVENT_ACTION_CAMPAIGN, EVENT_RULE_ACTION_BUTTON, eventStepDueLabel, type EventChecklistStep, type EventRuleAction } from '@platform/shared';

/**
 * Eventchecklistan på eventsidan (CLAUDE.md § 73): kommunikationsstegen i
 * tidsordning med läge (klart / i dag / försenat / kommande) och knappen som
 * gör steget — skapa utskick (öppnar editorn), skriva i chatten med rätt
 * agent, koppla utvärdering, öppna incheckningen, markera utfall. Steg som
 * plattformen inte kan se stängs med "Markera klar" (kortet i Mina
 * uppgifter). Inget skickas härifrån.
 */

export type EventStepHrefMap = Partial<Record<EventRuleAction, string>>;

const STATE_LABEL: Record<EventChecklistStep['state'], string> = {
  done: 'Klart',
  late: 'Försenat',
  today: 'I dag',
  upcoming: 'Kommande'
};

function stateTone(state: EventChecklistStep['state']): string {
  switch (state) {
    case 'done':
      return 'border-default bg-canvas-subtle text-foreground-subtle';
    case 'late':
      return 'border-movexum-orange/40 bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/25 dark:text-movexum-pastell-orange';
    case 'today':
      return 'border-brand bg-brand text-brand-foreground';
    default:
      return 'border-default bg-surface text-foreground';
  }
}

function fmtDate(key: string): string {
  const [y, m, d] = key.split('-');
  return y && m && d ? `${Number(d)}/${Number(m)}` : key;
}

export function EventChecklist({
  eventId,
  steps,
  hrefs,
  canEdit,
  error,
  rulesMissing,
  rulesHref
}: {
  eventId: string;
  steps: EventChecklistStep[];
  hrefs: EventStepHrefMap;
  canEdit: boolean;
  error?: string;
  rulesMissing: boolean;
  rulesHref: string;
}) {
  const router = useRouter();
  const { launch, busy: launching, error: launchError } = useCampaignLauncher(eventId);
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ error?: string; notice?: string }>({});
  const [showDone, setShowDone] = useState(false);

  const done = steps.filter((s) => s.state === 'done').length;
  const open = steps.filter((s) => s.state !== 'done');
  const late = open.filter((s) => s.state === 'late').length;
  const visible = showDone ? steps : open;

  const toggle = (step: EventChecklistStep) => {
    if (!step.taskId) return;
    const target = step.state === 'done' ? 'todo' : 'done';
    start(async () => {
      try {
        const res = await updateTaskStatusAction(step.taskId!, target);
        setNotice(res.ok ? {} : { error: res.error });
        router.refresh();
      } catch (err) {
        setNotice({ error: actionErrorMessage(err, 'Kunde inte ändra steget.') });
      }
    });
  };

  const sync = () =>
    start(async () => {
      try {
        const res = await syncEventChecklistAction(eventId);
        setNotice({ error: res.error, notice: res.notice });
        router.refresh();
      } catch (err) {
        setNotice({ error: actionErrorMessage(err, 'Kunde inte uppdatera checklistan.') });
      }
    });

  const actionButton = (step: EventChecklistStep) => {
    if (step.state === 'done' || step.action === 'none' || !canEdit) return null;
    const label = EVENT_RULE_ACTION_BUTTON[step.action];
    const campaign = EVENT_ACTION_CAMPAIGN[step.action];
    if (campaign) {
      return (
        <button
          type="button"
          className="mx-btn mx-sm mx-primary"
          disabled={launching || pending}
          onClick={() => launch(campaign.templateKey, campaign.eventGroup)}
          title="Skapar ett utskick i Kampanjer med eventets deltagarlista — du granskar och skickar där."
        >
          <Icon name="send" size={12} /> {label}
        </button>
      );
    }
    const href = hrefs[step.action];
    if (!href) return null;
    const external = step.action === 'program' || step.action === 'post';
    return (
      <Link href={href} className="mx-btn mx-sm mx-primary" title={external ? 'Öppnar chatten med rätt agent och eventet förifyllt' : undefined}>
        <Icon name={external ? 'chat' : 'arrow'} size={12} /> {label}
      </Link>
    );
  };

  return (
    <section className="rounded-2xl border border-default bg-surface" aria-label="Kommunikation kring eventet">
      <div className="flex flex-wrap items-center gap-3 border-b border-default px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">Kommunikation</div>
          <div className="text-[13px] text-foreground-muted">
            {steps.length === 0
              ? 'Inga steg ännu.'
              : `${done} av ${steps.length} steg klara${late > 0 ? ` · ${late} försenat` : ''}`}
          </div>
        </div>
        {steps.length > 0 && (
          <div className="flex h-1.5 w-28 overflow-hidden rounded-full bg-canvas-muted" aria-hidden>
            <div className="h-full bg-brand" style={{ width: `${steps.length ? Math.round((done / steps.length) * 100) : 0}%` }} />
          </div>
        )}
        {canEdit && (
          <button type="button" className="mx-btn mx-sm" disabled={pending} onClick={sync} title="Räknar om stegen mot utskick, enkäter och utfall">
            <Icon name="redo" size={12} /> Uppdatera
          </button>
        )}
        <Link href={rulesHref} className="mx-btn mx-sm" title="Vilka steg varje event får och när">
          Rutiner
        </Link>
      </div>

      {(error || notice.error || launchError) && (
        <div className="mx-t-13 px-4 py-2" style={{ color: 'var(--movexum-morkorange)' }} role="alert">
          {error || notice.error || launchError}
        </div>
      )}
      {notice.notice && (
        <div className="mx-t-13 px-4 py-2 text-foreground-muted" role="status">
          {notice.notice}
        </div>
      )}
      {rulesMissing && (
        <div className="mx-t-13 px-4 py-3 text-foreground-muted">
          Organisationen har inga eventrutiner ännu. <Link href={rulesHref} className="underline">Lägg upp stegen under Rutiner</Link> så får varje event sin checklista.
        </div>
      )}

      {visible.length === 0 && steps.length > 0 && (
        <div className="mx-t-13 px-4 py-4 text-foreground-muted">Allt är klart. Snyggt jobbat.</div>
      )}

      <ol className="divide-y divide-default">
        {visible.map((step) => (
          <li key={step.key} className="flex flex-wrap items-start gap-3 px-4 py-3">
            <button
              type="button"
              aria-label={step.state === 'done' ? 'Öppna steget igen' : 'Markera klart'}
              disabled={!canEdit || !step.taskId || pending}
              onClick={() => toggle(step)}
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                step.state === 'done' ? 'border-brand bg-brand text-brand-foreground' : 'border-strong bg-surface text-transparent hover:text-foreground-subtle'
              } disabled:cursor-default disabled:opacity-60`}
              title={!step.taskId ? 'Steget får ett kort i Mina uppgifter när checklistan uppdaterats' : step.state === 'done' ? 'Öppna igen' : 'Markera klart'}
            >
              <Icon name="check" size={11} />
            </button>
            <div className="min-w-0 flex-1">
              <div className={`text-[13px] font-medium ${step.state === 'done' ? 'text-foreground-subtle line-through' : 'text-foreground'}`}>{step.ruleName}</div>
              <div className="text-[12px] text-foreground-muted">{step.title}</div>
              {step.autoNote && <div className="mt-0.5 text-[11px] text-foreground-subtle">{step.autoNote}</div>}
              {step.state === 'done' && step.autoClosed && (
                <div className="mt-0.5 text-[11px] text-foreground-subtle">Klart av sig självt — plattformen såg att det var gjort.</div>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${stateTone(step.state)}`} title={step.dueDate}>
                {STATE_LABEL[step.state]} · {fmtDate(step.dueDate)}
                {step.state !== 'done' && step.state !== 'today' ? ` · ${eventStepDueLabel(step)}` : ''}
              </span>
              {actionButton(step)}
            </div>
          </li>
        ))}
      </ol>

      {done > 0 && (
        <div className="border-t border-default px-4 py-2">
          <button type="button" className="text-[12px] text-foreground-subtle underline" onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'Dölj klara steg' : `Visa ${done} klara steg`}
          </button>
        </div>
      )}
    </section>
  );
}
