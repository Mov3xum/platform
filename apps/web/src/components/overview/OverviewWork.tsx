'use client';

import { useOptimistic, useState, useTransition } from 'react';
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
import { isDroppableForSource, type BoardStatus, type WorkItem } from '@/lib/overview/status';
import type { StartupOption } from '@/lib/overview/aggregate';
import { OverviewBoard } from './OverviewBoard';
import type { WorkItemEdit } from './WorkItemEditor';

type OptimisticPatch =
  | { kind: 'status'; id: string; status: BoardStatus }
  | { kind: 'edit'; id: string; title: string; dueAt?: string; startupId?: string; startupName?: string }
  | { kind: 'remove'; id: string };

/**
 * Container för "Mina uppgifter": äger optimistiskt state + alla mutationer
 * och visar dem som kanban (`OverviewBoard`) — den enda vyn.
 */
export function OverviewWork({
  items,
  editable,
  meId,
  startupOptions
}: {
  items: WorkItem[];
  editable: boolean;
  meId: string;
  startupOptions: StartupOption[];
}) {
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());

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
