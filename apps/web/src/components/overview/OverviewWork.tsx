'use client';

import { useEffect, useOptimistic, useState, useTransition, type ReactNode } from 'react';
import { Icon } from '@/components/proto/Icon';
import { useLiveWorkspace } from '@/lib/realtime/tool-runs';
import {
  deleteTaskAction,
  updateTaskDetailsAction,
  updateTaskStatusAction
} from '@/lib/actions/tasks';
import {
  updateActivityDetailsAction,
  updateActivityStatusAction
} from '@/lib/actions/overview-activities';
import {
  isDroppableForSource,
  type AgendaItem,
  type BoardStatus,
  type OutlookState,
  type WorkItem
} from '@/lib/overview/status';
import { DEFAULT_PLAN_SLOT_MINUTES, PLAN_SLOT_OPTIONS } from '@/lib/overview/plan';
import type { StartupOption } from '@/lib/overview/aggregate';
import { OverviewBoard } from './OverviewBoard';
import { PriorityPlan } from './PriorityPlan';
import type { WorkItemEdit } from './WorkItemEditor';

type OptimisticPatch =
  | { kind: 'status'; id: string; status: BoardStatus }
  | { kind: 'edit'; id: string; title: string; dueAt?: string; startupId?: string; startupName?: string }
  | { kind: 'remove'; id: string };

// Bekvämlighet per webbläsare (ingen datakälla): är schemat öppet, och vilken
// tid per uppgift det räknas med.
const PLAN_OPEN_KEY = 'movexum-plan-open';
const PLAN_SLOT_KEY = 'movexum-plan-slot';

/**
 * Container för "Mina uppgifter": äger optimistiskt state + alla mutationer
 * och visar dem som kanban (`OverviewBoard`) — den enda vyn. Knappen "Hjälp
 * mig prioritera" lägger samma kort på ett schema ovanför tavlan (§ 44.4).
 */
export function OverviewWork({
  items,
  agenda,
  outlookState,
  editable,
  meId,
  startupOptions,
  toolbar
}: {
  items: WorkItem[];
  agenda: AgendaItem[];
  outlookState: OutlookState;
  editable: boolean;
  meId: string;
  startupOptions: StartupOption[];
  /** Visas till vänster om knappen (snabbtillägget). */
  toolbar?: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const [planOpen, setPlanOpen] = useState(false);
  const [planNow, setPlanNow] = useState(() => new Date());
  const [slotMinutes, setSlotMinutes] = useState<number>(DEFAULT_PLAN_SLOT_MINUTES);

  useEffect(() => {
    try {
      const slot = Number(window.localStorage.getItem(PLAN_SLOT_KEY));
      if ((PLAN_SLOT_OPTIONS as readonly number[]).includes(slot)) setSlotMinutes(slot);
      if (window.localStorage.getItem(PLAN_OPEN_KEY) === '1') {
        setPlanNow(new Date());
        setPlanOpen(true);
      }
    } catch {
      // localStorage kan vara avstängt — standardvärdena gäller.
    }
  }, []);

  function remember(key: string, value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      // se ovan
    }
  }

  function togglePlan() {
    const next = !planOpen;
    if (next) setPlanNow(new Date());
    setPlanOpen(next);
    remember(PLAN_OPEN_KEY, next ? '1' : null);
  }

  function changeSlot(minutes: number) {
    if (!(PLAN_SLOT_OPTIONS as readonly number[]).includes(minutes)) return;
    setSlotMinutes(minutes);
    remember(PLAN_SLOT_KEY, String(minutes));
  }

  const [optimistic, applyOptimistic] = useOptimistic(
    items,
    (state: WorkItem[], patch: OptimisticPatch) => {
      if (patch.kind === 'remove') return state.filter((it) => it.id !== patch.id);
      return state.map((it) => {
        if (it.id !== patch.id) return it;
        if (patch.kind === 'status') return { ...it, status: patch.status };
        return {
          ...it,
          title: patch.title,
          dueAt: patch.dueAt,
          startupId: patch.startupId,
          startupName: patch.startupName
        };
      });
    }
  );
  const [pending, startTransition] = useTransition();
  const [dragging, setDragging] = useState(false);

  // Fokus + intervall (60 s) — pausas under interaktion så optimistiska
  // flyttar inte flimrar.
  useLiveWorkspace(!pending && !dragging, 60_000);

  function move(item: WorkItem, status: BoardStatus) {
    if (item.status === status) return;
    if (!item.canEdit) return;
    if (!isDroppableForSource(item.source, status)) return;
    startTransition(async () => {
      applyOptimistic({ kind: 'status', id: item.id, status });
      const res =
        item.source === 'task'
          ? await updateTaskStatusAction(item.id, status)
          : await updateActivityStatusAction(item.id, status);
      setError(res.ok ? null : res.error || 'Kunde inte flytta.');
    });
  }

  function edit(item: WorkItem, e: WorkItemEdit): Promise<boolean> {
    return new Promise((resolve) => {
      startTransition(async () => {
        const startupName = e.startupId
          ? startupOptions.find((s) => s.id === e.startupId)?.name ?? item.startupName
          : undefined;
        applyOptimistic({
          kind: 'edit',
          id: item.id,
          title: e.title,
          dueAt: e.dueAt || undefined,
          startupId: item.source === 'task' ? e.startupId || undefined : item.startupId,
          startupName: item.source === 'task' ? startupName : item.startupName
        });
        const res =
          item.source === 'task'
            ? await updateTaskDetailsAction({
                taskId: item.id,
                description: e.title,
                dueAt: e.dueAt,
                startupId: e.startupId
              })
            : await updateActivityDetailsAction({
                activityId: item.id,
                title: e.title,
                dueDate: e.dueAt
              });
        setError(res.ok ? null : res.error || 'Kunde inte spara.');
        resolve(res.ok);
      });
    });
  }

  function remove(item: WorkItem) {
    if (item.source !== 'task') return;
    startTransition(async () => {
      applyOptimistic({ kind: 'remove', id: item.id });
      const res = await deleteTaskAction(item.id);
      setError(res.ok ? null : res.error || 'Kunde inte ta bort.');
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-2">
        {toolbar && <div className="min-w-0 flex-1 basis-[280px]">{toolbar}</div>}
        <button
          type="button"
          onClick={togglePlan}
          aria-expanded={planOpen}
          className={`ml-auto inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[12.5px] font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
            planOpen
              ? 'border-brand/50 bg-brand/5 text-foreground'
              : 'border-strong bg-surface text-foreground hover:border-brand/50'
          }`}
        >
          <Icon name="target" size={13} />
          {planOpen ? 'Dölj schemat' : 'Hjälp mig prioritera'}
        </button>
      </div>
      {planOpen && (
        <PriorityPlan
          items={optimistic}
          agenda={agenda}
          now={planNow}
          slotMinutes={slotMinutes}
          editable={editable}
          pending={pending}
          outlookConnected={outlookState === 'connected'}
          onSlotChange={changeSlot}
          onMove={move}
          onClose={togglePlan}
        />
      )}
      {error && (
        <p role="alert" className="inline-flex items-center gap-1.5 text-[11.5px] text-movexum-orange">
          <Icon name="alert" size={12} /> {error}
        </p>
      )}
      <OverviewBoard
        items={optimistic}
        meId={meId}
        now={now}
        editable={editable}
        pending={pending}
        startupOptions={startupOptions}
        onMove={move}
        onEdit={edit}
        onDelete={remove}
        onDraggingChange={setDragging}
      />
    </div>
  );
}
