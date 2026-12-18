import Link from 'next/link';
import { escFilter } from '@/lib/pb-filter';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { PB_COLLECTIONS } from '@/lib/pocketbase-collections';
import { Chip } from '@/components/proto';
import { PageShell } from '@/components/PageShell';
import { buildInflodeTabs } from '../_tabs';
import { RailSection, RailStat, RailItem } from '@/components/PageRail';
import { ChecklistDots } from '@/components/events/ChecklistDots';
import { loadEventChecklists, type EventChecklistEventRow } from '@/lib/events/checklist.server';
import {
  EVENT_SIGNUP_STAGE_LABEL,
  eventPhase,
  eventSignupFunnel,
  stockholmWallClock,
  type EventFunnelStage,
  type EventSignup,
  type IncubatorEvent,
  type Role
} from '@platform/shared';

const STAGE_ACCENT: Record<EventFunnelStage, string> = {
  signup: '#121212',
  attended: '#828282',
  meeting: '#6138b5',
  application: '#d67e47',
  admitted: '#4a7d4a'
};

const MONTHS_SV = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];

/** "Sep 8" i svensk tid — servern kör i UTC, så getMonth()/getDate() vore fel runt midnatt. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const wc = stockholmWallClock(d);
  return `${MONTHS_SV[wc.month - 1]} ${wc.day}`;
}

function ageString(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diffDays = Math.floor((Date.now() - t) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return `om ${-diffDays}d`;
  if (diffDays < 30) return `${diffDays}d sen`;
  const m = Math.floor(diffDays / 30);
  if (m < 12) return `${m} mån sen`;
  return `${Math.floor(m / 12)} år sen`;
}

export default async function EventsPage() {
  const user = await requireUser();
  if (!hasRole(user.roles, ['admin', 'incubator_lead', 'coach', 'observer'])) {
    redirect('/chatt');
  }

  const pb = await getServerPb();
  let events: IncubatorEvent[] = [];
  let allSignups: EventSignup[] = [];

  try {
    const res = await pb.collection(PB_COLLECTIONS.events).getList<IncubatorEvent>(1, 100, {
      filter: `tenant = "${escFilter(user.tenant)}"`,
      sort: '-starts_at'
    });
    events = res.items;
  } catch {
    /* ignore */
  }

  // Fasen följer klockan (svensk tid), inte bara statusfältet: ett event som
  // var igår är avslutat även om ingen bytt från "live" — och "Live nu" visas
  // bara medan eventet faktiskt pågår.
  const now = new Date();
  const phaseOf = (e: IncubatorEvent) => eventPhase(e, now);
  const liveEvent = events.find((e) => phaseOf(e) === 'live') || null;
  const upcoming = events
    .filter((e) => phaseOf(e) === 'upcoming')
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
  const past = events.filter((e) => phaseOf(e) === 'completed').slice(0, 12);

  const funnelEvent = liveEvent || upcoming[0] || null;

  // Eventchecklistan (§ 73): kommande event + de 30 senaste dagarna. Personal
  // synkar stegen här (lazy), observer läser.
  const canManage = hasRole(user.roles, ['admin', 'incubator_lead', 'coach']);
  const recentCutoff = now.getTime() - 30 * 86_400_000;
  const checklistEvents = [
    ...(liveEvent ? [liveEvent] : []),
    ...upcoming,
    ...past.filter((e) => new Date(e.ends_at || e.starts_at).getTime() >= recentCutoff)
  ];
  const checklists = await loadEventChecklists(
    pb,
    { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles as Role[] },
    checklistEvents as unknown as EventChecklistEventRow[],
    { sync: canManage, now }
  );
  const checklistError = Array.from(checklists.values()).find((c) => c.error)?.error;
  const nextUp = [...(liveEvent ? [liveEvent] : []), ...upcoming];

  if (funnelEvent) {
    try {
      const sRes = await pb
        .collection(PB_COLLECTIONS.eventSignups)
        .getList<EventSignup>(1, 500, {
          filter: `tenant = "${escFilter(user.tenant)}" && event = "${escFilter(funnelEvent.id)}"`,
          fields: 'id,stage,event'
        });
      allSignups = sRes.items;
    } catch {
      /* ignore */
    }
  }

  const funnelData = eventSignupFunnel(allSignups).map((f) => ({
    ...f,
    label: EVENT_SIGNUP_STAGE_LABEL[f.stage],
    color: STAGE_ACCENT[f.stage]
  }));
  const maxCount = Math.max(1, ...funnelData.map((f) => f.count));
  const admittedTotal = funnelData[funnelData.length - 1].count;
  const cac = admittedTotal > 0 ? Math.round(100_000 / admittedTotal) : null;

  const totalLeads = events.reduce((s, e) => s + (e.leads_count || 0), 0);
  const totalAdmitted = events.reduce((s, e) => s + (e.admitted_count || 0), 0);

  const rail = (
    <>
      <RailSection label="Översikt">
        <div className="grid grid-cols-2 gap-2 px-2">
          <RailStat label="Events" value={events.length} />
          <RailStat label="Kommande" value={upcoming.length} />
          <RailStat label="Leads totalt" value={totalLeads} />
          <RailStat label="Antagna" value={totalAdmitted} />
        </div>
      </RailSection>

      {liveEvent && (
        <RailSection label="Live nu">
          <RailItem
            icon="spark"
            iconTone="success"
            title={liveEvent.name}
            meta={`${liveEvent.signups_count ?? 0} anmälda · ${liveEvent.attended_count ?? 0} incheckade`}
            href={`/inflode/events/${liveEvent.id}`}
          />
        </RailSection>
      )}

      <RailSection label="Kommande">
        {upcoming.length === 0 ? (
          <div className="px-2 py-4 text-center text-[12px] text-foreground-subtle">
            Inga kommande events.
          </div>
        ) : (
          upcoming.slice(0, 4).map((e) => (
            <RailItem
              key={e.id}
              icon="calendar"
              iconTone="brand"
              title={e.name}
              meta={`${shortDate(e.starts_at)} · ${e.signups_count ?? 0} anmälda`}
              href={`/inflode/events/${e.id}`}
            />
          ))
        )}
      </RailSection>
    </>
  );

  return (
    <PageShell
      title="Marknadsverktyg"
      tabs={buildInflodeTabs({
        canAccess: (id) => canAccessModuleForUser(user.roles, id, user.enabledModules)
      })}
      meta={<span className="text-[12px] text-foreground-subtle">Events · eventflöde, deltagare och tratt</span>}
      rightPanel={rail}
      actions={
        canManage ? (
          <div className="flex items-center gap-2">
            <Link href="/inflode/events/rutiner" className="inline-flex items-center justify-center rounded-full border border-default px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-canvas-subtle">
              Rutiner
            </Link>
            <Link
              href="/inflode/events/new"
              className="inline-flex items-center justify-center rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover"
            >
              + Nytt event
            </Link>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-6 py-6">
        <section>
          <h2 className="mb-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">
            Kommande event — kommunikationen steg för steg
          </h2>
          {checklistError && (
            <p className="mb-2 text-[12px]" style={{ color: 'var(--movexum-morkorange)' }} role="alert">
              {checklistError}
            </p>
          )}
          <div className="rounded-2xl border border-default bg-surface">
            {nextUp.length === 0 ? (
              <div className="px-5 py-8 text-center text-[13px] text-foreground-muted">
                Inga kommande events. {canManage && <Link href="/inflode/events/new" className="underline">Skapa ett</Link>}
              </div>
            ) : (
              <table className="w-full text-[13px]">
                <thead className="text-left">
                  <tr className="text-[10.5px] font-semibold uppercase tracking-wide text-foreground-subtle">
                    <th className="px-5 py-3">Event</th>
                    <th className="px-2 py-3">När</th>
                    <th className="px-2 py-3">Kommunikation</th>
                    <th className="px-2 py-3">Nästa steg</th>
                    <th className="px-2 py-3 text-right">Anmälda</th>
                  </tr>
                </thead>
                <tbody>
                  {nextUp.map((e) => {
                    const c = checklists.get(e.id);
                    const next = c?.summary.next ?? null;
                    return (
                      <tr key={e.id} className="border-t border-default">
                        <td className="px-5 py-3 font-medium text-foreground">
                          <Link href={`/inflode/events/${e.id}`} className="hover:underline">
                            {e.name}
                          </Link>
                          {phaseOf(e) === 'live' && (
                            <Chip variant="active" mono dot>
                              LIVE
                            </Chip>
                          )}
                        </td>
                        <td className="px-2 py-3 font-mono text-[12px] text-foreground-muted">{shortDate(e.starts_at)}</td>
                        <td className="px-2 py-3">{c ? <ChecklistDots steps={c.steps} summary={c.summary} /> : <span className="text-foreground-subtle">—</span>}</td>
                        <td className="px-2 py-3 text-[12px] text-foreground-muted">
                          {next ? (
                            <span className={next.state === 'late' ? 'text-movexum-morkorange' : undefined}>
                              {next.ruleName}
                              {next.state === 'late' ? ` · ${-next.daysLeft} d sen` : next.state === 'today' ? ' · i dag' : ` · om ${next.daysLeft} d`}
                            </span>
                          ) : c && c.steps.length > 0 ? (
                            'Allt klart'
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-2 py-3 text-right font-mono">{e.signups_count || 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {funnelEvent && (
          <section className="rounded-2xl border border-default bg-surface">
            <div className="flex items-center justify-between border-b border-default px-5 py-3">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">
                {funnelEvent.name} — konverteringstratt
              </span>
              <span className="font-mono text-[11px] text-foreground-subtle">
                {cac ? `CAC ~ ${cac.toLocaleString('sv-SE')} kr` : '—'}
              </span>
            </div>
            <div className="space-y-3 p-5">
              {funnelData.map((f, i) => {
                const widthPct = (f.count / maxCount) * 100;
                const conv =
                  i === 0 || funnelData[i - 1].count === 0
                    ? null
                    : Math.round((f.count / funnelData[i - 1].count) * 100);
                return (
                  <div key={f.stage}>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[13px] font-medium text-foreground">{f.label}</span>
                      <div className="flex items-center gap-2">
                        {conv != null && <Chip mono>{conv}%</Chip>}
                        <span className="font-mono text-[13px] font-semibold text-foreground tabular-nums">
                          {f.count}
                        </span>
                      </div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-canvas-muted">
                      <div
                        className="h-full transition-all"
                        style={{ width: `${widthPct}%`, background: f.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section>
          <h2 className="mb-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">
            Vilka events ger oss bolag?
          </h2>
          <div className="rounded-2xl border border-default bg-surface">
            {past.length === 0 ? (
              <div className="px-5 py-8 text-center text-[13px] text-foreground-muted">
                Inga avslutade events att rapportera än.
              </div>
            ) : (
              <table className="w-full text-[13px]">
                <thead className="text-left">
                  <tr className="text-[10.5px] font-semibold uppercase tracking-wide text-foreground-subtle">
                    <th className="px-5 py-3">Event</th>
                    <th className="px-2 py-3 text-right">Anmälda</th>
                    <th className="px-2 py-3 text-right">Leads</th>
                    <th className="px-2 py-3 text-right">Antagna</th>
                    <th className="px-2 py-3 text-right">CR</th>
                    <th className="px-2 py-3">Efterarbete</th>
                    <th className="px-5 py-3">Senast</th>
                  </tr>
                </thead>
                <tbody>
                  {past.map((e) => {
                    const s = e.signups_count || 0;
                    const adm = e.admitted_count || 0;
                    const cr = s > 0 ? Math.round((adm / s) * 100) : 0;
                    return (
                      <tr key={e.id} className="border-t border-default">
                        <td className="px-5 py-3 font-medium text-foreground">
                          <Link href={`/inflode/events/${e.id}`} className="hover:underline">
                            {e.name}
                          </Link>
                        </td>
                        <td className="px-2 py-3 text-right font-mono">{s}</td>
                        <td className="px-2 py-3 text-right font-mono">{e.leads_count || 0}</td>
                        <td className="px-2 py-3 text-right">
                          <Chip variant="green" mono>
                            {adm}
                          </Chip>
                        </td>
                        <td className="px-2 py-3 text-right font-mono">{cr}%</td>
                        <td className="px-2 py-3">
                          {checklists.get(e.id) ? (
                            <ChecklistDots steps={checklists.get(e.id)!.steps} summary={checklists.get(e.id)!.summary} />
                          ) : (
                            <span className="text-[11px] text-foreground-subtle">—</span>
                          )}
                        </td>
                        <td className="px-5 py-3 font-mono text-[11px] text-foreground-subtle">
                          {ageString(e.starts_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </PageShell>
  );
}
