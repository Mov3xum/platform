import type { Metadata } from 'next';
import Link from 'next/link';
import {
  DEFAULT_TALENT_BOARD_DESIGN,
  TALENT_COMPENSATION_LABELS,
  TALENT_NEED_KIND_LABELS,
  TALENT_WORK_MODE_LABELS,
  cleanTalentSearch,
  countNeedsByKind,
  isNewTalentNeed,
  isTalentNeedKind,
  matchesTalentSearch,
  needDeadlineInfo,
  needPeriodShort,
  parseTalentBoardDesign,
  rankNeedsForStudent,
  stockholmDateKey
} from '@platform/shared';
import { listPublishedNeeds, tagLabel, type PublicTalentNeed } from '@/lib/talent/public';
import { loadTalentPublic } from './_data';
import { HowItWorks, PublicCard, TalentPublicShell } from './_shell';
import { BoardCards, BoardCount, BoardEmpty, BoardFilters, BoardList, BoardSearch, type BoardItem, type BoardQuery } from './_board';
import { BoardSplit } from './BoardSplit';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ tenant: string }> }): Promise<Metadata> {
  const { tenant } = await params;
  return { title: `Studenter & talang · ${tenant}`, robots: { index: false } };
}

/**
 * Uppdragstorget — publik tavla med publicerade behov (§ 54, § 54.7).
 * Inloggad student får dem sorterade mot sin profil. Tre uppställningar
 * (`?design=kort|lista|delad`) delar sök, filter och annonsdata.
 */
export default async function TalentBoardPage({
  params,
  searchParams
}: {
  params: Promise<{ tenant: string }>;
  searchParams: Promise<{ typ?: string; q?: string; design?: string; borttagen?: string }>;
}) {
  const { tenant } = await params;
  const { typ, q: rawQ, design: rawDesign, borttagen } = await searchParams;
  const { resolved, branding, student, vocabulary } = await loadTalentPublic(tenant);
  const { items, error } = await listPublishedNeeds(resolved);
  const base = `/s/${encodeURIComponent(resolved.tenant.slug)}`;
  const labels = (slug: string) => tagLabel(vocabulary, slug);
  const today = stockholmDateKey(new Date());

  const query: BoardQuery = {
    base,
    kind: isTalentNeedKind(typ) ? typ : null,
    q: cleanTalentSearch(rawQ),
    design: parseTalentBoardDesign(rawDesign),
    defaultDesign: DEFAULT_TALENT_BOARD_DESIGN
  };

  // Sökningen gäller alla typer, så filterknapparnas siffror visar vad som finns kvar per typ.
  const searched = items.filter((n) => matchesTalentSearch(n, query.q, labels));
  const counts = countNeedsByKind(searched);
  const filtered = query.kind ? searched.filter((n) => n.kind === query.kind) : searched;

  const ranked = student
    ? rankNeedsForStudent(student, filtered.map((n) => ({ ...n, status: 'published' as const })), { limit: 500 })
    : null;
  const byId = new Map(filtered.map((n) => [n.id, n]));
  const ordered: Array<{ need: PublicTalentNeed; matched: ReadonlySet<string>; reasons: string[] }> = ranked
    ? ranked.flatMap((r) => {
        const need = byId.get(r.item.id);
        return need ? [{ need, matched: new Set(r.matchedTags), reasons: r.reasons }] : [];
      })
    : filtered.map((need) => ({ need, matched: new Set<string>(), reasons: [] }));

  const boardItems: BoardItem[] = ordered.map(({ need, matched, reasons }) => ({
    id: need.id,
    href: `${base}/behov/${need.id}`,
    kind: need.kind,
    kindLabel: TALENT_NEED_KIND_LABELS[need.kind],
    title: need.title,
    company: need.company,
    description: need.description,
    tags: need.tags.map((slug) => ({ slug, label: labels(slug), matched: matched.has(slug) })),
    period: needPeriodShort(need),
    scope: need.scope,
    place: [need.location, TALENT_WORK_MODE_LABELS[need.work_mode]].filter(Boolean).join(' · '),
    compensation: TALENT_COMPENSATION_LABELS[need.compensation],
    compensationNote: need.compensation_note,
    supervisor: need.supervisor,
    deadline: needDeadlineInfo(need.deadline, today),
    isNew: isNewTalentNeed(need.published_at, today),
    // Raden "passar dig" visas bara när minst en hashtag stämmer, och bara med det som talar för uppdraget.
    reasons: matched.size > 0 ? reasons.filter((r) => !r.startsWith('söker inte')) : []
  }));

  const companies = new Set(items.map((n) => n.company)).size;
  const hasResults = boardItems.length > 0;

  return (
    <TalentPublicShell
      tenant={resolved.tenant}
      branding={branding}
      student={student}
      active="behov"
      wide
      eyebrow={`UPPDRAGSTORGET · ${resolved.tenant.name.toUpperCase()}`}
      title={student ? `Uppdrag som passar dig, ${student.first_name}` : 'Exjobb, praktik och jobb hos startups i inkubatorn'}
      body={
        student
          ? 'Sorterat efter hur väl uppdragen matchar dina hashtags och vad du söker. Bolaget ser din profil först när du själv söker.'
          : 'Bolagen i inkubatorn söker studenter för exjobb, praktik, Co-op, deltidsjobb och anställning. Titta runt, eller skapa en profil så sorteras uppdragen efter vad som passar dig.'
      }
      actions={
        student ? null : (
          <>
            <Link href={`${base}/registrera`} className="mx-btn mx-primary mx-torg-cta">
              Skapa profil
            </Link>
            <Link href={`${base}/logga-in`} className="mx-btn mx-torg-cta">
              Jag har redan en profil
            </Link>
            {items.length > 0 ? (
              <span className="mx-torg-hero-stat">
                <strong>{items.length}</strong> uppdrag hos <strong>{companies}</strong> bolag just nu
              </span>
            ) : null}
          </>
        )
      }
      aside={student ? undefined : <HowItWorks />}
    >
      {borttagen ? (
        <PublicCard>
          <p style={{ margin: 0 }}>Din profil är borttagen. Tack för den här gången — du är välkommen tillbaka när som helst.</p>
        </PublicCard>
      ) : null}

      <section id="uppdrag" className="mx-torg" data-design={query.design} aria-label="Uppdrag">
        {error ? (
          <div className="mx-torg-empty">
            <p>{error}</p>
          </div>
        ) : query.design === 'lista' ? (
          <>
            <aside className="mx-torg-side">
              <BoardSearch query={query} />
              <BoardFilters query={query} counts={counts} total={searched.length} />
            </aside>
            <div className="mx-torg-main">
              <BoardCount query={query} shown={boardItems.length} />
              {hasResults ? <BoardList items={boardItems} /> : <BoardEmpty query={query} hasAny={items.length > 0} />}
            </div>
          </>
        ) : (
          <>
            <div className="mx-torg-bar">
              <BoardSearch query={query} />
              <BoardFilters query={query} counts={counts} total={searched.length} />
            </div>
            <BoardCount query={query} shown={boardItems.length} />
            {!hasResults ? (
              <BoardEmpty query={query} hasAny={items.length > 0} />
            ) : query.design === 'delad' ? (
              <BoardSplit items={boardItems} canApply={Boolean(student)} />
            ) : (
              <BoardCards items={boardItems} />
            )}
          </>
        )}
      </section>
    </TalentPublicShell>
  );
}
