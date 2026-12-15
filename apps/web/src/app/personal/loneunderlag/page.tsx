import { redirect } from 'next/navigation';
import { formatDateKey, formatDateRange, formatHrDays, formatHrSek } from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { BTN_PRIMARY, BTN_SECONDARY, CARD, EmptyState, INPUT, IconTile, LABEL, Notice, StatusChip } from '@/components/hr/ui';
import { HrShell, loadHrPage } from '@/lib/hr/page.server';
import { loadPayrollView } from '@/lib/hr/flow-views.server';

export const dynamic = 'force-dynamic';

/**
 * Löneunderlag (CLAUDE.md § 72): godkänd frånvaro och godkända
 * friskvårdskvitton för en period. Bara HR-ansvariga. Plattformen räknar inte
 * lön — filen är underlaget till lönesystemet.
 */
export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const page = await loadHrPage();
  if (!page.ok) return page.node;
  const params = await searchParams;
  const view = await loadPayrollView(page.ctx, params.from, params.to);
  if (!view) redirect('/personal');
  const exportHref = `/api/personal/loneunderlag?from=${encodeURIComponent(view.from)}&to=${encodeURIComponent(view.to)}`;

  return (
    <HrShell access={page.access}>
      <div className="space-y-6">
        <section className={`${CARD} p-5`}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex items-start gap-3">
              <IconTile icon="wallet" tone="yellow" size="lg" />
              <div>
                <h2 className="text-lg font-semibold text-foreground">Löneunderlag</h2>
                <p className="text-[13px] text-foreground-muted">
                  Godkänd frånvaro och godkända friskvårdskvitton {formatDateRange(view.from, view.to)}.
                  {view.payrollSystem ? ` Lönesystem: ${view.payrollSystem}.` : ''}
                </p>
              </div>
            </div>
            <form method="get" className="flex flex-wrap items-end gap-3">
              <div>
                <label className={LABEL} htmlFor="pay-from">
                  Från
                </label>
                <input id="pay-from" name="from" type="date" className={INPUT} defaultValue={view.from} required />
              </div>
              <div>
                <label className={LABEL} htmlFor="pay-to">
                  Till
                </label>
                <input id="pay-to" name="to" type="date" className={INPUT} defaultValue={view.to} required />
              </div>
              <button type="submit" className={BTN_SECONDARY}>
                Visa
              </button>
              {!view.error && view.rows.length > 0 && (
                <a href={exportHref} className={BTN_PRIMARY}>
                  <Icon name="download" size={16} />
                  Ladda ned som fil
                </a>
              )}
            </form>
          </div>
        </section>

        {view.error && <Notice tone="orange">{view.error}</Notice>}

        <div className="grid gap-4 sm:grid-cols-3">
          <Stat icon="people" tone="blue" value={String(view.summary.people)} label="Personer med underlag" />
          <Stat icon="palm" tone="purple" value={formatHrDays(view.summary.absenceDays)} label="Frånvaro i perioden" />
          <Stat icon="receipt" tone="green" value={formatHrSek(view.summary.wellnessSek)} label="Friskvård att betala ut" />
        </div>

        {view.rows.length === 0 ? (
          <EmptyState icon="wallet" title="Inget underlag för perioden" text="Här visas godkänd frånvaro som överlappar perioden och kvitton som godkänts under den." />
        ) : (
          <section className={`${CARD} overflow-x-auto p-2`}>
            <table className="w-full min-w-[720px] text-left text-[13px]">
              <thead>
                <tr className="border-b border-default text-[11px] uppercase tracking-wide text-foreground-subtle">
                  <th className="px-3 py-2.5 font-semibold">Person</th>
                  <th className="px-3 py-2.5 font-semibold">Typ</th>
                  <th className="px-3 py-2.5 font-semibold">Vad</th>
                  <th className="px-3 py-2.5 font-semibold">Från</th>
                  <th className="px-3 py-2.5 font-semibold">Till</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Arbetsdagar</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Belopp</th>
                </tr>
              </thead>
              <tbody>
                {view.rows.map((row, index) => (
                  <tr key={index} className="border-b border-default last:border-0">
                    <td className="px-3 py-2.5 font-semibold text-foreground">{row.person}</td>
                    <td className="px-3 py-2.5">
                      <StatusChip tone={row.type === 'Frånvaro' ? 'purple' : 'green'}>{row.type}</StatusChip>
                    </td>
                    <td className="px-3 py-2.5 text-foreground">{row.detail}</td>
                    <td className="px-3 py-2.5 text-foreground-muted">{formatDateKey(row.from)}</td>
                    <td className="px-3 py-2.5 text-foreground-muted">{formatDateKey(row.to)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground">{row.days === null ? '' : formatHrDays(row.days)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground">{row.amountSek === null ? '' : formatHrSek(row.amountSek)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <p className="max-w-3xl text-[12px] leading-relaxed text-foreground-subtle">
          Underlaget visar vad som är godkänt i plattformen. Löneavdrag, sjuklön och semesterlön räknas i lönesystemet. Filen
          innehåller typ av frånvaro (även sjukfrånvaro) och ska bara lämnas till den som gör lönen. Varje nedladdning loggas.
        </p>
      </div>
    </HrShell>
  );
}

function Stat({ icon, tone, value, label }: { icon: string; tone: 'blue' | 'purple' | 'green'; value: string; label: string }) {
  return (
    <div className={`${CARD} flex items-center gap-3 p-4`}>
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0">
        <p className="font-heading text-xl font-semibold tabular-nums text-foreground">{value}</p>
        <p className="text-[12px] leading-tight text-foreground-muted">{label}</p>
      </div>
    </div>
  );
}
