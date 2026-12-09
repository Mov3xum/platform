import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  TALENT_NEED_KINDS,
  TALENT_NEED_KIND_LABELS,
  type NeedDeadlineInfo,
  type TalentBoardDesign,
  type TalentNeedKind
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';

/**
 * Uppdragstorgets byggstenar (§ 54.7) — delas av de tre uppställningarna
 * (Kort, Lista, Delad vy). Ren presentation: sidan (`page.tsx`) räknar fram
 * `BoardItem` ur de publicerade behoven; inget här läser data. Modulen har
 * inget `'use client'` och kan importeras av både server- och
 * klientkomponenter (den delade vyn är en klientkomponent).
 */

export interface BoardTag {
  slug: string;
  label: string;
  /** Finns bland den inloggade studentens egna hashtags. */
  matched: boolean;
}

export interface BoardItem {
  id: string;
  /** Annonsens egen sida (där man söker). */
  href: string;
  kind: TalentNeedKind;
  kindLabel: string;
  title: string;
  company: string;
  description: string;
  tags: BoardTag[];
  /** "jan–jun 2027" */
  period: string;
  scope: string;
  /** "Gävle · Hybrid" */
  place: string;
  compensation: string;
  compensationNote: string;
  supervisor: boolean;
  deadline: NeedDeadlineInfo | null;
  isNew: boolean;
  /** Varför uppdraget passar den inloggade studenten (tom för besökare). */
  reasons: string[];
}

/** Chipfärg per typ av uppdrag — bara befintliga chipklasser (Movexums pasteller). */
const KIND_TONE: Record<TalentNeedKind, string> = {
  exjobb: 'mx-purple',
  praktik: 'mx-cyan',
  coop: 'mx-green',
  deltid: 'mx-copper',
  anstallning: 'mx-ink-chip',
  projekt: 'mx-yellow'
};

export function KindChip({ kind, label }: { kind: TalentNeedKind; label: string }) {
  return <span className={`mx-chip mx-torg-kind ${KIND_TONE[kind]}`}>{label}</span>;
}

/** Bolagets initial på en platta i typens färg — ger annonserna ett ansikte utan att kräva logotyper. */
export function CompanyMark({ company, kind }: { company: string; kind: TalentNeedKind }) {
  const initial = (company.trim()[0] ?? '?').toUpperCase();
  return (
    <span className={`mx-torg-mark mx-chip ${KIND_TONE[kind]}`} aria-hidden="true">
      {initial}
    </span>
  );
}

export function NewBadge() {
  return <span className="mx-torg-new">Nytt</span>;
}

export function DeadlinePill({ deadline, short = false }: { deadline: NeedDeadlineInfo | null; short?: boolean }) {
  if (!deadline) return null;
  const text = short ? deadline.label.replace('Sök senast ', '') : deadline.label;
  return (
    <span className="mx-torg-deadline" data-urgent={deadline.urgent ? 'true' : undefined} title={deadline.label}>
      <Icon name="clock" size={13} />
      <span>
        {text}
        {deadline.hint ? <span className="mx-torg-deadline-hint"> · {deadline.hint}</span> : null}
      </span>
    </span>
  );
}

export function TagList({ tags, max = 5 }: { tags: readonly BoardTag[]; max?: number }) {
  if (tags.length === 0) return null;
  // Studentens egna hashtags först — det är dem hen letar efter.
  const ordered = [...tags].sort((a, b) => Number(b.matched) - Number(a.matched));
  const shown = ordered.slice(0, max);
  const rest = ordered.length - shown.length;
  return (
    <span className="mx-torg-tags">
      {shown.map((t) => (
        <span key={t.slug} className="mx-torg-tag" data-matched={t.matched ? 'true' : undefined}>
          #{t.label}
        </span>
      ))}
      {rest > 0 ? <span className="mx-torg-tag mx-torg-tag-more">+{rest}</span> : null}
    </span>
  );
}

export function MetaLine({ item, withDeadline = false }: { item: BoardItem; withDeadline?: boolean }) {
  return (
    <span className="mx-torg-meta">
      <span>
        <Icon name="calendar" size={14} />
        {item.period}
      </span>
      <span>
        <Icon name="pin" size={14} />
        {item.place}
      </span>
      <span>
        <Icon name="briefcase" size={14} />
        {item.compensation}
      </span>
      {withDeadline && item.deadline ? <DeadlinePill deadline={item.deadline} /> : null}
    </span>
  );
}

export function MatchLine({ reasons }: { reasons: readonly string[] }) {
  if (reasons.length === 0) return null;
  return (
    <span className="mx-torg-match">
      <Icon name="star" size={13} />
      {reasons.join(' · ')}
    </span>
  );
}

// ── Sök och filter ──────────────────────────────────────────────────────────

export interface BoardQuery {
  base: string;
  kind: TalentNeedKind | null;
  q: string;
  design: TalentBoardDesign;
  defaultDesign: TalentBoardDesign;
}

/** Länk till torget med valt filter — sök och uppställning följer med. */
export function boardHref(query: BoardQuery, patch: { kind?: TalentNeedKind | null; q?: string } = {}): string {
  const kind = patch.kind === undefined ? query.kind : patch.kind;
  const q = patch.q === undefined ? query.q : patch.q;
  const params = new URLSearchParams();
  if (kind) params.set('typ', kind);
  if (q) params.set('q', q);
  if (query.design !== query.defaultDesign) params.set('design', query.design);
  const qs = params.toString();
  return `${query.base}${qs ? `?${qs}` : ''}#uppdrag`;
}

export function BoardSearch({ query }: { query: BoardQuery }) {
  return (
    <form method="get" action={query.base} className="mx-torg-search" role="search">
      <Icon name="search" size={16} />
      <input
        type="search"
        name="q"
        defaultValue={query.q}
        placeholder="Sök på ord, bolag, ort eller hashtag"
        aria-label="Sök bland uppdragen"
        maxLength={80}
        enterKeyHint="search"
      />
      {query.kind ? <input type="hidden" name="typ" value={query.kind} /> : null}
      {query.design !== query.defaultDesign ? <input type="hidden" name="design" value={query.design} /> : null}
      <button type="submit" className="mx-torg-search-btn">
        Sök
      </button>
    </form>
  );
}

export function BoardFilters({ query, counts, total }: { query: BoardQuery; counts: Record<TalentNeedKind, number>; total: number }) {
  const chip = (href: string, label: string, count: number, active: boolean, key: string) => (
    <Link key={key} href={href} className="mx-torg-filter" aria-current={active ? 'true' : undefined} scroll={false}>
      <span>{label}</span>
      <span className="mx-torg-filter-n">{count}</span>
    </Link>
  );
  return (
    <nav className="mx-torg-filters" aria-label="Typ av uppdrag">
      {chip(boardHref(query, { kind: null }), 'Alla', total, !query.kind, 'alla')}
      {TALENT_NEED_KINDS.filter((k) => counts[k] > 0 || query.kind === k).map((k) =>
        chip(boardHref(query, { kind: k }), SHORT_KIND_LABEL[k] ?? TALENT_NEED_KIND_LABELS[k], counts[k], query.kind === k, k)
      )}
    </nav>
  );
}

/** Kortare etiketter i filterraden (de långa står kvar i annonsen). */
const SHORT_KIND_LABEL: Partial<Record<TalentNeedKind, string>> = {
  deltid: 'Deltidsjobb',
  projekt: 'Projekt',
  coop: 'Co-op'
};

export function BoardCount({ query, shown }: { query: BoardQuery; shown: number }) {
  return (
    <p className="mx-torg-count" role="status">
      <strong>{shown}</strong> uppdrag
      {query.q ? (
        <>
          {' '}
          för ”{query.q}” ·{' '}
          <Link href={boardHref(query, { q: '' })} scroll={false}>
            Rensa sökningen
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function BoardEmpty({ query, hasAny }: { query: BoardQuery; hasAny: boolean }) {
  return (
    <div className="mx-torg-empty">
      {hasAny ? (
        <>
          <p>Inget uppdrag matchar ditt urval.</p>
          <Link href={`${query.base}${query.design !== query.defaultDesign ? `?design=${query.design}` : ''}#uppdrag`} className="mx-btn" scroll={false}>
            Visa alla uppdrag
          </Link>
        </>
      ) : (
        <p>Inga publicerade uppdrag just nu. Skapa en profil så kan bolagen hitta dig när något dyker upp.</p>
      )}
    </div>
  );
}

// ── Uppställning 1: Kort ────────────────────────────────────────────────────

export function BoardCards({ items }: { items: readonly BoardItem[] }) {
  return (
    <ul className="mx-torg-grid">
      {items.map((item) => (
        <li key={item.id}>
          <Link href={item.href} className="mx-torg-card">
            <span className="mx-torg-card-top">
              <KindChip kind={item.kind} label={item.kindLabel} />
              {item.isNew ? <NewBadge /> : null}
              <span className="mx-torg-grow" />
              <DeadlinePill deadline={item.deadline} short />
            </span>
            <span className="mx-torg-card-head">
              <CompanyMark company={item.company} kind={item.kind} />
              <span className="mx-torg-card-headtext">
                <span className="mx-torg-company">{item.company}</span>
                <h3 className="mx-torg-title">{item.title}</h3>
              </span>
            </span>
            <p className="mx-torg-desc">{item.description}</p>
            <TagList tags={item.tags} max={4} />
            <MatchLine reasons={item.reasons} />
            <span className="mx-torg-card-foot">
              <MetaLine item={item} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ── Uppställning 2: Lista ───────────────────────────────────────────────────

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="mx-torg-cell" data-label={label}>
      {children}
    </span>
  );
}

export function BoardList({ items }: { items: readonly BoardItem[] }) {
  return (
    <div className="mx-torg-rows">
      <div className="mx-torg-rowhead" aria-hidden="true">
        <span>Uppdrag</span>
        <span>Period</span>
        <span>Plats</span>
        <span>Ersättning</span>
        <span>Sök senast</span>
        <span />
      </div>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <Link href={item.href} className="mx-torg-row">
              <span className="mx-torg-row-main">
                <span className="mx-torg-row-top">
                  <KindChip kind={item.kind} label={item.kindLabel} />
                  {item.isNew ? <NewBadge /> : null}
                  <span className="mx-torg-grow" />
                  <span className="mx-torg-row-deadline">
                    <DeadlinePill deadline={item.deadline} short />
                  </span>
                </span>
                <h3 className="mx-torg-title">{item.title}</h3>
                <span className="mx-torg-company">{item.company}</span>
                <TagList tags={item.tags} max={3} />
                <MatchLine reasons={item.reasons} />
              </span>
              <Cell label="Period">
                <Icon name="calendar" size={14} />
                {item.period}
              </Cell>
              <Cell label="Plats">
                <Icon name="pin" size={14} />
                {item.place}
              </Cell>
              <Cell label="Ersättning">
                <Icon name="briefcase" size={14} />
                {item.compensation}
              </Cell>
              <span className="mx-torg-cell mx-torg-cell-deadline" data-label="Sök senast">
                {item.deadline ? <DeadlinePill deadline={item.deadline} short /> : <span className="mx-torg-dim">Löpande</span>}
              </span>
              <span className="mx-torg-chev" aria-hidden="true">
                <Icon name="chevron" size={16} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
