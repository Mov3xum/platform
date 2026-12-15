import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { listForTenant } from '@/lib/pb.server';
import type { BoardPost } from '@/components/home/OrgPostList';
import { HomeFrontPage } from '@/components/home/HomeFrontPage';
import type { OmvarldSourceStatus } from '@/components/home/OmvarldFeed';
import type { HomeTabDef } from '@/components/home/HomeBoardTabs';
import { chatMarkdownToHtml } from '@/lib/safe-html';
import { listOrgPosts } from '@/lib/org-posts/data';
import { loadCompanyNews } from '@/lib/feed/activity-feed';
import { fetchWebFeedItems, listWebSources } from '@/lib/ai/web';
import { listAnnualWheelCategories } from '@/lib/annual-wheel/categories';
import { loadHomeInsights } from '@/lib/home/insights.server';
import type { HomeAgendaEntry, HomeWheel } from '@/lib/home/types';
import type { DashboardActivity } from '@/components/DashboardChat';
import {
  ORG_POST_AUTHOR_ROLES,
  SWEDISH_TIMEZONE,
  annualWheelItemDateRange,
  annualWheelHiddenOnHome,
  monthsForAnnualWheelItem,
  canRolesSeeOrgPost,
  homeTabFromSlug,
  isOrgPostExpired,
  isOrgPostScheduled,
  isPureStartupMember,
  mergeOmvarldItems,
  orgPostExcerpt,
  orgPostTabFor,
  parseHomeWindowDays,
  selectLiveOrgPosts,
  sortOrgPosts,
  stockholmDateKey,
  stockholmToday,
  swedishCount,
  swedishDateLine,
  swedishGreeting,
  type OrgPost,
  type OrgPostTab,
  type WebSourceKey
} from '@platform/shared';

export const dynamic = 'force-dynamic';

/**
 * Dashboard (CLAUDE.md § 37) — organisationens startsida efter inloggning.
 * Den här filen äger all IO: allt läses med användarens token (RLS, § 21) och
 * varje källa är fail-soft — en källa som inte svarar tar aldrig ned sidan.
 * Layouten ligger i `components/home/HomeFrontPage.tsx` och får bara färdig
 * data. Diagrammens underlag läses av `lib/home/insights.server.ts` (§ 37.7).
 * Ingen AI-inferens på sidan (riskklass n/a).
 */

/** Kalendern läser alltid en månad framåt — fönstret (7/14/30) byts i webbläsaren. */
const CALENDAR_DAYS = 30;

interface WheelRow {
  id: string;
  year?: number;
  title?: string;
  month?: number | null;
  day?: number | null;
  end_month?: number | null;
  end_day?: number | null;
  category?: string;
}

interface EventRow {
  id: string;
  name: string;
  type?: string;
  status?: string;
  starts_at: string;
  ends_at?: string;
  location?: string;
}

const OMVARLD_SOURCES: WebSourceKey[] = ['breakit', 'sifted', 'di_digital', 'vinnova', 'almi', 'eic'];

const EVENT_TYPE_LABEL: Record<string, string> = {
  pitch: 'Pitch',
  conference: 'Konferens',
  matching: 'Matchning',
  hack: 'Hack',
  mingle: 'Mingel',
  workshop: 'Workshop',
  other: 'Event'
};

function stockholmTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: SWEDISH_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit'
  }).format(d);
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysKey(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + delta));
}

function pbDate(d: Date): string {
  return d.toISOString().replace('T', ' ');
}

function toBoardPost(post: OrgPost, now: Date): BoardPost {
  return {
    ...post,
    bodyHtml: post.body ? chatMarkdownToHtml(post.body) : '',
    excerpt: orgPostExcerpt(post.body),
    scheduled: isOrgPostScheduled(post, now)
  };
}

export default async function HemPage({
  searchParams
}: {
  searchParams: Promise<{ flik?: string; dagar?: string }>;
}) {
  const user = await requireUser();
  if (isPureStartupMember(user.roles)) redirect('/min-oversikt');
  if (!canAccessModuleForUser(user.roles, 'hem', user.enabledModules)) redirect('/chatt');

  const { flik, dagar } = await searchParams;
  // "Så gör vi" är borttagen från Översikt (2026-09) — en gammal länk landar på anslagstavlan.
  const parsedTab = homeTabFromSlug(flik);
  const initialTab: OrgPostTab = parsedTab === 'instruction' ? 'board' : parsedTab;
  const windowDays = parseHomeWindowDays(dagar);

  const pb = await getServerPb();
  const now = new Date();
  const today = stockholmToday(now);
  const todayKey = stockholmDateKey(now);
  const year = today.getFullYear();
  const windowEndYear = new Date(year, today.getMonth(), today.getDate() + CALENDAR_DAYS).getFullYear();
  const yesterday = pbDate(new Date(now.getTime() - 86_400_000));

  // Paneler följer modulerna användaren når (samma kurering som sidmenyn, § 36.3).
  const can = (moduleId: string) => canAccessModuleForUser(user.roles, moduleId, user.enabledModules);
  const showWheel = can('arshjul');
  const showEvents = can('events');
  const access = { leads: can('inflode'), portfolio: can('startups'), goals: can('mal'), tasks: can('inkorg') };

  const [postsRes, feedRes, webRes, wheelRes, categoriesRes, eventsRes, insights] = await Promise.all([
    listOrgPosts(pb, user.tenant).catch(() => [] as OrgPost[]),
    // Bolagsnytt: bara människopublicerade nyheter om bolagen (§ 37.1).
    loadCompanyNews(pb, user.tenant, 6).catch(() => [] as DashboardActivity[]),
    fetchWebFeedItems(OMVARLD_SOURCES).catch(() => []),
    showWheel
      ? listForTenant<WheelRow>('annual_wheel_items', {
          // Fönstret (30 dagar) kan korsa årsskiftet → ta med nästa år vid behov.
          filter: windowEndYear > year ? `year = ${year} || year = ${windowEndYear}` : `year = ${year}`,
          perPage: 500
        }).catch(() => ({ items: [] as WheelRow[] }))
      : { items: [] as WheelRow[] },
    showWheel ? listAnnualWheelCategories(pb, user.tenant).catch(() => []) : [],
    showEvents
      ? pb
          .collection('incubator_events')
          .getList<EventRow>(1, 40, {
            filter: pb.filter('tenant = {:tenant} && status = "planned" && starts_at >= {:from}', {
              tenant: user.tenant,
              from: yesterday
            }),
            sort: 'starts_at',
            fields: 'id,name,type,status,starts_at,ends_at,location'
          })
          .catch(() => ({ items: [] as EventRow[] }))
      : { items: [] as EventRow[] },
    loadHomeInsights(pb, user, access, todayKey)
  ]);

  const allPosts = postsRes;
  const feed = feedRes;
  const webFeeds = webRes;
  const wheelRows = wheelRes.items;
  const categories = categoriesRes;
  const events = eventsRes.items;

  const canAuthor = hasRole(user.roles, ORG_POST_AUTHOR_ROLES);
  const live = selectLiveOrgPosts(allPosts, user.roles, now);
  const scheduled = canAuthor
    ? sortOrgPosts(
        allPosts.filter(
          (p) => isOrgPostScheduled(p, now) && !isOrgPostExpired(p, now) && canRolesSeeOrgPost(user.roles, p)
        )
      )
    : [];
  const visible = [...scheduled, ...live];
  const byTab: Record<OrgPostTab, BoardPost[]> = { board: [], instruction: [], training: [] };
  for (const p of visible) byTab[orgPostTabFor(p.kind)].push(toBoardPost(p, now));

  const tabs: HomeTabDef[] = [
    {
      id: 'board',
      label: 'Anslagstavla',
      icon: 'bell',
      count: byTab.board.length,
      description: 'Nyheter, information och sådant att fira — från Movexum till organisationen'
    },
    {
      id: 'training',
      label: 'Internutbildningar',
      icon: 'cap',
      count: byTab.training.length,
      description: 'Pass, guider och material för kollegorna — administreras via chatten'
    }
  ];

  const categoryLabel = new Map(categories.map((c) => [c.id, c.label]));
  // Kategorier som superadmin valt att INTE visa på Översikt (t.ex. Styrelse & VD)
  // filtreras bort innan tidslinjen byggs — de finns kvar i /arshjul (§ 30.3).
  const hiddenCategories = annualWheelHiddenOnHome(categories);
  const entries: HomeAgendaEntry[] = [];
  // Årshjulet i enkel form: hur många poster som pågår i varje månad i år.
  const wheelMonths = new Array<number>(12).fill(0);
  let wheelTotal = 0;
  let wheelUndated = 0;
  for (const r of wheelRows) {
    if (r.category && hiddenCategories.has(r.category)) continue;
    if ((typeof r.year === 'number' ? r.year : Number(r.year) || year) === year) {
      wheelTotal++;
      const months = monthsForAnnualWheelItem(r);
      if (months.length === 0) wheelUndated++;
      for (const m of months) wheelMonths[m - 1]++;
    }
    const range = annualWheelItemDateRange({
      year: typeof r.year === 'number' ? r.year : Number(r.year) || year,
      month: r.month,
      day: r.day,
      end_month: r.end_month,
      end_day: r.end_day
    });
    if (!range) continue;
    entries.push({
      id: `wheel-${r.id}`,
      title: r.title || '(namnlös)',
      startKey: dayKey(range.start),
      endKey: range.end ? dayKey(range.end) : undefined,
      source: 'arshjul',
      // Djuplänk: öppnar aktiviteten i sin helhet på /arshjul (inte bara sidan).
      href: `/arshjul?item=${encodeURIComponent(r.id)}`,
      meta: r.category ? categoryLabel.get(r.category) ?? r.category : undefined
    });
  }
  for (const e of events) {
    const start = new Date(e.starts_at);
    if (Number.isNaN(start.getTime())) continue;
    const end = e.ends_at ? new Date(e.ends_at) : null;
    entries.push({
      id: `event-${e.id}`,
      title: e.name,
      startKey: stockholmDateKey(start),
      endKey: end && !Number.isNaN(end.getTime()) ? stockholmDateKey(end) : undefined,
      time: stockholmTime(e.starts_at) || undefined,
      source: 'event',
      href: `/inflode/events/${e.id}`,
      meta: [EVENT_TYPE_LABEL[e.type ?? ''] ?? 'Event', e.location].filter(Boolean).join(' · ')
    });
  }
  // Bara det som pågår eller börjar inom kalenderns månad skickas till klienten.
  const horizonKey = addDaysKey(todayKey, CALENDAR_DAYS);
  const upcoming = entries.filter((e) => (e.endKey ?? e.startKey) >= todayKey && e.startKey < horizonKey);
  const weekKey = addDaysKey(todayKey, 7);
  const weekCount = upcoming.filter((e) => e.startKey < weekKey).length;
  const todayCount = upcoming.filter((e) => e.startKey <= todayKey).length;

  const omvarld = mergeOmvarldItems(
    webFeeds.filter((f) => f.ok).map((f) => ({ sourceKey: f.source, source: f.label, items: f.items })),
    18,
    4
  );
  const sourceDefs = new Map(listWebSources().map((src) => [src.key, src]));
  const omvarldSources: OmvarldSourceStatus[] = webFeeds.map((f) => {
    const def = sourceDefs.get(f.source);
    return {
      key: f.source,
      label: f.label,
      ok: f.ok,
      stale: f.stale,
      fetched_at: f.fetched_at,
      error: f.error,
      count: f.items.length,
      country: def?.country ?? 'EU',
      description: def?.description ?? '',
      covers: def?.covers ?? ''
    };
  });

  const wheel: HomeWheel | null = showWheel ? { year, months: wheelMonths, total: wheelTotal, undated: wheelUndated } : null;

  const firstName = user.name.split(' ')[0] || user.email;
  const hello = `${swedishGreeting(now)}, ${firstName}.`;
  const dateLine = swedishDateLine(now);

  // Dagens läge i korta led — bara det som faktiskt finns att säga.
  const brief: string[] = [];
  const showCalendar = showWheel || showEvents;
  if (showCalendar) {
    brief.push(todayCount > 0 ? `${swedishCount(todayCount, 'sak', 'saker')} på agendan idag` : 'Inget på agendan idag');
  }
  if (insights.tasks) {
    if (insights.tasks.overdue > 0) {
      brief.push(swedishCount(insights.tasks.overdue, 'försenad uppgift', 'försenade uppgifter'));
    } else if (insights.tasks.dueToday > 0) {
      brief.push(`${swedishCount(insights.tasks.dueToday, 'uppgift', 'uppgifter')} förfaller idag`);
    }
  }
  if (insights.leads) {
    const n = insights.leads.counts[insights.leads.counts.length - 1] ?? 0;
    if (n > 0) brief.push(`${swedishCount(n, 'nytt lead', 'nya leads')} idag`);
  }

  return (
    <HomeFrontPage
      hello={hello}
      dateLine={dateLine}
      brief={brief}
      insights={insights}
      wheel={wheel}
      calendar={showCalendar ? { entries: upcoming, todayKey, windowDays, weekCount } : null}
      tabs={tabs}
      initialTab={initialTab}
      byTab={byTab}
      userId={user.id}
      roles={user.roles}
      canAuthor={canAuthor}
      feed={feed}
      omvarld={omvarld}
      omvarldSources={omvarldSources}
    />
  );
}
