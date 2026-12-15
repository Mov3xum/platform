'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/proto/Icon';
import { moveFinderIndex, searchStartups, type StartupFinderRow } from '@/lib/startup-finder';

interface Props {
  /** Alla bolag användaren får se (namn, fas, status) — inte bara tabellsidan. */
  startups: StartupFinderRow[];
  /** false när underlaget är kapat eller bara är tabellens sida. */
  complete: boolean;
}

/** Träffar som ritas åt gången — resten nås genom att skriva mer. */
const MAX_SHOWN = 40;

/**
 * Snabbsökningen överst på Startups: skriv några bokstäver, välj bolaget med
 * piltangenterna eller musen och öppna bolagskortet. Ersätter bolagsväljaren
 * som låg i sidmenyn.
 */
export function StartupFinder({ startups, complete }: Props) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const hits = useMemo(() => searchStartups(startups, query), [startups, query]);
  const shown = hits.slice(0, MAX_SHOWN);
  const searching = query.trim().length > 0;

  // "/" fokuserar sökfältet när man inte redan skriver någonstans.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      e.preventDefault();
      inputRef.current?.focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Håll den markerade raden synlig när man bläddrar med piltangenterna.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (shown.length === 0) return;
      e.preventDefault();
      setActive((i) => moveFinderIndex(i, e.key === 'ArrowDown' ? 1 : -1, shown.length));
    } else if (e.key === 'Enter') {
      const hit = shown[active];
      if (!hit) return;
      e.preventDefault();
      router.push(`/startups/${hit.id}`);
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      setQuery('');
      setActive(0);
    }
  }

  return (
    <section
      aria-label="Hitta bolag"
      className="rounded-2xl border border-default bg-surface focus-within:ring-2 focus-within:ring-movexum-pastell-lila dark:focus-within:ring-movexum-morklila"
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="text-foreground-subtle">
          <Icon name="search" size={16} />
        </span>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Sök bolag på namn, fas eller status…"
          aria-label="Sök bolag"
          role="combobox"
          aria-expanded={searching}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={searching && shown[active] ? `${listId}-${shown[active].id}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-lg bg-transparent px-1 py-1 text-[15px] text-foreground outline-none placeholder:text-foreground-subtle [&::-webkit-search-cancel-button]:hidden"
        />
        {searching ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setActive(0);
              inputRef.current?.focus();
            }}
            className="rounded-lg px-2 py-1 text-[12px] text-foreground-muted hover:bg-canvas-muted hover:text-foreground"
          >
            Rensa
          </button>
        ) : (
          <kbd className="hidden rounded-md border border-default bg-canvas-subtle px-1.5 py-0.5 text-[11px] text-foreground-subtle md:inline-block">
            /
          </kbd>
        )}
      </div>

      {searching && (
        <div className="border-t border-default">
          {shown.length === 0 ? (
            <p className="px-5 py-6 text-center text-[13px] text-foreground-muted">
              Inget bolag matchar ”{query.trim()}”.
              {!complete && ' Sökningen täcker inte hela portföljen just nu.'}
            </p>
          ) : (
            <>
              <ul ref={listRef} id={listId} role="listbox" className="max-h-[420px] overflow-y-auto py-1">
                {shown.map((s, i) => (
                  <li key={s.id} id={`${listId}-${s.id}`} role="option" aria-selected={i === active}>
                    <Link
                      href={`/startups/${s.id}`}
                      data-active={i === active}
                      onMouseEnter={() => setActive(i)}
                      className={`flex items-center gap-3 px-5 py-2.5 text-[13.5px] ${
                        i === active ? 'bg-canvas-muted' : ''
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{s.name}</span>
                      <span className="shrink-0 text-[12px] text-foreground-subtle">
                        {[s.phase, s.status].filter(Boolean).join(' · ')}
                      </span>
                      <span className={`shrink-0 text-foreground-subtle ${i === active ? '' : 'invisible'}`}>
                        <Icon name="arrow" size={13} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="border-t border-default px-5 py-2 text-[11.5px] text-foreground-subtle">
                {hits.length === 1 ? '1 träff' : `${hits.length} träffar`}
                {hits.length > shown.length && ` · visar de ${shown.length} första — skriv mer för att begränsa`}
                {!complete && ' · sökningen täcker inte hela portföljen just nu'}
                <span className="hidden md:inline"> · ↑ ↓ bläddrar, Enter öppnar</span>
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
