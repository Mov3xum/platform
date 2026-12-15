import {
  addDaysToKey,
  formatDateKey,
  formatDateRange,
  holidayName,
  isoWeekOf,
  mondayOf,
  weekdayOf
} from '@platform/shared';
import { CARD, CardTitle, EmptyState, PersonBadge, StatusChip } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadTeam } from '@/lib/hr/views.server';

export const dynamic = 'force-dynamic';

const WEEKS = 6;

/**
 * Vilka är borta (CLAUDE.md § 72). Visar ATT en kollega är borta och när —
 * aldrig varför. Typen av frånvaro lämnar inte lagret för den här vyn.
 */
export default async function TeamPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadTeam(page.ctx, WEEKS * 7);
  const access = page.access;
  const first = mondayOf(view.today);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDaysToKey(first, i)).filter((d) => {
    const wd = weekdayOf(d);
    return wd !== 0 && wd !== 6;
  });
  const weeks = Array.from({ length: WEEKS }, (_, w) => days.slice(w * 5, w * 5 + 5));
  const away = view.rows.filter((r) => r.awayToday);
  const withPeriods = view.rows.filter((r) => r.periods.length > 0);

  return (
    <HrShell access={access}>
      <div className="space-y-6">
        <section className={`${CARD} p-5`}>
          <CardTitle
            icon="people"
            tone="purple"
            title={
              away.length === 0
                ? 'Alla är på plats i dag'
                : `${away.length} ${away.length === 1 ? 'kollega är' : 'kollegor är'} borta i dag`
            }
            hint="Här syns när kollegor är lediga, inte varför."
          />
          {away.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2">
              {away.map((r) => (
                <li key={r.userId} className="inline-flex items-center gap-2 rounded-full border border-default bg-canvas-subtle py-1 pl-1 pr-3">
                  <PersonBadge name={r.name} size={26} />
                  <span className="text-[13px] font-semibold text-foreground">{r.name}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {view.rows.length === 0 ? (
          <EmptyState icon="people" title="Personalregistret är tomt" text="När HR har lagt upp personalen syns ledigheter här." />
        ) : (
          <section className={`${CARD} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-default">
                    <th className="sticky left-0 z-10 w-52 bg-surface px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
                      Kollega
                    </th>
                    {weeks.map((week) => (
                      <th key={week[0]} colSpan={week.length} className="border-l border-default px-2 py-3 text-[11px] font-semibold text-foreground-muted">
                        v. {isoWeekOf(week[0])} · {formatDateKey(week[0], { year: false })}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((row) => (
                    <tr key={row.userId} className="border-b border-default last:border-b-0">
                      <td className="sticky left-0 z-10 bg-surface px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <PersonBadge name={row.name} size={28} />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-semibold text-foreground">{row.name}</p>
                            {row.title && <p className="truncate text-[11px] text-foreground-subtle">{row.title}</p>}
                          </div>
                        </div>
                      </td>
                      {days.map((day, i) => {
                        const period = row.periods.find((p) => p.start <= day && p.end >= day);
                        const holiday = holidayName(day);
                        const isToday = day === view.today;
                        return (
                          <td
                            key={day}
                            title={`${formatDateKey(day, { weekday: true })}${holiday ? ` · ${holiday}` : ''}${period ? (period.pending ? ' · ansökt' : ' · ledig') : ''}`}
                            className={`h-11 px-0.5 ${i % 5 === 0 ? 'border-l border-default' : ''} ${isToday ? 'bg-canvas-subtle' : ''}`}
                          >
                            {period ? (
                              <span
                                className={`block h-6 rounded-md ${
                                  period.pending
                                    ? 'border border-dashed border-movexum-lila bg-movexum-pastell-lila/60 dark:bg-movexum-morklila/40'
                                    : 'bg-movexum-lila dark:bg-movexum-ljuslila'
                                }`}
                              />
                            ) : holiday ? (
                              <span className="block h-6 rounded-md bg-canvas-muted" />
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-default px-4 py-3 text-[12px] text-foreground-muted">
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-5 rounded bg-movexum-lila dark:bg-movexum-ljuslila" /> Ledig
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-5 rounded border border-dashed border-movexum-lila bg-movexum-pastell-lila/60 dark:bg-movexum-morklila/40" /> Ansökt, inte avgjort
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-5 rounded bg-canvas-muted" /> Röd dag
              </span>
            </div>
          </section>
        )}

        {withPeriods.length > 0 && (
          <section>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
              Ledigheter de närmaste {WEEKS} veckorna
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {withPeriods.map((row) => (
                <li key={row.userId} className={`${CARD} flex items-start gap-3 p-4`}>
                  <PersonBadge name={row.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{row.name}</p>
                    <ul className="mt-1 space-y-1">
                      {row.periods.map((p) => (
                        <li key={p.start} className="flex flex-wrap items-center gap-2 text-[13px] text-foreground-muted">
                          {p.ongoing ? `Från ${formatDateKey(p.start, { year: false })}` : formatDateRange(p.start, p.end)}
                          {p.pending && <StatusChip tone="yellow">Ansökt</StatusChip>}
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </HrShell>
  );
}
