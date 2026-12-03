'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentAccent, DocumentSpec, SlideSpec } from '@/lib/documents/types';
import type { DocumentPhotoRef } from '@/lib/documents/doc-edit';
import {
  NEW_CALLOUT,
  NEW_CHART,
  NEW_KPIS,
  NEW_QUOTE,
  NEW_SLIDE_LABEL,
  NEW_TABLE,
  coverTitlePt,
  isAgendaSlide,
  moveItem,
  newSlide,
  quotePt,
  slideContexts,
  slideVariant,
  type NewSlideKind,
  type SlideContext
} from '@/lib/documents/doc-layout';
import { AI_DISCLAIMER } from '@/lib/documents/brand';
import { Icon } from '@/components/proto/Icon';
import { EditableText, Opt } from './EditableText';
import { BulletList, CalloutBox, ChartBlock, ChartDataEditor, DataTable, KpiRow, QuoteBlock } from './DocBlocks';

// Presentation i dokumentpanelen (§ 64): bild för bild i samma uppställning
// som den nedladdade PowerPoint-filen (render-pptx.ts) — omslag, sektioner,
// citat, innehållsbilder och avslut. Text ändras direkt i bilden; bilder
// läggs till, flyttas och tas bort i listen bredvid.

const WORDMARK_ON_DARK = '/brand/movexum-wordmark-dark.png';
const WORDMARK_ON_LIGHT = '/brand/movexum-wordmark-light.png';

/** pt → em (12 pt = 1 em i bildens skala). */
const pt = (n: number) => `${(n / 12).toFixed(3)}em`;

function today(): string {
  return new Date().toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' });
}

function Wordmark({ dark, height = '1.26em' }: { dark: boolean; height?: string }) {
  // Dokumentets yta är alltid ljus eller mörk oavsett appens tema, och filen
  // bär samma rastrerade wordmark — därför filen direkt, inte <Logo />.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="mx-doc-wordmark" style={{ height }} src={dark ? WORDMARK_ON_DARK : WORDMARK_ON_LIGHT} alt="Movexum" draggable={false} />;
}

function Feature({ photo, shade, children }: { photo?: string; shade: number; children: React.ReactNode }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="mx-slide" data-feature="true">
      {photo && !broken && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(true)} />
          <div className="mx-slide-shade" style={{ opacity: 1 - shade / 100 }} />
        </>
      )}
      {children}
    </div>
  );
}

function FeatureFoot() {
  return (
    <div className="mx-slide-foot">
      <Wordmark dark height="1.44em" />
      <span>
        {AI_DISCLAIMER} · {today()}
      </span>
    </div>
  );
}

interface CanvasProps {
  spec: DocumentSpec;
  /** -1 = omslag, slides.length = avslut, annars index i slides. */
  index: number;
  ctx?: SlideContext;
  photo?: string;
  pageNo: number;
  onMeta?: (patch: Partial<DocumentSpec>) => void;
  onSlide?: (next: SlideSpec) => void;
  onEditChart?: () => void;
}

/** En bild, i skala (allt i em — samma komponent ritar miniatyrerna). */
export function SlideCanvas({ spec, index, ctx, photo, pageNo, onMeta, onSlide, onEditChart }: CanvasProps) {
  const slides = spec.slides ?? [];
  const dark = spec.theme === 'dark';

  if (index < 0) {
    const size = coverTitlePt(spec.title);
    return (
      <Feature photo={photo} shade={48}>
        <div className="mx-slide-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flex: 1, minHeight: 0 }}>
            <Wordmark dark height="1.8em" />
            <div className="mx-slide-vlabel" style={{ height: '24em' }}>
              <span>{spec.eyebrow || 'Movexum'}</span>
            </div>
          </div>
          <div style={{ maxWidth: '61em' }}>
            <div className="mx-doc-h" style={{ fontSize: pt(size), lineHeight: 1.04 }}>
              <EditableText value={spec.title} onChange={onMeta ? (v) => onMeta({ title: v }) : undefined} placeholder="Titel" multiline />
            </div>
            {(spec.subtitle || onMeta) && (
              <Opt empty={!spec.subtitle} style={{ fontSize: pt(18), color: 'var(--doc-on-feature-soft)', marginTop: '0.8em', maxWidth: '38em' }}>
                <EditableText
                  value={spec.subtitle || ''}
                  onChange={onMeta ? (v) => onMeta({ subtitle: v || undefined }) : undefined}
                  placeholder="Undertitel"
                  multiline
                />
              </Opt>
            )}
            <div style={{ marginTop: '2.2em' }}>
              <span className="mx-slide-pill">{today()}</span>
            </div>
          </div>
        </div>
        <div className="mx-slide-foot" style={{ justifyContent: 'flex-end' }}>
          <span>{AI_DISCLAIMER}</span>
        </div>
      </Feature>
    );
  }

  if (index >= slides.length) {
    return (
      <Feature photo={photo} shade={45}>
        <div className="mx-slide-body" style={{ alignItems: 'center', justifyContent: 'center', gap: '1.6em' }}>
          <Wordmark dark height="3.7em" />
          <span style={{ fontSize: pt(11), letterSpacing: '0.5em', color: 'var(--doc-on-feature-soft)' }}>MOVEXUM.SE</span>
        </div>
      </Feature>
    );
  }

  const s = slides[index];
  const variant = slideVariant(s);
  const set = (patch: Partial<SlideSpec>) => onSlide?.({ ...s, ...patch });
  const text = (key: 'heading' | 'subheading') => (onSlide ? (v: string) => set({ [key]: v || undefined }) : undefined);

  if (variant === 'section') {
    const heading = s.heading || '';
    const agenda = isAgendaSlide(s);
    return (
      <Feature photo={photo} shade={48}>
        <div className="mx-slide-body" style={{ flexDirection: 'row', gap: '3.6em' }}>
          <div className="mx-slide-vlabel" style={{ alignSelf: 'stretch' }}>
            <span>{ctx?.sectionLabel || (agenda ? 'Agenda' : 'Del')}</span>
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', maxWidth: '61em' }}>
            <div className="mx-doc-h" style={{ fontSize: pt(heading.length > 60 ? 38 : 50), lineHeight: 1.08 }}>
              <EditableText value={heading} onChange={text('heading')} placeholder="Avsnittets rubrik" multiline />
            </div>
            {(s.subheading || onSlide) && (
              <Opt empty={!s.subheading} style={{ fontSize: pt(17), color: 'var(--doc-on-feature-soft)', marginTop: '1.2em', maxWidth: '40em' }}>
                <EditableText value={s.subheading || ''} onChange={text('subheading')} placeholder="Ingress" multiline />
              </Opt>
            )}
            {!!s.bullets?.length && (
              <ol style={{ marginTop: '2em', display: 'flex', flexDirection: 'column', gap: '0.7em' }}>
                {s.bullets.slice(0, 8).map((b, i) => (
                  <li key={i} style={{ display: 'flex', alignItems: 'baseline', gap: '2em' }}>
                    <span style={{ fontSize: pt(11), letterSpacing: '0.16em', color: 'var(--doc-on-feature-muted)' }}>{String(i + 1).padStart(2, '0')}</span>
                    <div style={{ fontSize: pt(18), flex: 1 }}>
                      <EditableText
                        value={b}
                        onChange={onSlide ? (v) => set({ bullets: s.bullets?.map((x, j) => (j === i ? v : x)) }) : undefined}
                        placeholder="Punkt"
                        onBackspaceEmpty={onSlide ? () => set({ bullets: s.bullets?.filter((_, j) => j !== i) }) : undefined}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
        <FeatureFoot />
      </Feature>
    );
  }

  if (variant === 'quote' && s.quote) {
    const q = s.quote;
    return (
      <Feature photo={photo} shade={50}>
        <div className="mx-slide-body">
          {(s.heading || onSlide) && (
            <Opt empty={!s.heading} className="mx-doc-eyebrow">
              <EditableText value={s.heading || ''} onChange={text('heading')} placeholder="Etikett" />
            </Opt>
          )}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', maxWidth: '64em' }}>
            <div className="mx-doc-h" style={{ fontSize: pt(quotePt(q.text)), lineHeight: 1.18 }}>
              <EditableText value={q.text} onChange={onSlide ? (v) => set({ quote: { ...q, text: v } }) : undefined} placeholder="Citat" multiline />
            </div>
            {(q.attribution || onSlide) && (
              <Opt empty={!q.attribution} style={{ display: 'flex', alignItems: 'center', gap: '1.2em', marginTop: '2.4em' }}>
                {q.attribution ? <span style={{ width: '3em', height: 1, background: 'currentColor' }} /> : null}
                <div style={{ fontSize: pt(10), letterSpacing: '0.21em', textTransform: 'uppercase' }}>
                  <EditableText
                    value={q.attribution || ''}
                    onChange={onSlide ? (v) => set({ quote: { ...q, attribution: v || undefined } }) : undefined}
                    placeholder="Vem sa det"
                  />
                </div>
              </Opt>
            )}
          </div>
        </div>
        <FeatureFoot />
      </Feature>
    );
  }

  // Innehållsbild.
  const bullets = s.bullets ?? [];
  const header = (headPt: number, width?: string) => (
    <div style={{ maxWidth: width }}>
      {ctx?.label ? <div className="mx-doc-eyebrow" style={{ marginBottom: '1.4em' }}>{ctx.label}</div> : null}
      {(s.heading || onSlide) && (
        <div className="mx-doc-h" style={{ fontSize: pt(headPt) }}>
          <EditableText value={s.heading || ''} onChange={text('heading')} placeholder="Rubrik" multiline />
        </div>
      )}
      {(s.subheading || onSlide) && (
        <Opt empty={!s.subheading} style={{ fontSize: pt(15), color: 'var(--doc-soft)', marginTop: '0.9em' }}>
          <EditableText value={s.subheading || ''} onChange={text('subheading')} placeholder="Underrubrik" multiline />
        </Opt>
      )}
    </div>
  );
  const bulletList = (big: boolean) => (
    <BulletList items={bullets} onChange={onSlide ? (next) => set({ bullets: next }) : undefined} fontEm={big ? 19 / 12 : 16 / 12} />
  );
  const callout = s.callout ? (
    <CalloutBox callout={s.callout} onChange={onSlide ? (next) => set({ callout: next }) : undefined} />
  ) : null;
  const chart = s.chart ? (ratio: number) => <ChartBlock chart={s.chart!} dark={dark} ratio={ratio} onEdit={onEditChart} /> : null;

  let body: React.ReactNode;
  if (variant === 'split') {
    body = (
      <div style={{ display: 'flex', gap: '4.8em', flex: 1, minHeight: 0 }}>
        <div style={{ width: '27.6em', flex: 'none', display: 'flex', flexDirection: 'column', gap: '2em' }}>
          {header(34)}
          {callout}
        </div>
        <div style={{ flex: 1, minWidth: 0, paddingTop: '3em' }}>{bulletList(true)}</div>
      </div>
    );
  } else if (variant === 'chart-split' && chart) {
    body = (
      <>
        {header(32)}
        <div style={{ display: 'flex', gap: '4.2em', flex: 1, minHeight: 0, marginTop: '1.8em' }}>
          <div style={{ width: '25.2em', flex: 'none', display: 'flex', flexDirection: 'column', gap: '1.4em' }}>
            {bulletList(false)}
            {callout}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>{chart(1.45)}</div>
        </div>
      </>
    );
  } else {
    const hasKpis = !!s.kpis?.length;
    const hasTable = !!(s.table && s.table.columns.length);
    const alone = hasKpis && !bullets.length && !s.chart && !hasTable && !s.callout && !s.quote;
    const blocks = Number(hasKpis) + Number(bullets.length > 0) + Number(!!s.callout) + Number(!!s.quote);
    body = (
      <>
        {header(32, '80%')}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '1.8em',
            flex: 1,
            minHeight: 0,
            marginTop: '1.8em',
            justifyContent: alone ? 'center' : 'flex-start'
          }}
        >
          {hasKpis && s.kpis && (
            <KpiRow
              kpis={s.kpis}
              onChange={onSlide ? (next) => set({ kpis: next }) : undefined}
              valueEm={alone ? (s.kpis.length <= 4 ? 6 : 4.33) : 3.67}
            />
          )}
          {bullets.length > 0 && bulletList(false)}
          {callout}
          {s.quote && <QuoteBlock quote={s.quote} onChange={onSlide ? (next) => set({ quote: next }) : undefined} />}
          {chart && <div style={{ flex: 1, minHeight: '10em', display: 'flex' }}>{chart(blocks ? 3.4 : 2.5)}</div>}
          {hasTable && s.table && (
            <DataTable table={s.table} onChange={onSlide ? (next) => set({ table: next }) : undefined} maxRows={s.chart ? 3 : blocks ? 5 : 9} />
          )}
        </div>
      </>
    );
  }

  return (
    <div className="mx-slide">
      <div className="mx-slide-body">{body}</div>
      <div className="mx-slide-foot">
        <Wordmark dark={dark} />
        <span>
          {AI_DISCLAIMER} · {today()} · {pageNo}
        </span>
      </div>
    </div>
  );
}

// ── Vyn ───────────────────────────────────────────────────────────────────

const ACCENTS: Array<{ id: DocumentAccent; label: string; swatch: string }> = [
  { id: 'blue', label: 'Mörkblå', swatch: 'bg-movexum-morkbla' },
  { id: 'purple', label: 'Lila', swatch: 'bg-movexum-lila' },
  { id: 'teal', label: 'Djupblå', swatch: 'bg-movexum-djupbla' },
  { id: 'green', label: 'Grön', swatch: 'bg-movexum-gron' }
];

const BTN =
  'inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-2.5 py-1.5 text-[12px] font-medium text-foreground-muted transition hover:border-strong hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40';
const CHIP_ON = 'border-strong bg-canvas-muted text-foreground';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

export function AppearanceBar({ spec, onChange }: { spec: DocumentSpec; onChange: (patch: Partial<DocumentSpec>) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-foreground-muted">
      <span className="inline-flex items-center gap-1.5">
        Accent
        {ACCENTS.map((a) => (
          <button
            key={a.id}
            type="button"
            title={a.label}
            aria-label={`Accent: ${a.label}`}
            aria-pressed={(spec.accent ?? 'blue') === a.id}
            onClick={() => onChange({ accent: a.id })}
            className={`h-5 w-5 rounded-full ${a.swatch} ring-offset-2 ring-offset-canvas transition ${
              (spec.accent ?? 'blue') === a.id ? 'ring-2 ring-foreground' : 'hover:ring-2 hover:ring-strong'
            }`}
          />
        ))}
      </span>
      {spec.kind === 'pptx' && (
        <span className="inline-flex items-center gap-1.5">
          Tema
          {(['light', 'dark'] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={(spec.theme ?? 'light') === t}
              onClick={() => onChange({ theme: t })}
              className={`rounded-md border px-2 py-0.5 transition ${(spec.theme ?? 'light') === t ? CHIP_ON : 'border-default hover:border-strong'}`}
            >
              {t === 'light' ? 'Ljus' : 'Mörk'}
            </button>
          ))}
        </span>
      )}
      {!spec.letter && (
        <label className="inline-flex items-center gap-1.5">
          Etikett
          <input
            value={spec.eyebrow || ''}
            onChange={(e) => onChange({ eyebrow: e.target.value.slice(0, 48) || undefined })}
            placeholder="t.ex. Kvartalsrapport"
            className="w-40 rounded-md border border-default bg-surface px-2 py-1 text-[12px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
          />
        </label>
      )}
    </div>
  );
}

export function DeckView({
  spec,
  photos,
  onChange,
  epoch = 0
}: {
  spec: DocumentSpec;
  photos: DocumentPhotoRef[];
  onChange?: (next: DocumentSpec) => void;
  epoch?: number;
}) {
  const slides = useMemo(() => spec.slides ?? [], [spec.slides]);
  // 0 = omslag, 1..n = slides, n+1 = avslut.
  const [current, setCurrent] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [editChart, setEditChart] = useState(false);
  const total = slides.length + 2;
  const cur = Math.min(current, total - 1);
  const slideIdx = cur - 1;
  const slide = slideIdx >= 0 && slideIdx < slides.length ? slides[slideIdx] : null;
  const contexts = useMemo(() => slideContexts(spec), [spec]);
  const railRef = useRef<HTMLDivElement>(null);

  // Foton delas ut i samma ordning som renderaren: omslag, sektioner, citat, avslut.
  const photoAt = useMemo(() => {
    const out: Array<string | undefined> = [];
    let n = 0;
    const next = () => (photos.length ? photos[n++ % photos.length].url : undefined);
    out.push(next());
    for (const s of slides) {
      const v = slideVariant(s);
      out.push(v === 'section' || v === 'quote' ? next() : undefined);
    }
    out.push(next());
    return out;
  }, [photos, slides]);

  useEffect(() => {
    setEditChart(false);
    setAddOpen(false);
    railRef.current?.querySelector<HTMLElement>(`[data-thumb-index="${cur}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [cur]);

  const setSlides = (next: SlideSpec[]) => onChange?.({ ...spec, slides: next });
  const setSlide = (next: SlideSpec) => setSlides(slides.map((s, i) => (i === slideIdx ? next : s)));
  const meta = onChange ? (patch: Partial<DocumentSpec>) => onChange({ ...spec, ...patch }) : undefined;

  function add(kind: NewSlideKind) {
    const at = Math.min(Math.max(slideIdx + 1, 0), slides.length);
    setSlides([...slides.slice(0, at), newSlide(kind), ...slides.slice(at)]);
    setCurrent(at + 1);
    setAddOpen(false);
  }

  function toggle(key: 'bullets' | 'kpis' | 'chart' | 'table' | 'callout' | 'quote') {
    if (!slide) return;
    const has = key === 'bullets' ? !!slide.bullets?.length : !!slide[key];
    const next: SlideSpec = { ...slide };
    if (has) delete next[key];
    else if (key === 'bullets') next.bullets = ['Skriv en punkt'];
    else if (key === 'kpis') next.kpis = NEW_KPIS.map((k) => ({ ...k }));
    else if (key === 'chart') next.chart = structuredClone(NEW_CHART);
    else if (key === 'table') next.table = structuredClone(NEW_TABLE);
    else if (key === 'callout') next.callout = { ...NEW_CALLOUT };
    else next.quote = { ...NEW_QUOTE };
    setSlide(next);
  }

  const canvas = (i: number, editable: boolean) => (
    <SlideCanvas
      spec={spec}
      index={i - 1}
      ctx={i >= 1 && i <= slides.length ? contexts[i - 1] : undefined}
      photo={photoAt[i]}
      pageNo={i + 1}
      onMeta={editable ? meta : undefined}
      onSlide={editable && onChange ? setSlide : undefined}
      onEditChart={editable && onChange ? () => setEditChart(true) : undefined}
    />
  );

  const elements: Array<{ key: Parameters<typeof toggle>[0]; label: string; on: boolean }> = slide
    ? [
        { key: 'bullets', label: 'Punkter', on: !!slide.bullets?.length },
        { key: 'kpis', label: 'Nyckeltal', on: !!slide.kpis?.length },
        { key: 'chart', label: 'Diagram', on: !!slide.chart },
        { key: 'table', label: 'Tabell', on: !!slide.table },
        { key: 'callout', label: 'Insikt', on: !!slide.callout },
        { key: 'quote', label: 'Citat', on: !!slide.quote }
      ]
    : [];
  const isSection = slide ? slideVariant(slide) === 'section' : false;

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (isTyping(e.target)) return;
        if (['ArrowDown', 'ArrowRight', 'PageDown'].includes(e.key)) {
          e.preventDefault();
          setCurrent(Math.min(total - 1, cur + 1));
        } else if (['ArrowUp', 'ArrowLeft', 'PageUp'].includes(e.key)) {
          e.preventDefault();
          setCurrent(Math.max(0, cur - 1));
        }
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
        {/* Bildlisten */}
        <div
          ref={railRef}
          className="flex shrink-0 gap-2 overflow-x-auto border-b border-default bg-canvas-subtle p-2.5 @2xl:w-[148px] @2xl:flex-col @2xl:overflow-y-auto @2xl:overflow-x-hidden @2xl:border-b-0 @2xl:border-r"
          aria-label="Bilder"
        >
          {Array.from({ length: total }, (_, i) => (
            <button
              key={i}
              type="button"
              data-thumb-index={i}
              onClick={() => setCurrent(i)}
              aria-current={i === cur}
              aria-label={`Bild ${i + 1}`}
              className={`group relative w-[112px] shrink-0 rounded-lg p-1 text-left transition @2xl:w-full ${
                i === cur ? 'bg-canvas-muted ring-2 ring-brand' : 'hover:bg-canvas-muted'
              }`}
            >
              <div className="mx-slide-frame" data-thumb="true">
                {canvas(i, false)}
              </div>
              <span className="mt-1 block text-[10.5px] tabular-nums text-foreground-subtle">{i + 1}</span>
            </button>
          ))}
          {onChange && (
            <div className="relative shrink-0">
              <button type="button" className={`${BTN} h-full w-[112px] justify-center @2xl:h-auto @2xl:w-full`} onClick={() => setAddOpen((v) => !v)} aria-expanded={addOpen}>
                <Icon name="plus" size={12} /> Ny bild
              </button>
              {addOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-1 w-48 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] shadow-md shadow-movexum-svart/10 @2xl:bottom-auto @2xl:top-full @2xl:mb-0 @2xl:mt-1">
                  {(Object.keys(NEW_SLIDE_LABEL) as NewSlideKind[]).map((k) => (
                    <button key={k} type="button" onClick={() => add(k)} className="block w-full px-3 py-1.5 text-left text-foreground transition hover:bg-canvas-subtle">
                      {NEW_SLIDE_LABEL[k]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bilden */}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 @2xl:p-6" tabIndex={-1}>
          <div className="mx-auto w-full max-w-[1100px]">
            <div className="mx-slide-frame">{canvas(cur, !!onChange)}</div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="mr-1 text-[12px] tabular-nums text-foreground-subtle">
                Bild {cur + 1} av {total}
              </span>
              <button type="button" className={BTN} onClick={() => setCurrent(Math.max(0, cur - 1))} disabled={cur === 0} aria-label="Föregående bild">
                <Icon name="back" size={12} />
              </button>
              <button type="button" className={BTN} onClick={() => setCurrent(Math.min(total - 1, cur + 1))} disabled={cur === total - 1} aria-label="Nästa bild">
                <Icon name="arrow" size={12} />
              </button>
              {onChange && slide && (
                <>
                  <span className="mx-1 h-4 w-px bg-default" aria-hidden />
                  <button
                    type="button"
                    className={BTN}
                    disabled={slideIdx === 0}
                    onClick={() => {
                      setSlides(moveItem(slides, slideIdx, slideIdx - 1));
                      setCurrent(cur - 1);
                    }}
                  >
                    Flytta upp
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    disabled={slideIdx === slides.length - 1}
                    onClick={() => {
                      setSlides(moveItem(slides, slideIdx, slideIdx + 1));
                      setCurrent(cur + 1);
                    }}
                  >
                    Flytta ned
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => {
                      setSlides([...slides.slice(0, slideIdx + 1), structuredClone(slide), ...slides.slice(slideIdx + 1)]);
                      setCurrent(cur + 1);
                    }}
                  >
                    <Icon name="copy" size={12} /> Duplicera
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    disabled={slides.length <= 1}
                    onClick={() => setSlides(slides.filter((_, i) => i !== slideIdx))}
                  >
                    <Icon name="trash" size={12} /> Ta bort
                  </button>
                </>
              )}
            </div>

            {onChange && slide && !isSection && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[12px] text-foreground-muted">
                <span className="mr-1">På bilden</span>
                {elements.map((el) => (
                  <button
                    key={el.key}
                    type="button"
                    aria-pressed={el.on}
                    onClick={() => toggle(el.key)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 transition ${el.on ? CHIP_ON : 'border-default hover:border-strong hover:text-foreground'}`}
                    title={el.on ? `Ta bort ${el.label.toLowerCase()} från bilden` : `Lägg till ${el.label.toLowerCase()}`}
                  >
                    <Icon name={el.on ? 'check' : 'plus'} size={11} />
                    {el.label}
                  </button>
                ))}
              </div>
            )}

            {onChange && slide?.chart && editChart && (
              <div className="mt-3">
                <ChartDataEditor epoch={epoch} chart={slide.chart} onChange={(next) => setSlide({ ...slide, chart: next })} onClose={() => setEditChart(false)} />
              </div>
            )}

            {onChange && meta && cur === 0 && (
              <div className="mt-4 rounded-xl border border-default bg-surface p-3">
                <AppearanceBar spec={spec} onChange={meta} />
              </div>
            )}

            {slide && (slide.notes || onChange) && (
              <label className="mt-4 block text-[12px] text-foreground-muted">
                Talarmanus
                <textarea
                  value={slide.notes || ''}
                  readOnly={!onChange}
                  onChange={(e) => setSlide({ ...slide, notes: e.target.value.slice(0, 2000) || undefined })}
                  rows={2}
                  placeholder="Anteckningar till den som presenterar (syns inte på bilden)"
                  className="mt-1 block w-full resize-y rounded-lg border border-default bg-surface px-3 py-2 text-[13px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
                />
              </label>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
