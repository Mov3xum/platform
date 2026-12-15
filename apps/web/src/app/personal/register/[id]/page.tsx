import { notFound } from 'next/navigation';
import { formatDateKey, formatHrDays, formatHrSek, isHrId } from '@platform/shared';
import {
  BackLink,
  CARD,
  CardTitle,
  EmptyState,
  HR_TONE_VAR,
  PersonBadge,
  SegmentBar,
  StatusChip
} from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadEmployee } from '@/lib/hr/views.server';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import { EmployeeForm } from './EmployeeForm';
import { EmployeeAbsences } from './EmployeeAbsences';

export const dynamic = 'force-dynamic';

/** En person i registret (CLAUDE.md § 72): personen själv, närmaste chef eller HR. */
export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const { id } = await params;
  if (!isHrId(id)) notFound();
  const view = await loadEmployee(page.ctx, id);
  if (!view) notFound();
  const record = view.record;
  const vacation = view.vacation;

  return (
    <HrShell access={page.access}>
      <CrumbLabels labels={{ [`/personal/register/${id}`]: view.person.name, '/personal/register': 'Personalregister' }} />
      <div className="space-y-6">
        <BackLink href="/personal/register">Personalregistret</BackLink>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="min-w-0 space-y-6">
            <section className={`${CARD} p-5`}>
              <div className="flex items-center gap-4">
                <PersonBadge name={view.person.name} size={60} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-heading text-2xl font-semibold text-foreground">{view.person.name}</h2>
                  <p className="text-[13px] text-foreground-muted">{view.person.title || 'Ingen titel angiven'}</p>
                </div>
              </div>
              {record ? (
                <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-default pt-5 text-[13px] sm:grid-cols-4">
                  <Fact label="Anställningsform" value={view.employmentLabel} />
                  <Fact label="Omfattning" value={`${record.employmentPct} %`} />
                  <Fact label="Anställd sedan" value={record.startDate ? formatDateKey(record.startDate) : 'Inte angivet'} />
                  <Fact label="Chef" value={view.managerName || 'Ingen angiven'} />
                  {record.endDate && <Fact label="Slutar" value={formatDateKey(record.endDate)} />}
                </dl>
              ) : (
                <p className="mt-4 text-[13px] text-foreground-muted">Personen är inte upplagd i registret ännu.</p>
              )}
            </section>

            {vacation && (
              <section className={`${CARD} p-5`}>
                <CardTitle
                  icon="palm"
                  tone="blue"
                  title={`Semester ${view.vacationYearLabel}`}
                  hint={`${formatHrDays(vacation.entitled)} för året${vacation.saved > 0 ? ` + ${formatHrDays(vacation.saved)} sparade` : ''}`}
                  action={<StatusChip tone={vacation.remaining < 0 ? 'orange' : 'blue'}>{formatHrDays(vacation.remaining)} kvar</StatusChip>}
                />
                <div className="mt-5">
                  <SegmentBar
                    total={vacation.total}
                    segments={[
                      { value: vacation.taken, color: HR_TONE_VAR.ink, label: `Uttaget ${formatHrDays(vacation.taken)}` },
                      { value: vacation.booked, color: HR_TONE_VAR.blue, label: `Bokat ${formatHrDays(vacation.booked)}` },
                      { value: vacation.pending, color: HR_TONE_VAR.yellow, label: `Väntar ${formatHrDays(vacation.pending)}` }
                    ]}
                  />
                </div>
                {!vacation.savedKnown && (
                  <p className="mt-3 text-[12px] text-foreground-subtle">Sparade dagar är inte angivna för året och räknas som 0.</p>
                )}
              </section>
            )}

            {view.wellness && view.wellness.allowance > 0 && (
              <section className={`${CARD} p-5`}>
                <CardTitle
                  icon="heart"
                  tone="green"
                  title={`Friskvård ${view.wellness.year}`}
                  hint={`${formatHrSek(view.wellness.approved)} godkänt av ${formatHrSek(view.wellness.allowance)}`}
                  action={<StatusChip tone="green">{formatHrSek(view.wellness.remaining)} kvar</StatusChip>}
                />
              </section>
            )}

            <section>
              <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Ledighet och frånvaro</h2>
              {view.absences.length === 0 ? (
                <EmptyState icon="calendar" title="Ingen frånvaro registrerad" />
              ) : (
                <EmployeeAbsences absences={view.absences} today={view.today} />
              )}
            </section>
          </div>

          <aside className="min-w-0">
            {view.canEdit ? (
              <EmployeeForm
                person={view.person}
                record={record}
                people={view.people.filter((p) => p.id !== view.person.id)}
                vacationYear={view.vacationYear}
                defaultVacationDays={view.defaultVacationDays}
              />
            ) : (
              <section className={`${CARD} p-5`}>
                <CardTitle icon="lock" tone="ink" title="Bara HR ändrar uppgifterna" hint="Hör av dig till HR om något inte stämmer." />
              </section>
            )}
          </aside>
        </div>
      </div>
    </HrShell>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">{label}</dt>
      <dd className="mt-0.5 text-foreground">{value}</dd>
    </div>
  );
}
