import Link from 'next/link';
import { HOME_GOAL_STATUS_ORDER, GOAL_STATUS_LABELS, type GoalStatus, type GoalStatusRollup, type HomeGoalsSummary } from '@platform/shared';
import { fmtInt } from './chart-utils';

/**
 * Målens läge (CLAUDE.md § 37.7): organisationens indikatorer för det senast
 * rapporterade kvartalet som en delad stapel, en rad per status och det som
 * kräver uppmärksamhet. Sidan håller sig till två accenter (§ 37.7): det som
 * går bra ritas i brand-blått (klar = full ton, i fas = ljusare), det som
 * kräver uppmärksamhet i orange (risk = full ton, försenad = ljusare). Färgen
 * står aldrig ensam: varje status har namn och antal bredvid.
 */

type StatusKey = GoalStatus | 'unreported';

const STATUS_FILL: Record<StatusKey, string> = {
  done: 'bg-brand',
  on_track: 'bg-[var(--color-chart-seq-2)]',
  delayed: 'bg-movexum-orange/45',
  risk: 'bg-movexum-orange',
  not_started: 'bg-[var(--color-chart-context)]',
  unreported: 'bg-transparent ring-1 ring-inset ring-[var(--color-border-strong)]'
};

const label = (s: StatusKey) => (s === 'unreported' ? 'Ej rapporterad' : GOAL_STATUS_LABELS[s]);

function StatusBar({ rollup, thin = false }: { rollup: GoalStatusRollup; thin?: boolean }) {
  const parts = HOME_GOAL_STATUS_ORDER.filter((s) => rollup[s] > 0);
  return (
    <div className={`flex w-full gap-[2px] ${thin ? 'h-1.5' : 'h-2.5'}`} aria-hidden>
      {parts.map((s) => (
        <span key={s} className={`h-full rounded-full ${STATUS_FILL[s]}`} style={{ flexGrow: rollup[s], flexBasis: 0, minWidth: 4 }} />
      ))}
    </div>
  );
}

export function GoalsPanel({ goals }: { goals: HomeGoalsSummary }) {
  const href = `/mal?ar=${goals.year}&q=${goals.quarter}`;
  const good = goals.rollup.on_track + goals.rollup.done;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline gap-2">
        <span className="font-heading text-[30px] font-semibold leading-none tracking-[-0.02em] text-foreground">
          {goals.healthPct === null ? '–' : `${goals.healthPct} %`}
        </span>
        <span className="text-[12px] text-foreground-subtle">
          {goals.healthPct === null
            ? 'inget rapporterat än'
            : `i fas eller klara · ${fmtInt(good)} av ${fmtInt(goals.reported)} indikatorer`}
        </span>
      </div>

      <div className="mt-4">
        <StatusBar rollup={goals.rollup} />
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5">
        {HOME_GOAL_STATUS_ORDER.filter((s) => goals.rollup[s] > 0).map((s) => (
          <li key={s} className="flex items-center gap-2 text-[12px]">
            <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-[3px] ${STATUS_FILL[s]}`} />
            <span className="min-w-0 flex-1 truncate text-foreground-muted">{label(s)}</span>
            <span className="mx-tnum font-semibold text-foreground">{fmtInt(goals.rollup[s])}</span>
          </li>
        ))}
      </ul>

      {goals.attention.length > 0 ? (
        <div className="mt-4 border-t border-default pt-3">
          <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Behöver uppmärksamhet</div>
          <ul className="mt-1.5 space-y-1.5">
            {goals.attention.map((a, i) => (
              <li key={`${a.goalId}-${i}`}>
                <Link href={`${href}&mal=${a.goalId}`} className="group flex items-start gap-2 text-[12.5px] leading-snug">
                  <span aria-hidden className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${STATUS_FILL[a.status]}`} />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-foreground group-hover:underline group-hover:underline-offset-4">{a.indicator}</span>
                    <span className="text-foreground-subtle"> · {a.statusLabel.toLowerCase()}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : goals.areas.length > 0 ? (
        <ul className="mt-4 space-y-2.5 border-t border-default pt-3">
          {goals.areas.slice(0, 5).map((a) => (
            <li key={a.area}>
              <div className="flex items-baseline justify-between gap-3 text-[12px]">
                <span className="min-w-0 truncate text-foreground-muted">{a.label}</span>
                <span className="mx-tnum shrink-0 text-foreground-subtle">
                  {fmtInt(a.rollup.on_track + a.rollup.done)}/{fmtInt(a.total)}
                </span>
              </div>
              <div className="mt-1">
                <StatusBar rollup={a.rollup} thin />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
