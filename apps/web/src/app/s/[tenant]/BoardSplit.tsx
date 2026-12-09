'use client';

import Link from 'next/link';
import { useState, type MouseEvent } from 'react';
import { CompanyMark, DeadlinePill, KindChip, MatchLine, NewBadge, TagList, type BoardItem } from './_board';
import { Icon } from '@/components/proto/Icon';

/** Från den här bredden visas annonsen bredvid listan; under den leder ett tryck till annonsens sida. */
const SPLIT_QUERY = '(min-width: 1024px)';

/**
 * Uppställning 3: Delad vy (§ 54.7). Listan till vänster, vald annons i sin
 * helhet till höger — man läser flera uppdrag utan att lämna sidan. Varje
 * rad är en vanlig länk till annonsens sida: utan JavaScript och på mobil
 * (där panelen inte får plats) fungerar den som en länk, på bred skärm
 * byter klicket bara vald annons.
 */
export function BoardSplit({ items, canApply }: { items: readonly BoardItem[]; canApply: boolean }) {
  const [selectedId, setSelectedId] = useState<string | null>(items[0]?.id ?? null);
  // Finns den valda annonsen inte kvar efter ett nytt urval (filter/sök) visas den första.
  const selected = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  function pick(e: MouseEvent<HTMLAnchorElement>, id: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (typeof window === 'undefined' || !window.matchMedia(SPLIT_QUERY).matches) return;
    e.preventDefault();
    setSelectedId(id);
  }

  if (!selected) return null;

  return (
    <div className="mx-torg-split">
      <ul className="mx-torg-picks" aria-label="Uppdrag">
        {items.map((item) => (
          <li key={item.id}>
            <Link href={item.href} className="mx-torg-pick" aria-current={item.id === selected.id ? 'true' : undefined} onClick={(e) => pick(e, item.id)}>
              <span className="mx-torg-card-top">
                <KindChip kind={item.kind} label={item.kindLabel} />
                {item.isNew ? <NewBadge /> : null}
                <span className="mx-torg-grow" />
                <DeadlinePill deadline={item.deadline} short />
              </span>
              <h3 className="mx-torg-title">{item.title}</h3>
              <span className="mx-torg-company">
                {item.company} · {item.place}
              </span>
              <span className="mx-torg-pick-extra">
                <span className="mx-torg-meta">
                  <span>
                    <Icon name="calendar" size={14} />
                    {item.period}
                  </span>
                  <span>
                    <Icon name="briefcase" size={14} />
                    {item.compensation}
                  </span>
                </span>
                <TagList tags={item.tags} max={3} />
              </span>
              <MatchLine reasons={item.reasons} />
            </Link>
          </li>
        ))}
      </ul>

      <article className="mx-torg-detail" aria-live="polite" key={selected.id}>
        <header className="mx-torg-detail-head">
          <CompanyMark company={selected.company} kind={selected.kind} />
          <div className="mx-torg-detail-headtext">
            <span className="mx-torg-card-top">
              <KindChip kind={selected.kind} label={selected.kindLabel} />
              {selected.isNew ? <NewBadge /> : null}
              <DeadlinePill deadline={selected.deadline} />
            </span>
            <h2 className="mx-torg-detail-title">{selected.title}</h2>
            <span className="mx-torg-company">{selected.company}</span>
          </div>
        </header>
        <dl className="mx-torg-facts">
          <div>
            <dt>Period</dt>
            <dd>{selected.period}</dd>
          </div>
          {selected.scope ? (
            <div>
              <dt>Omfattning</dt>
              <dd>{selected.scope}</dd>
            </div>
          ) : null}
          <div>
            <dt>Plats</dt>
            <dd>{selected.place}</dd>
          </div>
          <div>
            <dt>Ersättning</dt>
            <dd>
              {selected.compensation}
              {selected.compensationNote ? ` — ${selected.compensationNote}` : ''}
            </dd>
          </div>
          {selected.supervisor ? (
            <div>
              <dt>Handledning</dt>
              <dd>Handledare på bolaget</dd>
            </div>
          ) : null}
        </dl>
        <p className="mx-torg-detail-body">{selected.description}</p>
        <TagList tags={selected.tags} max={12} />
        <MatchLine reasons={selected.reasons} />
        <footer className="mx-torg-detail-foot">
          <Link href={selected.href} className="mx-btn mx-primary mx-torg-cta">
            {canApply ? 'Sök uppdraget' : 'Läs mer och sök'}
            <Icon name="arrow" size={14} />
          </Link>
          {!canApply ? <span className="mx-torg-dim">Du söker med en profil — den tar två minuter att skapa.</span> : null}
        </footer>
      </article>
    </div>
  );
}
