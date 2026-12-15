import Link from 'next/link';
import { Icon } from '@/components/proto/Icon';
import type { HomeAgendaEntry, HomeTasks } from '@/lib/home/types';
import { Panel } from './insights/Panel';

/**
 * "Min dag" på Översikt (CLAUDE.md § 37.7): det som står på agendan idag och
 * mina närmaste uppgifter — försenade först. Ren presentation av data som
 * `page.tsx` redan läst med användarens token.
 */
export function MyDay({
  today,
  tasks,
  showAgenda
}: {
  /** Poster som pågår eller börjar idag. */
  today: HomeAgendaEntry[];
  tasks: HomeTasks | null;
  showAgenda: boolean;
}) {
  return (
    <Panel eyebrow="Min dag" title="Idag och härnäst" className="h-full" bodyClassName="flex flex-col gap-5">
      {showAgenda && (
        <div>
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            <span>På agendan idag</span>
            <span className="mx-tnum">{today.length}</span>
          </div>
          {today.length === 0 ? (
            <p className="mt-2 text-[12.5px] leading-relaxed text-foreground-subtle">Inget inplanerat idag.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {today.slice(0, 4).map((it) => (
                <li key={it.id}>
                  <Link
                    href={it.href}
                    className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 transition hover:bg-canvas-subtle"
                  >
                    <span
                      aria-hidden
                      className={`h-7 w-[3px] shrink-0 rounded-full ${
                        it.source === 'event' ? 'bg-movexum-lila dark:bg-movexum-ljuslila' : 'bg-brand'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-foreground group-hover:underline group-hover:underline-offset-4">
                        {it.title}
                      </span>
                      <span className="block truncate text-[11.5px] text-foreground-subtle">
                        {[it.time, it.meta].filter(Boolean).join(' · ') || (it.source === 'event' ? 'Event' : 'Årshjulet')}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
              {today.length > 4 && <li className="pl-5 text-[11.5px] text-foreground-subtle">+ {today.length - 4} till</li>}
            </ul>
          )}
        </div>
      )}

      {tasks && (
        <div className={showAgenda ? 'border-t border-default pt-4' : ''}>
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
            <span>Att göra</span>
            <span className="mx-tnum">{tasks.open ?? tasks.items.length}</span>
          </div>
          {tasks.items.length === 0 ? (
            <p className="mt-2 text-[12.5px] leading-relaxed text-foreground-subtle">Inga öppna uppgifter. Snyggt.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {tasks.items.map((t) => {
                const late = t.dueDiff !== null && t.dueDiff < 0;
                const soon = t.dueDiff === 0;
                return (
                  <li key={t.id}>
                    <Link href={t.href} className="group -mx-2 flex items-start gap-3 rounded-lg px-2 py-1.5 transition hover:bg-canvas-subtle">
                      <span
                        aria-hidden
                        className={`mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          late ? 'border-movexum-orange' : 'border-strong'
                        }`}
                      >
                        {late && <span className="h-1.5 w-1.5 rounded-full bg-movexum-orange" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-foreground group-hover:underline group-hover:underline-offset-4">
                          {t.title}
                        </span>
                        <span className="block truncate text-[11.5px] text-foreground-subtle">
                          {t.dueLabel ? (
                            <span className={late || soon ? 'font-semibold text-foreground-muted' : ''}>
                              {late ? `Försenad · ${t.dueLabel}` : soon ? 'Förfaller idag' : `Förfaller ${t.dueLabel}`}
                            </span>
                          ) : (
                            'Inget datum'
                          )}
                          {t.startupName ? ` · ${t.startupName}` : ''}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className="mt-auto flex flex-wrap gap-2 border-t border-default pt-4">
        {tasks && (
          <Link
            href="/inkorg"
            className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3.5 py-1.5 text-[12px] font-semibold text-brand-foreground transition hover:bg-brand-hover"
          >
            Mina uppgifter
            <Icon name="arrow" size={11} />
          </Link>
        )}
        <Link
          href="/chatt"
          className="inline-flex items-center gap-1.5 rounded-full border border-strong px-3.5 py-1.5 text-[12px] font-semibold text-foreground transition hover:border-brand hover:text-brand"
        >
          <Icon name="sparkle" size={11} />
          Fråga chatten
        </Link>
      </div>
    </Panel>
  );
}
