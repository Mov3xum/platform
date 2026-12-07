'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { LABEL } from './ui';

/**
 * Kommunikationsportalens avsnitt som hopfällda boxar (CLAUDE.md § 62.10).
 * Alla avsnitt syns direkt som minimerade boxar; innehållet fälls ut vid
 * klick. Tre designer att välja mellan (sparas per webbläsare):
 *
 *  - kort   — rutnät av kort; det öppnade kortet växer till full bredd och
 *             lägger sig överst (inga hål i rutnätet)
 *  - flikar — en rad kompakta boxar som följer med, ett avsnitt i taget under
 *  - lista  — staplade rader, flera kan vara öppna samtidigt
 *
 * Innehållet monteras först när avsnittet öppnats (bilder laddas inte i
 * onödan) och ligger sedan kvar, så formulär inte tappar det man skrivit.
 */

export type DeckDesign = 'kort' | 'flikar' | 'lista';

export interface DeckSection {
  id: string;
  title: string;
  text: string;
  /** Kort lägesrad i den minimerade boxen, t.ex. "9 mallar". */
  meta?: string;
  /** Brand-token (utan prefix) för glöd och markering, t.ex. "bla". */
  accent: string;
  /** Brand-tokens som små färgprickar i boxen (varumärkesavsnittet). */
  swatches?: string[];
  content: ReactNode;
}

const DESIGNS: Array<{ id: DeckDesign; label: string }> = [
  { id: 'kort', label: 'Kort' },
  { id: 'flikar', label: 'Flikar' },
  { id: 'lista', label: 'Lista' }
];
const STORAGE_KEY = 'movexum-comm-design';
const SETTLE_MS = 480;

function isDesign(v: unknown): v is DeckDesign {
  return v === 'kort' || v === 'flikar' || v === 'lista';
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Glöden följer pekaren: positionen skrivs som CSS-variabler på boxen. */
function trackPointer(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx-deck-x', `${e.clientX - r.left}px`);
  el.style.setProperty('--mx-deck-y', `${e.clientY - r.top}px`);
}

function Chevron({ open, plus }: { open: boolean; plus?: boolean }) {
  return (
    <span
      aria-hidden
      className={`mx-deck-toggle flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-default text-foreground-muted ${
        open ? 'mx-deck-toggle-open' : ''
      }`}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        {plus ? (
          <>
            <path d="M7 2v10" />
            <path d="M2 7h10" />
          </>
        ) : (
          <path d="M3 5.5 7 9.5l4-4" strokeLinejoin="round" />
        )}
      </svg>
    </span>
  );
}

function Swatches({ tokens }: { tokens: string[] }) {
  return (
    <span aria-hidden className="flex -space-x-1.5">
      {tokens.map((t) => (
        <span
          key={t}
          className="mx-deck-swatch h-4 w-4 rounded-full border border-default"
          style={{ background: `var(--movexum-${t})` }}
        />
      ))}
    </span>
  );
}

function num(i: number) {
  return String(i + 1).padStart(2, '0');
}

export function SectionDeck({ sections }: { sections: DeckSection[] }) {
  const [design, setDesign] = useState<DeckDesign>('kort');
  const [open, setOpen] = useState<string[]>([]);
  // Avsnitt som öppnats minst en gång — deras innehåll ligger kvar monterat.
  const [seen, setSeen] = useState<string[]>([]);
  // Öppna avsnitt vars utfällning är klar: då släpps klippningen så menyer
  // och fokusringar i innehållet inte kapas.
  const [settled, setSettled] = useState<string[]>([]);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const ids = sections.map((s) => s.id).join(',');

  const apply = useCallback((next: string[]) => {
    setOpen(next);
    setSeen((prev) => Array.from(new Set([...prev, ...next])));
    setSettled((prev) => prev.filter((id) => next.includes(id)));
    for (const id of next) {
      clearTimeout(timers.current[id]);
      timers.current[id] = setTimeout(() => {
        setSettled((prev) => (prev.includes(id) ? prev : [...prev, id]));
      }, SETTLE_MS);
    }
  }, []);

  /** Kortvyn morfar layouten med View Transitions där webbläsaren kan. */
  const applyAnimated = useCallback(
    (next: string[], morph: boolean) => {
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (morph && typeof doc.startViewTransition === 'function' && !prefersReducedMotion()) {
        doc.startViewTransition(() => flushSync(() => apply(next)));
      } else {
        apply(next);
      }
    },
    [apply]
  );

  const toggle = useCallback(
    (id: string) => {
      const isOpen = open.includes(id);
      if (design === 'lista') {
        apply(isOpen ? open.filter((x) => x !== id) : [...open, id]);
      } else {
        applyAnimated(isOpen ? [] : [id], design === 'kort');
      }
    },
    [open, design, apply, applyAnimated]
  );

  // Sparad design + ankarlänkar (/kommunikation#mallar öppnar avsnittet).
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (isDesign(stored)) setDesign(stored);
    } catch {
      /* localStorage kan vara avstängt — standarddesignen gäller */
    }
    const openFromHash = () => {
      const id = decodeURIComponent(window.location.hash.replace(/^#/, ''));
      if (!id || !ids.split(',').includes(id)) return;
      apply([id]);
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
    };
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
    const pending = timers.current;
    return () => {
      window.removeEventListener('hashchange', openFromHash);
      Object.values(pending).forEach(clearTimeout);
    };
  }, [ids, apply]);

  const chooseDesign = (d: DeckDesign) => {
    // Flikar och kort visar ett avsnitt i taget — behåll det senast öppnade.
    const next = d === 'lista' ? open : open.slice(-1);
    applyAnimated(next, false);
    setDesign(d);
    try {
      window.localStorage.setItem(STORAGE_KEY, d);
    } catch {
      /* se ovan */
    }
  };

  const body = (s: DeckSection, isOpen: boolean) => (
    <div className="mx-deck-body" data-open={isOpen} data-settled={settled.includes(s.id)}>
      <div>
        {seen.includes(s.id) ? (
          <div
            id={`${s.id}-innehall`}
            role="region"
            aria-labelledby={`${s.id}-rubrik`}
            className="mx-deck-reveal @container min-w-0 space-y-9 border-t border-default px-5 pb-7 pt-6 sm:px-7"
          >
            {s.content}
          </div>
        ) : null}
      </div>
    </div>
  );

  const boxStyle = (s: DeckSection, i: number): CSSProperties =>
    ({
      '--mx-deck-accent': `var(--movexum-${s.accent})`,
      '--mx-deck-i': i,
      ...(design === 'kort' ? { viewTransitionName: `mx-deck-${s.id}` } : {})
    }) as CSSProperties;

  const active = design === 'flikar' ? sections.find((s) => open.includes(s.id)) : undefined;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={LABEL}>
          {sections.length} avsnitt{open.length ? ` · ${open.length} öppet` : ' · klicka för att öppna'}
        </p>
        <div
          role="radiogroup"
          aria-label="Design"
          className="mx-deck-switch flex rounded-full border border-default bg-surface p-0.5"
        >
          {DESIGNS.map((d) => (
            <button
              key={d.id}
              type="button"
              role="radio"
              aria-checked={design === d.id}
              onClick={() => chooseDesign(d.id)}
              className={`rounded-full px-3 py-1 text-[12px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
                design === d.id ? 'bg-brand text-brand-foreground' : 'text-foreground-muted hover:text-foreground'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      {design === 'kort' ? (
        <div className="@container">
          <div key="kort" className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {sections.map((s, i) => {
              const isOpen = open.includes(s.id);
              return (
                <section
                  key={s.id}
                  id={s.id}
                  data-open={isOpen}
                  onPointerMove={trackPointer}
                  style={boxStyle(s, i)}
                  className={`mx-deck-box mx-deck-in scroll-mt-24 rounded-2xl border border-default bg-surface ${
                    isOpen ? 'order-first col-span-full' : 'mx-deck-lift'
                  }`}
                >
                  <h2 id={`${s.id}-rubrik`}>
                    <button
                      type="button"
                      onClick={() => toggle(s.id)}
                      aria-expanded={isOpen}
                      aria-controls={`${s.id}-innehall`}
                      className={`mx-deck-head flex w-full flex-col gap-3 rounded-2xl p-5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila sm:p-6 ${
                        isOpen ? '' : 'min-h-[168px]'
                      }`}
                    >
                      <span className="flex w-full items-start justify-between gap-4">
                        <span className="mx-deck-num font-heading text-[13px] font-semibold tabular-nums text-foreground-subtle">
                          {num(i)}
                        </span>
                        <Chevron open={isOpen} />
                      </span>
                      <span className="block">
                        <span className="block font-heading text-[19px] font-semibold leading-snug text-foreground">
                          {s.title}
                        </span>
                        <span className="mt-1.5 block max-w-prose text-[13px] font-normal leading-relaxed text-foreground-muted">
                          {s.text}
                        </span>
                      </span>
                      {!isOpen && (s.meta || s.swatches) ? (
                        <span className="mt-auto flex w-full items-center justify-between gap-3 pt-2">
                          {s.meta ? <span className={LABEL}>{s.meta}</span> : <span />}
                          {s.swatches ? <Swatches tokens={s.swatches} /> : null}
                        </span>
                      ) : null}
                    </button>
                  </h2>
                  {body(s, isOpen)}
                </section>
              );
            })}
          </div>
        </div>
      ) : null}

      {design === 'flikar' ? (
        <div key="flikar" className="space-y-4">
          <div className="mx-deck-dock sticky top-0 z-10 -mx-1 rounded-2xl px-1 py-1">
            <div className="grid auto-cols-[minmax(148px,1fr)] grid-flow-col gap-2 overflow-x-auto pb-1">
              {sections.map((s, i) => {
                const isOpen = open.includes(s.id);
                return (
                  <h2 key={s.id} id={`${s.id}-rubrik`} className="min-w-0">
                    <button
                      type="button"
                      id={s.id}
                      data-open={isOpen}
                      onPointerMove={trackPointer}
                      onClick={() => toggle(s.id)}
                      aria-expanded={isOpen}
                      aria-controls={`${s.id}-innehall`}
                      style={boxStyle(s, i)}
                      className="mx-deck-box mx-deck-in mx-deck-lift flex w-full scroll-mt-24 flex-col gap-1 rounded-xl border border-default bg-surface px-3.5 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-heading text-[11px] font-semibold tabular-nums text-foreground-subtle">
                          {num(i)}
                        </span>
                        <span aria-hidden className="mx-deck-dot h-1.5 w-1.5 rounded-full" />
                      </span>
                      <span className="truncate font-heading text-[14px] font-semibold text-foreground">{s.title}</span>
                      <span className="truncate text-[11.5px] font-normal text-foreground-subtle">{s.meta ?? ' '}</span>
                    </button>
                  </h2>
                );
              })}
            </div>
          </div>
          {sections.map((s) => {
            if (!seen.includes(s.id)) return null;
            const isOpen = active?.id === s.id;
            return (
              <div
                key={s.id}
                id={`${s.id}-innehall`}
                role="region"
                aria-labelledby={`${s.id}-rubrik`}
                hidden={!isOpen}
                style={{ '--mx-deck-accent': `var(--movexum-${s.accent})` } as CSSProperties}
                className="mx-deck-panel rounded-2xl border border-default bg-surface"
              >
                <header className="px-5 pt-6 sm:px-7">
                  <div className="font-heading text-[19px] font-semibold text-foreground">{s.title}</div>
                  <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-foreground-muted">{s.text}</p>
                </header>
                <div className="@container min-w-0 space-y-9 px-5 pb-7 pt-6 sm:px-7">{s.content}</div>
              </div>
            );
          })}
        </div>
      ) : null}

      {design === 'lista' ? (
        <div key="lista" className="space-y-2.5">
          {sections.map((s, i) => {
            const isOpen = open.includes(s.id);
            return (
              <section
                key={s.id}
                id={s.id}
                data-open={isOpen}
                onPointerMove={trackPointer}
                style={boxStyle(s, i)}
                className="mx-deck-box mx-deck-in mx-deck-row scroll-mt-24 rounded-2xl border border-default bg-surface"
              >
                <h2 id={`${s.id}-rubrik`}>
                  <button
                    type="button"
                    onClick={() => toggle(s.id)}
                    aria-expanded={isOpen}
                    aria-controls={`${s.id}-innehall`}
                    className="mx-deck-head flex w-full items-center gap-4 rounded-2xl px-5 py-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila sm:gap-6 sm:px-7"
                  >
                    <span className="mx-deck-num w-10 shrink-0 font-heading text-[26px] font-normal leading-none tabular-nums text-foreground-subtle">
                      {num(i)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-heading text-[17px] font-semibold text-foreground">{s.title}</span>
                      <span className="mt-0.5 block truncate text-[13px] font-normal text-foreground-muted">
                        {s.text}
                      </span>
                    </span>
                    {s.swatches ? (
                      <span className="hidden md:block">
                        <Swatches tokens={s.swatches} />
                      </span>
                    ) : null}
                    {s.meta ? <span className={`hidden shrink-0 sm:block ${LABEL}`}>{s.meta}</span> : null}
                    <Chevron open={isOpen} plus />
                  </button>
                </h2>
                {body(s, isOpen)}
              </section>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
