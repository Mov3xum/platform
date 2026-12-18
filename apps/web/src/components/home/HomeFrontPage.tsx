import Link from 'next/link';
import { PageShell } from '@/components/PageShell';
import { Icon } from '@/components/proto/Icon';
import { OrgPostList, type BoardPost } from '@/components/home/OrgPostList';
import { CompanyNews } from '@/components/home/CompanyNews';
import { HomeBoardTabs, type HomeTabDef } from '@/components/home/HomeBoardTabs';
import { OmvarldFeed, type OmvarldSourceStatus } from '@/components/home/OmvarldFeed';
import { AutoRefresh } from '@/components/home/AutoRefresh';
import { HomeCalendar } from '@/components/home/HomeCalendar';
import { MyDay } from '@/components/home/MyDay';
import { HomeInsights } from '@/components/home/insights/HomeInsights';
import { Panel } from '@/components/home/insights/Panel';
import { TipNewsletterButton } from '@/components/content/TipNewsletterButton';
import type { DashboardActivity } from '@/components/DashboardChat';
import type { HomeAgendaEntry, HomeInsightsData, HomeWheel } from '@/lib/home/types';
import type { HomeWindowDays, OmvarldItem, OrgPostTab, Role } from '@platform/shared';

/**
 * Dashboard-layouten (CLAUDE.md § 37) — ren presentation av redan laddad,
 * RLS-filtrerad data (`page.tsx` äger all IO). Uppifrån och ned:
 *
 *   1. Hälsning, dagens läge och periodväljaren som styr allt under den.
 *   2. Nyckeltal med gnistlinjer.
 *   3. Trenddiagram (inflöde · fasbyten) bredvid Min dag.
 *   4. Kalendern (årshjul + event) i full bredd.
 *   5. Portföljen per programsteg · årshjulet i enkel form · målens läge.
 *   6. Pulskartan (aktivitet per dag, ett år).
 *   7. Nyhetsflödena: Från Movexum (anslagstavla · internutbildningar),
 *      Bolagsnytt och Omvärld.
 *
 * Paneler för moduler användaren inte når utelämnas och raden fylls av de
 * övriga. Ingen AI-inferens.
 */

export interface HomeFrontPageProps {
  hello: string;
  dateLine: string;
  brief: string[];
  insights: HomeInsightsData;
  /** Årshjulet i enkel form; null när användaren inte når årshjulet. */
  wheel: HomeWheel | null;
  /** null när användaren varken når årshjulet eller events. */
  calendar: { entries: HomeAgendaEntry[]; todayKey: string; windowDays: HomeWindowDays; weekCount: number } | null;
  tabs: HomeTabDef[];
  initialTab: OrgPostTab;
  byTab: Record<OrgPostTab, BoardPost[]>;
  userId: string;
  roles: Role[];
  canAuthor: boolean;
  feed: DashboardActivity[];
  omvarld: OmvarldItem[];
  omvarldSources: OmvarldSourceStatus[];
}

export function HomeFrontPage({
  hello,
  dateLine,
  brief,
  insights,
  wheel,
  calendar,
  tabs,
  initialTab,
  byTab,
  userId,
  roles,
  canAuthor,
  feed,
  omvarld,
  omvarldSources
}: HomeFrontPageProps) {
  const todayEntries = calendar
    ? calendar.entries.filter((e) => e.startKey <= calendar.todayKey && (e.endKey ?? e.startKey) >= calendar.todayKey)
    : [];

  return (
    <PageShell title="" scroll={false} noPad>
      <AutoRefresh />
      <div className="flex min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1760px] space-y-4 px-4 pb-16 pt-5 sm:space-y-5 sm:px-6 lg:px-8">
          <HomeInsights
            hello={hello}
            dateLine={dateLine}
            brief={brief}
            data={insights}
            agendaCount={calendar ? calendar.weekCount : null}
            wheel={wheel}
            side={<MyDay today={todayEntries} tasks={insights.tasks} showAgenda={calendar !== null} />}
            calendar={
              calendar ? (
                <HomeCalendar entries={calendar.entries} todayKey={calendar.todayKey} initialDays={calendar.windowDays} />
              ) : null
            }
          />

          <div className="grid grid-cols-1 gap-4 sm:gap-5 xl:grid-cols-12">
            {/* ── Från Movexum ──────────────────────────────────────────── */}
            <Panel eyebrow="Från Movexum" className="xl:col-span-12 2xl:col-span-6" bodyClassName="!pt-2">
              <HomeBoardTabs
                tabs={tabs}
                initial={initialTab}
                panels={{
                  board: (
                    <OrgPostList
                      posts={byTab.board}
                      userId={userId}
                      roles={roles}
                      canAuthor={canAuthor}
                      variant="board"
                      newKind="news"
                      kinds={['news', 'notice', 'celebration']}
                      newLabel="Nytt inlägg"
                      emptyText={
                        canAuthor
                          ? 'Inget på anslagstavlan än. Skriv det första inlägget — en nyhet, praktisk info eller något att fira.'
                          : 'Inget på anslagstavlan än.'
                      }
                    >
                      {/* Nyhetsbrevsinkorgen (§ 74): tipsa direkt från anslagstavlan. */}
                      <div className="mb-4 text-[12.5px]">
                        <TipNewsletterButton variant="link" />
                      </div>
                    </OrgPostList>
                  ),
                  training: (
                    <OrgPostList
                      posts={byTab.training}
                      userId={userId}
                      roles={roles}
                      canAuthor={canAuthor}
                      variant="board"
                      newKind="training"
                      kinds={['training']}
                      newLabel="Ny internutbildning"
                      emptyText="Inga internutbildningar upplagda än. Be chatten: ”Lägg upp en internutbildning om GDPR i coachning på torsdag med länk till materialet.”"
                    >
                      <p className="mb-4 flex max-w-[60ch] items-start gap-3 text-[12.5px] leading-relaxed text-foreground-muted">
                        <Icon name="sparkle" size={13} className="mt-0.5 shrink-0 text-brand" />
                        <span>
                          Den här avdelningen sköts via{' '}
                          <Link href="/chatt" className="font-semibold text-link underline decoration-link/30 underline-offset-4 hover:decoration-link">
                            chatten
                          </Link>
                          : be den lägga upp, uppdatera, fästa eller låta en internutbildning utgå. Allt loggas i
                          aktivitetsloggen och kan även redigeras här.
                        </span>
                      </p>
                    </OrgPostList>
                  )
                }}
              />
            </Panel>

            {/* ── Nyhetsflöden: Bolagsnytt och Omvärld ──────────────────── */}
            <Panel
              eyebrow="Portföljen"
              title="Bolagsnytt"
              description="Nyheter om bolagen, publicerade av teamet"
              href="/aktivitet"
              linkLabel="Hela loggen"
              className="xl:col-span-6 2xl:col-span-3"
            >
              <CompanyNews feed={feed} />
            </Panel>
            <Panel
              eyebrow="Omvärld"
              title="Startups, finansiering & utlysningar"
              description="Live från EU-baserade källor"
              className="xl:col-span-6 2xl:col-span-3"
            >
              <OmvarldFeed items={omvarld} sources={omvarldSources} max={7} />
            </Panel>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
