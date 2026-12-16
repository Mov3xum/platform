import { GOAL_STATUS_LABELS, type GoalStatus } from '@platform/shared';

/**
 * Delade presentationsbitar för målstyrningen (§ 42) — används av cockpiten
 * och presentationsläget. Färger enligt § 2.3: grön = i fas/klar,
 * gul = försenad, orange = risk, neutral = ej startad. Ingen röd.
 */

const STATUS_TONE: Record<GoalStatus | 'unreported', string> = {
  on_track: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  done: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  risk: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  delayed: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  not_started: 'bg-canvas-muted text-foreground-muted',
  unreported: 'border border-dashed border-default text-foreground-subtle'
};

export function StatusChip({ status, small }: { status: GoalStatus | 'unreported'; small?: boolean }) {
  const label = status === 'unreported' ? 'Ej rapporterad' : GOAL_STATUS_LABELS[status];
  return (
    <span
      className={`inline-flex items-center rounded-full font-semibold ${small ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-0.5 text-xs'} ${STATUS_TONE[status]}`}
    >
      {label}
    </span>
  );
}
