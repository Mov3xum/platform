'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { stockholmDateKey } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import type { AgendaItem, BoardStatus, WorkItem } from '@/lib/overview/status';
import {
  PLAN_SLOT_OPTIONS,
  buildWorkPlan,
  planDayLabel,
  planDurationLabel,
  planTimeLabel,
  type PlanBlock,
  type PlanDay,
  type PlanListed,
  type PlanMeeting,
  type PlanTone
} from '@/lib/overview/plan';
import { workItemHref } from './WorkItemCard';

const TONE_CLASS: Record<PlanTone, string> = {
  overdue: 'bg-movexum-pastell-orange text-movexum-morkorange',
  today: 'bg-movexum-pastell-gul text-movexum-morkgul',
  started: 'bg-brand/10 text-brand',
  soon: 'bg-canvas-muted text-foreground-muted',
  normal: 'bg-canvas-muted text-foreground-subtle'
};

const FOCUS_RING =
  'outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila';

function Title({ item, className }: { item: WorkItem; className: string }) {
  const href = workItemHref(item);
  return href ? (
    <Link href={href} className={`${className} hover:underline`}>
      {item.title}
    </Link>
  ) : (
    <span className={className}>{item.title}</span>
  );
}

function BlockActions({
  item,
  editable,
  pending,
  onMove
}: {
  item: WorkItem;
  editable: boolean;
  pending: boolean;
  onMove: (item: WorkItem, status: BoardStatus) => void;
}) {
  if (!editable || !item.canEdit) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {item.status === 'todo' && (
        <button
          type="button"
          disabled={pending}
          onClick={() => onMove(item, 'in_progress')}
          className={`rounded-md border border-default px-1.5 py-0.5 text-[10.5px] text-foreground-muted transition hover:border-brand/50 hover:text-foreground disabled:opacity-50 ${FOCUS_RING}`}
        >
          Börja
        </button>
      )}
      <button
        type="button"
        disabled={pending}
        onClick={() => onMove(item, 'done')}
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-foreground-subtle transition hover:bg-movexum-pastell-gron hover:text-movexum-morkgron disabled:opacity-50 ${FOCUS_RING}`}
      >
        <Icon name="check" size={11} /> Klar
      </button>
    </div>
  );
}

function TaskRow({
  block,
  editable,
  pending,
  onMove
}: {
  block: PlanBlock;
  editable: boolean;
  pending: boolean;
  onMove: (item: WorkItem, status: BoardStatus) => void;
}) {
  return (
    <li
      className={`flex gap-2.5 rounded-xl border bg-surface p-2.5 ${
        block.tone === 'overdue' || block.late ? 'border-movexum-orange/50' : 'border-default'
      }`}
    >
      <div className="w-[38px] shrink-0 pt-0.5 font-mono text-[10.5px] leading-tight tabular-nums text-foreground-subtle">
        <div className="text-foreground-muted">{planTimeLabel(block.start)}</div>
        <div>{planTimeLabel(block.end)}</div>
      </div>
      <div className="min-w-0 flex-1">
        <Title
          item={block.item}
          className="line-clamp-2 block text-[12.5px] font-medium leading-snug text-foreground"
        />
        <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px]">
          <span className={`rounded px-1.5 py-0.5 ${TONE_CLASS[block.tone]}`}>{block.reason}</span>
          {block.late && (
            <span className="rounded bg-movexum-pastell-orange px-1.5 py-0.5 text-movexum-morkorange">
              Efter deadline
            </span>
          )}
          {block.item.startupName && (
            <span className="truncate text-foreground-subtle">{block.item.startupName}</span>
          )}
        </div>
        <BlockActions item={block.item} editable={editable} pending={pending} onMove={onMove} />
      </div>
    </li>
  );
}

function MeetingRow({ meeting }: { meeting: PlanMeeting }) {
  return (
    <li className="flex gap-2.5 rounded-xl bg-canvas-muted px-2.5 py-2 text-[11.5px] text-foreground-muted">
      <div className="w-[38px] shrink-0 font-mono text-[10.5px] leading-tight tabular-nums text-foreground-subtle">
        <div>{planTimeLabel(meeting.start)}</div>
        <div>{planTimeLabel(meeting.end)}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2">{meeting.title}</div>
        <div className="mt-0.5 inline-flex items-center gap-1 text-[10.5px] text-foreground-subtle">
          <Icon name={meeting.source === 'outlook' ? 'calendar' : 'star'} size={10} />
          {meeting.blocking ? 'Möte' : 'Event — tar ingen tid i schemat'}
        </div>
      </div>
    </li>
  );
}

function DayColumn({
  day,
  todayKey,
  slot,
  editable,
  pending,
  onMove
}: {
  day: PlanDay;
  todayKey: string;
  slot: number;
  editable: boolean;
  pending: boolean;
  onMove: (item: WorkItem, status: BoardStatus) => void;
}) {
  const full = day.freeMinutes < slot;
  return (
    <div
      className={`flex min-w-0 flex-col rounded-2xl border p-3 ${
        day.isToday ? 'border-brand/40 bg-surface' : 'border-default bg-canvas-subtle'
      }`}
    >
      <div className="mb-2 px-0.5">
        <h4 className="text-[13px] font-semibold text-foreground">{planDayLabel(day.key, todayKey)}</h4>
        <p className="text-[10.5px] text-foreground-subtle">
          {day.taskCount} {day.taskCount === 1 ? 'uppgift' : 'uppgifter'}
          {day.meetingCount > 0 && ` · ${day.meetingCount} ${day.meetingCount === 1 ? 'möte' : 'möten'}`}
        </p>
      </div>
      {day.allDay.map((a) => (
        <p
          key={`${a.source}-${a.id}`}
          className="mb-2 rounded-lg bg-canvas-muted px-2 py-1 text-[10.5px] text-foreground-muted"
        >
          Heldag: {a.title}
        </p>
      ))}
      {day.entries.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {day.entries.map((entry) =>
            entry.type === 'task' ? (
              <TaskRow
                key={`${entry.item.source}-${entry.item.id}`}
                block={entry}
                editable={editable}
                pending={pending}
                onMove={onMove}
              />
            ) : (
              <MeetingRow key={`${entry.source}-${entry.id}-${entry.start}`} meeting={entry} />
            )
          )}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-default/70 px-3 py-2 text-center text-[11px] text-foreground-subtle">
          {full ? 'Ingen ledig arbetstid' : 'Inget inplanerat'}
        </p>
      )}
    </div>
  );
}

function ListedSection({
  title,
  hint,
  rows
}: {
  title: string;
  hint: string;
  rows: PlanListed[];
}) {
  if (rows.length === 0) return null;
  return (
    <div className="min-w-0">
      <h4 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
        {title} <span className="font-mono normal-case tracking-normal">{rows.length}</span>
      </h4>
      <p className="mt-0.5 text-[11px] text-foreground-subtle">{hint}</p>
      <ul className="mt-2 divide-y divide-default border-y border-default">
        {rows.map((row) => (
          <li
            key={`${row.item.source}-${row.item.id}`}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-[12px]"
          >
            <Title item={row.item} className="min-w-0 flex-1 truncate text-foreground" />
            {row.item.dueAt && (
              <span className={`rounded px-1.5 py-0.5 text-[10.5px] ${TONE_CLASS[row.tone]}`}>{row.reason}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Schemat bakom "Hjälp mig prioritera" (§ 44.4). Räknas ur korten och agendan
 * med fasta regler (`lib/overview/plan.ts`) varje gång det visas — inget
 * sparas och inga datum ändras. "Börja"/"Klar" flyttar kortet på tavlan.
 */
export function PriorityPlan({
  items,
  agenda,
  now,
  slotMinutes,
  editable,
  pending,
  outlookConnected,
  onSlotChange,
  onMove,
  onClose
}: {
  items: WorkItem[];
  agenda: AgendaItem[];
  now: Date;
  slotMinutes: number;
  editable: boolean;
  pending: boolean;
  outlookConnected: boolean;
  onSlotChange: (minutes: number) => void;
  onMove: (item: WorkItem, status: BoardStatus) => void;
  onClose: () => void;
}) {
  const plan = useMemo(
    () => buildWorkPlan(items, agenda, now, { slotMinutes }),
    [items, agenda, now, slotMinutes]
  );
  const todayKey = stockholmDateKey(now);
  const { totals, first } = plan;
  const total = totals.planned + plan.later.length;
  const lastDay = [...plan.days].reverse().find((d) => d.taskCount > 0);
  // Tomma dagar i slutet visas inte — schemat slutar där uppgifterna tar slut.
  const shownDays = lastDay ? plan.days.slice(0, plan.days.indexOf(lastDay) + 1) : [];

  return (
    <section
      aria-label="Ditt schema"
      className="@container rounded-2xl border border-default bg-surface p-4 shadow-sm shadow-movexum-svart/5"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-[240px]">
          <h3 className="font-heading text-[16px] font-semibold text-foreground">Ditt schema</h3>
          {total === 0 ? (
            <p className="mt-0.5 text-[12.5px] text-foreground-muted">
              Inget att planera — du har inga öppna uppgifter.
            </p>
          ) : (
            <p className="mt-0.5 text-[12.5px] text-foreground-muted">
              {total} {total === 1 ? 'uppgift' : 'uppgifter'}, {planDurationLabel(totals.neededMinutes)} arbete.{' '}
              {plan.later.length === 0 && lastDay
                ? `Allt ryms till och med ${planDayLabel(lastDay.key, todayKey).toLowerCase()}.`
                : `Du har ${planDurationLabel(totals.freeMinutes)} ledig tid de kommande ${plan.days.length} arbetsdagarna.`}
            </p>
          )}
        </div>
        <label className="ml-auto flex items-center gap-1.5 text-[11.5px] text-foreground-subtle">
          Tid per uppgift
          <select
            value={slotMinutes}
            onChange={(e) => onSlotChange(Number(e.target.value))}
            className="rounded-lg border border-default bg-surface px-2 py-1 text-[12px] text-foreground outline-none focus:border-brand/50 focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          >
            {PLAN_SLOT_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onClose}
          aria-label="Stäng schemat"
          title="Stäng schemat"
          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground ${FOCUS_RING}`}
        >
          <Icon name="x" size={14} />
        </button>
      </div>

      {(totals.late > 0 || plan.later.length > 0) && (
        <div
          role="status"
          className="mt-3 flex items-start gap-2 rounded-xl border border-movexum-orange/50 px-3 py-2 text-[12px] text-foreground"
        >
          <Icon name="alert" size={13} className="mt-0.5 shrink-0 text-movexum-orange" />
          <p>
            {totals.late > 0 &&
              `${totals.late} ${totals.late === 1 ? 'uppgift hinner' : 'uppgifter hinner'} inte bli klara före sin deadline. `}
            {plan.later.length > 0 &&
              `${plan.later.length} ${plan.later.length === 1 ? 'uppgift ryms' : 'uppgifter ryms'} inte de här dagarna. `}
            Flytta fram en deadline, be om hjälp eller korta tiden per uppgift.
          </p>
        </div>
      )}

      {first && (
        <div className="mt-3 rounded-xl border-l-4 border-brand bg-canvas-subtle px-3 py-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            Börja här · {planDayLabel(first.dayKey, todayKey).toLowerCase()} {planTimeLabel(first.start)}
          </div>
          <Title
            item={first.item}
            className="mt-0.5 block text-[14px] font-semibold leading-snug text-foreground"
          />
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px]">
            <span className={`rounded px-1.5 py-0.5 ${TONE_CLASS[first.tone]}`}>{first.reason}</span>
            {first.item.startupName && (
              <span className="text-foreground-subtle">{first.item.startupName}</span>
            )}
          </div>
          <BlockActions item={first.item} editable={editable} pending={pending} onMove={onMove} />
        </div>
      )}

      {shownDays.length > 0 && (
        <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] items-start gap-3">
          {shownDays.map((day) => (
            <DayColumn
              key={day.key}
              day={day}
              todayKey={todayKey}
              slot={slotMinutes}
              editable={editable}
              pending={pending}
              onMove={onMove}
            />
          ))}
        </div>
      )}

      {(plan.waiting.length > 0 || plan.later.length > 0) && (
        <div className="mt-4 grid gap-5 @3xl:grid-cols-2">
          <ListedSection
            title="Väntar på andra"
            hint="Får ingen tid i schemat. Stäm av med den du väntar på."
            rows={plan.waiting}
          />
          <ListedSection
            title="Ryms inte än"
            hint="Kommer in i schemat när det finns tid."
            rows={plan.later}
          />
        </div>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-foreground-subtle">
        Ordningen: försenat först, sedan det som förfaller idag, det du påbörjat och därefter efter deadline;
        uppgifter utan datum kommer före sådant som förfaller om mer än en vecka. Arbetsdagen är 08–17 med lunch
        12–13{outlookConnected ? ' och dina Outlook-möten räknas som upptagen tid' : ''}. Schemat räknas om varje
        gång och ändrar inga datum.
        {!outlookConnected && (
          <>
            {' '}
            <Link href="/integrationer/outlook-calendar" className="text-link hover:underline">
              Anslut Outlook
            </Link>{' '}
            så planeras uppgifterna runt dina möten.
          </>
        )}
      </p>
    </section>
  );
}
