import Link from 'next/link';
import { formatDateKey, formatDateRange, formatHrDays, formatHrSek } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { CARD, IconTile, Notice, PartCard, Ring, StatusChip, statusTone } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { visibleHrParts } from '@/lib/hr/parts';
import { loadOverview } from '@/lib/hr/views.server';
import { loadPartStatuses } from '@/lib/hr/flow-views.server';

export const dynamic = 'force-dynamic';

/**
 * Personal — översikten (CLAUDE.md § 72). Saldon, det som pågår och ett kort
 * per del av modulen. Allt läses i lagret; sidan visar bara den inloggades
 * egna uppgifter och antal.
 */
export default async function PersonalPage() {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const [view, partStatus] = await Promise.all([loadOverview(page.ctx), loadPartStatuses(page.ctx)]);
  const access = page.access;
  const parts = visibleHrParts(access);
  const firstName = view.me.name.split(/\s+/)[0] || view.me.name;
  const vacation = view.vacation;
  const wellness = view.wellness;

  const status: Record<string, string | undefined> = {
    ledighet: vacation ? `${formatHrDays(vacation.remaining)} kvar` : undefined,
    friskvard: wellness && wellness.allowance > 0 ? `${formatHrSek(wellness.remaining)} kvar` : undefined,
    team:
      view.awayToday.length === 0
        ? 'Alla på plats i dag'
        : `${view.awayToday.length} ${view.awayToday.length === 1 ? 'kollega' : 'kollegor'} borta i dag`,
    godkann: view.approvals > 0 ? `${view.approvals} väntar på dig` : 'Inget väntar',
    register: `${view.employees} ${view.employees === 1 ? 'person' : 'personer'} i registret`,
    loneunderlag: 'Föregående månad är förvald'
  };
  const badges: Record<string, number> = { godkann: view.approvals };
  for (const [key, value] of Object.entries(partStatus)) {
    status[key] = value.text;
    badges[key] = value.todo;
  }
  const todoTotal = Object.values(badges).reduce((n, v) => n + v, 0);

  return (
    <HrShell access={access}>
      <div className="space-y-6">
        {/* Hälsning och snabbval */}
        <section className="pb-2">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
                {formatDateKey(view.today, { weekday: true })}
              </p>
              <h2 className="mt-3 font-heading text-[34px] font-bold leading-[1.05] tracking-[-0.02em] text-foreground sm:text-[44px]">
                Hej {firstName}.
              </h2>
              <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-foreground-muted">
                {view.ongoing
                  ? `Du är anmäld som frånvarande sedan ${formatDateKey(view.ongoing.start, { year: false })}.`
                  : todoTotal > 0
                    ? `${todoTotal} ${todoTotal === 1 ? 'sak väntar' : 'saker väntar'} på dig. De är markerade på korten nedan.`
                    : 'Här har du din anställning på ett ställe: ledighet, friskvård, dokument och det som väntar på dig.'}
              </p>
              <div className="mt-4 flex flex-wrap gap-2 text-[12px] font-medium">
                {view.me.inRegister && (
                  <span className="rounded-full border border-default px-3 py-1 text-foreground-muted">{view.me.employmentLabel}</span>
                )}
                {view.me.startDate && (
                  <span className="rounded-full border border-default px-3 py-1 text-foreground-muted">
                    Anställd sedan {formatDateKey(view.me.startDate)}
                  </span>
                )}
                {view.me.managerName && (
                  <span className="rounded-full border border-default px-3 py-1 text-foreground-muted">Chef: {view.me.managerName}</span>
                )}
                {view.access.isHr && <span className="rounded-full border border-default px-3 py-1 text-foreground-muted">HR-ansvarig</span>}
              </div>
            </div>
            {view.me.inRegister && (
              <div className="flex flex-wrap gap-2">
                <QuickAction href="/personal/ledighet?ny=semester" icon="palm" label="Ansök om semester" primary />
                <QuickAction href="/personal/ledighet?ny=sjuk" icon="heart" label="Sjukanmäl dig" />
                {view.me.benefits && <QuickAction href="/personal/friskvard?ny=1" icon="receipt" label="Lämna in kvitto" />}
              </div>
            )}
          </div>
        </section>

        {!view.me.inRegister && (
          <Notice tone="blue" icon="idcard">
            <strong>Du finns inte i personalregistret ännu.</strong> Ledighet och friskvård visas när HR har lagt upp
            din anställning.
            {view.access.isHr && (
              <>
                {' '}
                <Link href="/personal/register" className="font-semibold underline">
                  Öppna personalregistret
                </Link>
              </>
            )}
          </Notice>
        )}
        {view.access.noHrManager && (
          <Notice tone="yellow">
            <strong>Ingen HR-ansvarig är utsedd.</strong> Ledningen utser HR-ansvariga under Inställningar. Tills dess
            går ansökningar utan chef till ledningen.
            {view.access.canSettings && (
              <>
                {' '}
                <Link href="/personal/installningar" className="font-semibold underline">
                  Öppna inställningarna
                </Link>
              </>
            )}
          </Notice>
        )}

        {/* Saldon */}
        {view.me.inRegister && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Link href="/personal/ledighet" className={`${CARD} flex items-center gap-5 p-5 transition hover:border-strong`}>
              {vacation ? (
                <>
                  <Ring value={Math.max(0, vacation.remaining)} max={Math.max(vacation.total, 1)} tone="blue">
                    <span className="font-heading text-2xl font-semibold tabular-nums text-foreground">
                      {formatHrDays(vacation.remaining).split(' ')[0]}
                    </span>
                    <span className="text-[11px] text-foreground-muted">dagar kvar</span>
                  </Ring>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
                      Semester {view.vacationYearLabel}
                    </p>
                    <p className="mt-1 text-sm text-foreground">
                      {formatHrDays(vacation.total)} totalt
                      {vacation.saved > 0 ? `, varav ${formatHrDays(vacation.saved)} sparade` : ''}
                    </p>
                    <p className="mt-1 text-[13px] text-foreground-muted">
                      {formatHrDays(vacation.taken)} uttagna · {formatHrDays(vacation.booked)} bokade
                      {vacation.pending > 0 ? ` · ${formatHrDays(vacation.pending)} väntar` : ''}
                    </p>
                  </div>
                </>
              ) : (
                <EmptyStat icon="palm" tone="blue" title="Semester" text="Gäller inte din anställningsform." />
              )}
            </Link>

            <Link href="/personal/friskvard" className={`${CARD} flex items-center gap-5 p-5 transition hover:border-strong`}>
              {wellness && wellness.allowance > 0 ? (
                <>
                  <Ring value={wellness.remaining} max={wellness.allowance} tone="green">
                    <span className="font-heading text-xl font-semibold tabular-nums text-foreground">
                      {formatHrSek(wellness.remaining).replace(/ kr$/, '')}
                    </span>
                    <span className="text-[11px] text-foreground-muted">kr kvar</span>
                  </Ring>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
                      Friskvård {wellness.year}
                    </p>
                    <p className="mt-1 text-sm text-foreground">{formatHrSek(wellness.allowance)} per år</p>
                    <p className="mt-1 text-[13px] text-foreground-muted">
                      {formatHrSek(wellness.approved)} godkänt
                      {wellness.pending > 0 ? ` · ${formatHrSek(wellness.pending)} väntar` : ''}
                    </p>
                  </div>
                </>
              ) : (
                <EmptyStat
                  icon="heart"
                  tone="green"
                  title="Friskvård"
                  text={wellness ? 'Beloppet är inte bestämt ännu.' : 'Gäller inte din anställningsform.'}
                />
              )}
            </Link>

            <div className={`${CARD} p-5`}>
              <div className="flex items-center gap-3">
                <IconTile icon="calendar" tone="purple" />
                <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">Min ledighet framåt</p>
              </div>
              {view.upcoming.length === 0 ? (
                <p className="mt-4 text-[13px] text-foreground-muted">Ingen ledighet inlagd.</p>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {view.upcoming.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">{a.kindLabel}</p>
                        <p className="truncate text-[12px] text-foreground-muted">
                          {a.end ? formatDateRange(a.start, a.end) : `Från ${formatDateKey(a.start)}`}
                        </p>
                      </div>
                      <StatusChip tone={statusTone(a.status)}>{a.statusLabel}</StatusChip>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* Delarna */}
        <div className="pt-4">
          <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Allt under Personal</h2>
          <div className="grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {parts.map((part) => (
              <PartCard
                key={part.key}
                href={part.href}
                icon={part.icon}
                tone={part.tone}
                title={part.title}
                text={part.text}
                status={status[part.key]}
                badge={badges[part.key] || undefined}
              />
            ))}
          </div>
        </div>
      </div>
    </HrShell>
  );
}

function QuickAction({ href, icon, label, primary = false }: { href: string; icon: string; label: string; primary?: boolean }) {
  return (
    <Link
      href={href}
      className={`inline-flex h-10 items-center gap-2 rounded-full px-4 text-[13.5px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
        primary
          ? 'bg-foreground text-foreground-inverse hover:opacity-85'
          : 'border border-default text-foreground hover:border-strong'
      }`}
    >
      <Icon name={icon} size={15} stroke={1.8} />
      {label}
    </Link>
  );
}

function EmptyStat({ icon, tone, title, text }: { icon: string; tone: 'blue' | 'green'; title: string; text: string }) {
  return (
    <>
      <IconTile icon={icon} tone={tone} size="lg" />
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">{title}</p>
        <p className="mt-1 text-[13px] text-foreground-muted">{text}</p>
      </div>
    </>
  );
}
