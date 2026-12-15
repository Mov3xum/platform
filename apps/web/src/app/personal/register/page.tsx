import Link from 'next/link';
import { formatDateKey, formatHrDays } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { BTN_SECONDARY, CARD, CardTitle, EmptyState, PersonBadge, StatusChip } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadRegister } from '@/lib/hr/views.server';

export const dynamic = 'force-dynamic';

/**
 * Personalregistret (CLAUDE.md § 72). HR-ansvariga ser all personal; en chef
 * ser dem hen är närmaste chef för. Övriga når inte sidan.
 */
export default async function RegisterPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const view = await loadRegister(page.ctx);
  const access = page.access;
  if (!view) {
    return (
      <HrShell access={access}>
        <EmptyState
          icon="lock"
          title="Personalregistret är bara för HR-ansvariga och chefer"
          text="Dina egna uppgifter hittar du på översikten. Ledningen utser HR-ansvariga under Inställningar."
        />
      </HrShell>
    );
  }
  const listed = view.rows.filter((r) => r.inRegister);
  const missing = view.rows.filter((r) => !r.inRegister);

  return (
    <HrShell access={access}>
      <div className="space-y-6">
        <section className={`${CARD} p-5`}>
          <CardTitle
            icon="idcard"
            tone="ink"
            title={view.access.isHr ? `${listed.length} personer i registret` : `${listed.length} medarbetare som du är chef för`}
            hint={
              view.access.isHr
                ? 'Anställningsform, chef och semesterdagar. Personnummer och lön lagras inte här.'
                : 'Du ser dem du är närmaste chef för.'
            }
            action={
              view.access.isHr ? (
                <Link href="/personal/import" className={BTN_SECONDARY}>
                  <Icon name="upload" size={15} />
                  Importera från Excel
                </Link>
              ) : undefined
            }
          />
        </section>

        {listed.length === 0 ? (
          <EmptyState icon="idcard" title="Ingen är upplagd än" text="Lägg upp personalen nedan eller importera från Excel." />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {listed.map((r) => (
              <li key={r.userId}>
                <Link
                  href={`/personal/register/${r.userId}`}
                  className={`${CARD} flex h-full flex-col gap-4 p-5 transition hover:-translate-y-0.5 hover:border-strong hover:shadow-md hover:shadow-movexum-svart/10`}
                >
                  <div className="flex items-center gap-3">
                    <PersonBadge name={r.name} size={44} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold text-foreground">{r.name}</p>
                      <p className="truncate text-[13px] text-foreground-muted">{r.title || r.employmentLabel}</p>
                    </div>
                    {r.awayToday && <StatusChip tone="purple">Borta i dag</StatusChip>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <StatusChip>{r.employmentLabel}</StatusChip>
                    {r.employmentPct > 0 && r.employmentPct < 100 && <StatusChip>{r.employmentPct} %</StatusChip>}
                    {r.isHr && <StatusChip tone="blue">HR-ansvarig</StatusChip>}
                    {r.endDate && <StatusChip tone="yellow">Slutar {formatDateKey(r.endDate)}</StatusChip>}
                  </div>
                  <dl className="mt-auto grid grid-cols-2 gap-3 border-t border-default pt-4 text-[13px]">
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">Chef</dt>
                      <dd className="mt-0.5 truncate text-foreground">{r.managerName || 'Ingen angiven'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">Semester kvar</dt>
                      <dd className="mt-0.5 text-foreground">{r.vacationRemaining === null ? '–' : formatHrDays(r.vacationRemaining)}</dd>
                    </div>
                  </dl>
                </Link>
              </li>
            ))}
          </ul>
        )}

        {missing.length > 0 && (
          <section>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
              Har konto men saknas i registret ({missing.length})
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {missing.map((r) => (
                <li key={r.userId}>
                  <Link
                    href={`/personal/register/${r.userId}`}
                    className="flex items-center gap-3 rounded-2xl border border-dashed border-strong bg-canvas-subtle px-4 py-3 transition hover:bg-canvas-muted"
                  >
                    <PersonBadge name={r.name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-foreground">{r.name}</p>
                      <p className="truncate text-[12px] text-foreground-muted">{r.title || 'Inte upplagd'}</p>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-link">
                      <Icon name="plus" size={13} />
                      Lägg upp
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </HrShell>
  );
}
