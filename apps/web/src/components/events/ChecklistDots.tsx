import type { EventChecklistStep, EventChecklistSummary } from '@platform/shared';

/**
 * Checklistans steg som prickar (CLAUDE.md § 73) — eventlistans kolumn
 * "Kommunikation". En prick per steg i tidsordning: fylld = klart, orange =
 * försenat, kontur i brand = i dag, grå = kommande. Serverrenderad.
 */
export function ChecklistDots({ steps, summary }: { steps: EventChecklistStep[]; summary: EventChecklistSummary }) {
  if (steps.length === 0) return <span className="text-[11px] text-foreground-subtle">—</span>;
  return (
    <span className="inline-flex items-center gap-2" title={`${summary.done} av ${summary.total} steg klara${summary.late ? ` · ${summary.late} försenat` : ''}`}>
      <span className="inline-flex items-center gap-[3px]" aria-hidden>
        {steps.map((s) => (
          <span
            key={s.key}
            title={`${s.ruleName} · ${s.dueDate}`}
            className={`inline-block h-2 w-2 rounded-full ${
              s.state === 'done'
                ? 'bg-brand'
                : s.state === 'late'
                  ? 'bg-movexum-orange'
                  : s.state === 'today'
                    ? 'border border-brand bg-transparent'
                    : 'bg-canvas-muted'
            }`}
          />
        ))}
      </span>
      <span className="text-[11px] tabular-nums text-foreground-muted">
        {summary.done}/{summary.total}
        {summary.late > 0 && <span className="text-movexum-morkorange"> · {summary.late} sen</span>}
      </span>
      <span className="sr-only">
        {summary.done} av {summary.total} steg klara{summary.late ? `, ${summary.late} försenade` : ''}
      </span>
    </span>
  );
}
