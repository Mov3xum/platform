import type { StartupPhase } from '@platform/shared';
import {
  phaseLabels,
  phaseTokens,
  statusLabels,
  toolCategoryLabels,
  toolRunStatusLabels,
  workshopAssignmentStatusLabels,
  workshopStatusLabels,
  type StartupStatus,
  type ToolCategory,
  type ToolRunStatus,
  type WorkshopAssignmentStatus,
  type WorkshopStatus
} from '@/lib/labels';

export function PhaseBadge({ phase }: { phase: StartupPhase }) {
  return (
    <span
      className="inline-flex items-center gap-2 rounded-full border border-default bg-surface px-3 py-1 text-xs font-medium text-foreground-muted"
      title={phaseLabels[phase]}
    >
      <span
        className="inline-block h-2 w-2 rounded-full"
        style={{ background: phaseTokens[phase] }}
      />
      {phaseLabels[phase]}
    </span>
  );
}

/**
 * StatusBadge använder Movexums brand-färger:
 *   active   → grön (Movexum gron)
 *   alumni   → neutral
 *   paused   → gul (Movexum gul)
 *   rejected → orange (Movexum orange)
 */
const statusClasses: Record<StartupStatus, string> = {
  active:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  alumni:
    'bg-canvas-subtle text-foreground-muted ring-default',
  paused:
    'bg-movexum-pastell-orange text-movexum-morkorange ring-movexum-orange dark:bg-movexum-morkorange/30 dark:text-movexum-pastell-orange dark:ring-movexum-morkorange',
  rejected:
    'bg-movexum-pastell-orange text-movexum-morkorange ring-movexum-orange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange dark:ring-movexum-orange',
};

export function StatusBadge({ status }: { status: StartupStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${statusClasses[status]}`}
    >
      {statusLabels[status]}
    </span>
  );
}

const toolCategoryClasses: Record<ToolCategory, string> = {
  ai_per_startup:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  ai_system_wide:
    'bg-canvas-muted text-foreground ring-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit dark:ring-movexum-vit/30',
  education:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  template:
    'bg-canvas-muted text-foreground ring-default dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/20',
  checklist:
    'bg-canvas-muted text-foreground ring-default dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/20'
};

export function ToolCategoryBadge({ category }: { category: ToolCategory }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${toolCategoryClasses[category]}`}
    >
      {toolCategoryLabels[category]}
    </span>
  );
}

const toolRunStatusClasses: Record<ToolRunStatus, string> = {
  queued: 'bg-canvas-subtle text-foreground-muted ring-default',
  running:
    'bg-canvas-muted text-foreground ring-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit dark:ring-movexum-vit/30',
  succeeded:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  failed:
    'bg-movexum-pastell-orange text-movexum-morkorange ring-movexum-orange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange dark:ring-movexum-orange',
  assigned:
    'bg-canvas-muted text-foreground ring-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit dark:ring-movexum-vit/30',
  in_progress:
    'bg-canvas-muted text-foreground ring-default dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/20',
  ready_for_review:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  approved:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  rejected:
    'bg-movexum-pastell-orange text-movexum-morkorange ring-movexum-orange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange dark:ring-movexum-orange'
};

export function ToolRunStatusBadge({ status }: { status: ToolRunStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${toolRunStatusClasses[status]}`}
    >
      {toolRunStatusLabels[status]}
    </span>
  );
}

const workshopStatusClasses: Record<WorkshopStatus, string> = {
  draft: 'bg-canvas-subtle text-foreground-muted ring-default',
  active:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  archived:
    'bg-canvas-muted text-foreground ring-default dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/20'
};

export function WorkshopStatusBadge({ status }: { status: WorkshopStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${workshopStatusClasses[status]}`}
    >
      {workshopStatusLabels[status]}
    </span>
  );
}

const workshopAssignmentStatusClasses: Record<WorkshopAssignmentStatus, string> = {
  planned:
    'bg-canvas-muted text-foreground ring-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit dark:ring-movexum-vit/30',
  in_progress:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30',
  done:
    'bg-canvas-muted text-foreground ring-foreground/30 dark:bg-movexum-vit/8 dark:text-movexum-vit dark:ring-movexum-vit/30'
};

export function WorkshopAssignmentStatusBadge({ status }: { status: WorkshopAssignmentStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${workshopAssignmentStatusClasses[status]}`}
    >
      {workshopAssignmentStatusLabels[status]}
    </span>
  );
}
