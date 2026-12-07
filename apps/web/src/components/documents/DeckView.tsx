'use client';

import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DocumentAccent, DocumentSpec, SlideBlockKey, SlideSpec } from '@/lib/documents/types';
import type { DocumentPhotoRef } from '@/lib/documents/doc-edit';
import {
  COMPANY_MAX_FACTS,
  NEW_CALLOUT,
  NEW_CHART,
  NEW_KPIS,
  NEW_QUOTE,
  NEW_SLIDE_HINT,
  NEW_SLIDE_LABEL,
  NEW_TABLE,
  PHOTO_MASKS,
  PHOTO_MASK_LABEL,
  SLIDE_BLOCK_LABEL,
  TIMELINE_MAX_STEPS,
  coverTitlePt,
  isAgendaSlide,
  joinStep,
  moveItem,
  moveSlideBlock,
  moveToSlide,
  newSlide,
  photoPlan,
  quotePt,
  reorderList,
  slideAccepts,
  slideBlocks,
  slideBulletCap,
  slideContexts,
  slideMask,
  slidePhotoMode,
  slideVariant,
  splitStep,
  statementPt,
  type NewSlideKind,
  type SlideContext,
  type SlideMove
} from '@/lib/documents/doc-layout';
import { AI_DISCLAIMER } from '@/lib/documents/brand';
import { Icon } from '@/components/proto/Icon';
import { EditableText, Opt } from './EditableText';
import { BulletList, CalloutBox, ChartBlock, ChartDataEditor, DataTable, KpiRow, QuoteBlock, Tool } from './DocBlocks';
import { FillPhoto, MaskedPhoto, PhotoPicker, SymbolPattern, type PickerPhoto } from './SlidePhoto';
import { Grip, placeFromPointer, useDocDnd, useSortable, type DropPlace } from './DocDnd';
import { DocLogo } from './DocLogo';

// Presentation i dokumentpanelen (§ 64): bild för bild i samma uppställning
// som den nedladdade PowerPoint-filen (render-pptx.ts) — omslag, sektioner,
// citat, innehållsbilder och avslut. Text ändras direkt i bilden; bilder
// läggs till, flyttas och tas bort i listen bredvid.

/** pt → em (12 pt = 1 em i bildens skala). */
const pt = (n: number) => `${(n / 12).toFixed(3)}em`;

function today(): string {
  return new Date().toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' });
}

function Feature({
  photo,
  shade,
  accent = false,
  pattern = false,
  children
}: {
  photo?: string;
  shade: number;
  /** Utan foto: accentfärgad yta i stället för svart (budskapsbilden). */
  accent?: boolean;
  /** Symbolen som mönster över ytan. */
  pattern?: boolean;
  children: React.ReactNode;
}) {
  // Minns vilket foto som inte gick att läsa — ett nytt val prövas på nytt.
  const [broken, setBroken] = useState<string | null>(null);
  const show = !!photo && broken !== photo;
  return (
    <div className="mx-slide" data-feature="true" data-fill={accent && !show ? 'accent' : undefined}>
      {show && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="mx-slide-photo" src={photo} alt="" draggable={false} onError={() => setBroken(photo ?? null)} />
          <div className="mx-slide-shade" style={{ opacity: 1 - shade / 100 }} />
        </>
      )}
      {pattern && <SymbolPattern />}
      {children}
    </div>
  );
}

/** Stegen på en tidslinje ("Rubrik: beskrivning" per punkt) — kolumner längs en tunn linje. */
function TimelineSteps({ items, onChange }: { items: string[]; onChange?: (next: string[]) => void }) {
  const list = useId();
  const sort = useSortable('bullet', list, items.length, onChange ? (from, before) => onChange(reorderList(items, from, before)) : undefined, 'x');
  const n = Math.max(1, items.length);
  const titlePt = n <= 3 ? 24 : n <= 4 ? 20 : 17;
  const bodyPt = n <= 4 ? 14 : 12.5;
  return (
    <div className="mx-doc-hover">
      {onChange && (
        <span className="mx-doc-tools">
          {items.length < TIMELINE_MAX_STEPS && (
            <Tool onClick={() => onChange([...items, `Steg ${items.length + 1}: Beskriv steget`])} title="Lägg till ett steg">
              <Icon name="plus" size={11} /> Steg
            </Tool>
          )}
          {items.length > 1 && (
            <Tool onClick={() => onChange(items.slice(0, -1))} title="Ta bort sista steget">
              <Icon name="x" size={11} />
            </Tool>
          )}
        </span>
      )}
      <div className="mx-doc-steps" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {items.map((raw, i) => {
          const step = splitStep(raw);
          return (
            <div key={i} className="mx-doc-step mx-doc-zone" {...sort.itemProps(i)}>
              {onChange && <Grip item={{ type: 'bullet', index: i, list }} label="steget" axis="x" onStep={sort.enabled ? sort.step(i) : undefined} />}
              <div className="mx-doc-step-no">{String(i + 1).padStart(2, '0')}</div>
              <div className="mx-doc-step-bar" />
              <div className="mx-doc-h" style={{ fontSize: pt(titlePt) }}>
                <EditableText
                  value={step.title}
                  onChange={onChange ? (v) => onChange(items.map((x, j) => (j === i ? joinStep(v, step.body) : x))) : undefined}
                  placeholder="Steg"
                  multiline
                />
              </div>
              {(step.body || onChange) && (
                <Opt empty={!step.body} style={{ fontSize: pt(bodyPt), color: 'var(--doc-soft)', marginTop: '0.7em' }}>
                  <EditableText
                    value={step.body}
                    onChange={onChange ? (v) => onChange(items.map((x, j) => (j === i ? joinStep(step.title, v) : x))) : undefined}
                    placeholder="Beskrivning"
                    multiline
                  />
                </Opt>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FeatureFoot() {
  return (
    <div className="mx-slide-foot">
      <DocLogo dark em={1.44} />
      <span>
        {AI_DISCLAIMER} · {today()}
      </span>
    </div>
  );
}

/**
 * Ett innehållsblock på bilden (§ 64.6). Handtaget ovanför blocket drar det
 * till en annan plats på bilden — eller till en annan bild i listen. `sortable`
 * är av där uppställningen bara har en plats för blocket.
 */
function SlideBlock({
  k,
  slide,
  onSlide,
  sortable,
  chartSplit = false,
  style,
  children
}: {
  k: SlideBlockKey;
  slide: SlideSpec;
  onSlide?: (next: SlideSpec) => void;
  sortable: boolean;
  /** Diagram bredvid punkter: diagrammet byter sida, insikten byter plats mot punkterna. */
  chartSplit?: boolean;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const dnd = useDocDnd();
  const [place, setPlace] = useState<DropPlace | null>(null);
  const item = dnd?.item;
  const dragged = item?.type === 'block' ? item.key : null;
  const accepts =
    !!onSlide &&
    sortable &&
    !!dragged &&
    dragged !== k &&
    (!chartSplit || dragged === 'bullets' || k === 'bullets');
  useEffect(() => {
    if (!accepts) setPlace(null);
  }, [accepts]);

  if (!onSlide || !dnd) {
    return (
      <div className="mx-doc-block" style={style}>
        {children}
      </div>
    );
  }
  const sideways = chartSplit && (k === 'chart' || dragged === 'chart');
  const axis = sideways ? 'x' : 'y';
  const order = slideBlocks(slide);
  const at = order.indexOf(k);
  const step =
    sortable && order.length > 1
      ? (delta: -1 | 1) => {
          const other = order[at + delta];
          if (other) onSlide(moveSlideBlock(slide, k, other, delta < 0 ? 'before' : 'after'));
        }
      : undefined;
  return (
    <div
      className="mx-doc-block"
      style={style}
      data-drag-item=""
      data-dragging={dragged === k ? 'true' : undefined}
      data-drop={accepts && place ? place : undefined}
      data-drop-axis={axis}
      onDragOver={
        accepts
          ? (e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              const p = placeFromPointer(e, axis);
              if (p !== place) setPlace(p);
            }
          : undefined
      }
      onDragLeave={
        accepts
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPlace(null);
            }
          : undefined
      }
      onDrop={
        accepts
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              const p = placeFromPointer(e, axis);
              setPlace(null);
              dnd.end();
              if (dragged) onSlide(moveSlideBlock(slide, dragged, k, p));
            }
          : undefined
      }
    >
      <Grip item={{ type: 'block', key: k }} label={SLIDE_BLOCK_LABEL[k]} axis={chartSplit && k === 'chart' ? 'x' : 'y'} onStep={step} />
      {children}
    </div>
  );
}

/** Punkterna på en avsnittsbild (agenda) — går att dra i ordning som andra punkter. */
function AgendaList({ items, onChange }: { items: string[]; onChange?: (next: string[]) => void }) {
  const list = useId();
  const shown = items.slice(0, 8);
  const sort = useSortable('bullet', list, shown.length, onChange ? (from, before) => onChange(reorderList(items, from, before)) : undefined);
  return (
    <ol className="mx-doc-agenda" style={{ marginTop: '2em', display: 'flex', flexDirection: 'column', gap: '0.7em' }}>
      {shown.map((b, i) => (
        <li key={i} style={{ display: 'flex', alignItems: 'baseline', gap: '2em' }} {...sort.itemProps(i)}>
          {onChange && <Grip item={{ type: 'bullet', index: i, list }} label="punkten" onStep={sort.enabled ? sort.step(i) : undefined} />}
          <span style={{ fontSize: pt(11), letterSpacing: '0.16em', color: 'var(--doc-on-feature-muted)' }}>{String(i + 1).padStart(2, '0')}</span>
          <div style={{ fontSize: pt(18), flex: 1 }}>
            <EditableText
              value={b}
              onChange={onChange ? (v) => onChange(items.map((x, j) => (j === i ? v : x))) : undefined}
              placeholder="Punkt"
              onBackspaceEmpty={onChange ? () => onChange(items.filter((_, j) => j !== i)) : undefined}
            />
          </div>
        </li>
      ))}
    </ol>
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
            <DocLogo dark em={1.8} />
            {spec.eyebrow?.trim() ? (
              <div className="mx-slide-vlabel" style={{ height: '24em', marginLeft: 'auto' }}>
                <span>{spec.eyebrow}</span>
              </div>
            ) : null}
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
        <div className="mx-slide-body" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <DocLogo dark em={3.7} />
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
            {!!s.bullets?.length && <AgendaList items={s.bullets} onChange={onSlide ? (next) => set({ bullets: next.length ? next : undefined }) : undefined} />}
          </div>
        </div>
        <FeatureFoot />
      </Feature>
    );
  }

  if (variant === 'statement') {
    const heading = s.heading || '';
    return (
      <Feature photo={photo} shade={45} accent pattern>
        <div className="mx-slide-body">
          {ctx?.label ? <div className="mx-doc-eyebrow">{ctx.label}</div> : null}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', maxWidth: '56.4em' }}>
            <div className="mx-doc-h" style={{ fontSize: pt(statementPt(heading)), lineHeight: 1.1 }}>
              <EditableText value={heading} onChange={text('heading')} placeholder="Budskapet" multiline />
            </div>
            {(s.subheading || onSlide) && (
              <Opt empty={!s.subheading} style={{ fontSize: pt(18), marginTop: '1.6em', maxWidth: '28em' }}>
                <EditableText value={s.subheading || ''} onChange={text('subheading')} placeholder="Avsändare eller förklaring" multiline />
              </Opt>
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
  const chartSplit = variant === 'chart-split';
  const block = (k: SlideBlockKey, node: React.ReactNode, style?: React.CSSProperties) => (
    <SlideBlock k={k} slide={s} onSlide={onSlide} sortable={variant === 'stack' || chartSplit} chartSplit={chartSplit} style={style}>
      {node}
    </SlideBlock>
  );
  const bulletList = (big: boolean) =>
    block(
      'bullets',
      <BulletList items={bullets} onChange={onSlide ? (next) => set({ bullets: next }) : undefined} fontEm={big ? 19 / 12 : 16 / 12} max={slideBulletCap(s)} />
    );
  const callout = s.callout ? block('callout', <CalloutBox callout={s.callout} onChange={onSlide ? (next) => set({ callout: next }) : undefined} />) : null;
  const chart = s.chart
    ? (ratio: number, style: React.CSSProperties) => block('chart', <ChartBlock chart={s.chart!} dark={dark} ratio={ratio} onEdit={onEditChart} />, style)
    : null;
  // Blockens ordning (§ 64.6) — samma som renderaren läser.
  const order = slideBlocks(s);

  let body: React.ReactNode;
  // Foto som går ut i bildens vänsterkant (mallen "Bild och text" utan form).
  let side: React.ReactNode = null;
  if (variant === 'company') {
    const facts = s.kpis ?? [];
    body = (
      <div style={{ display: 'flex', gap: '4.2em', flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1.8em' }}>
          {header(40)}
          {facts.length > 0 &&
            block(
              'kpis',
              <KpiRow
                kpis={facts}
                onChange={onSlide ? (next) => set({ kpis: next }) : undefined}
                valueEm={2}
                widthEm={34}
                perRow={facts.length === 4 ? 2 : Math.min(3, facts.length)}
                max={COMPANY_MAX_FACTS}
                noun="Fakta"
              />
            )}
          {bullets.length > 0 && bulletList(false)}
        </div>
        <div style={{ width: '31.8em', flex: 'none', alignSelf: 'center' }}>
          <MaskedPhoto mask={slideMask(s)} photo={photo} />
        </div>
      </div>
    );
  } else if (variant === 'photo') {
    const mask = slideMask(s);
    const textCol = (
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1.6em' }}>
        {header(34)}
        {bullets.length > 0 && bulletList(false)}
        {callout}
      </div>
    );
    if (mask === 'plain') {
      side = (
        <div className="mx-slide-side">
          <FillPhoto photo={photo} />
        </div>
      );
      body = <div style={{ display: 'flex', flex: 1, minHeight: 0, marginLeft: '34.2em' }}>{textCol}</div>;
    } else {
      body = (
        <div style={{ display: 'flex', gap: '4.2em', flex: 1, minHeight: 0 }}>
          <div style={{ width: '31.2em', flex: 'none', alignSelf: 'center' }}>
            <MaskedPhoto mask={mask} photo={photo} />
          </div>
          {textCol}
        </div>
      );
    }
  } else if (variant === 'timeline') {
    body = (
      <>
        {header(32, '80%')}
        <div style={{ marginTop: '3.6em' }}>
          <TimelineSteps items={bullets} onChange={onSlide ? (next) => set({ bullets: next.length ? next : undefined }) : undefined} />
        </div>
      </>
    );
  } else if (variant === 'split') {
    body = (
      <div style={{ display: 'flex', gap: '4.8em', flex: 1, minHeight: 0 }}>
        <div style={{ width: '27.6em', flex: 'none', display: 'flex', flexDirection: 'column', gap: '2em' }}>
          {header(34)}
          {callout}
        </div>
        <div style={{ flex: 1, minWidth: 0, paddingTop: '3em' }}>{bulletList(true)}</div>
      </div>
    );
  } else if (chartSplit && chart) {
    const chartFirst = order.indexOf('chart') < order.indexOf('bullets');
    const calloutFirst = !!s.callout && order.indexOf('callout') < order.indexOf('bullets');
    const textCol = (
      <div key="text" style={{ width: '25.2em', flex: 'none', display: 'flex', flexDirection: 'column', gap: '1.4em' }}>
        {calloutFirst && callout}
        {bulletList(false)}
        {!calloutFirst && callout}
      </div>
    );
    const chartCol = (
      <div key="chart" style={{ flex: 1, minWidth: 0, display: 'flex' }}>
        {chart(1.45, { flex: 1, display: 'flex', minHeight: 0 })}
      </div>
    );
    body = (
      <>
        {header(32)}
        <div style={{ display: 'flex', gap: '4.2em', flex: 1, minHeight: 0, marginTop: '1.8em' }}>{chartFirst ? [chartCol, textCol] : [textCol, chartCol]}</div>
      </>
    );
  } else {
    const hasKpis = !!s.kpis?.length;
    const hasTable = !!(s.table && s.table.columns.length);
    const alone = hasKpis && !bullets.length && !s.chart && !hasTable && !s.callout && !s.quote;
    const blocks = Number(hasKpis) + Number(bullets.length > 0) + Number(!!s.callout) + Number(!!s.quote);
    const render = (k: SlideBlockKey): React.ReactNode => {
      if (k === 'kpis' && s.kpis)
        return block(
          'kpis',
          <KpiRow kpis={s.kpis} onChange={onSlide ? (next) => set({ kpis: next }) : undefined} valueEm={alone ? (s.kpis.length <= 4 ? 6 : 4.33) : 3.67} />
        );
      if (k === 'bullets') return bulletList(false);
      if (k === 'callout') return callout;
      if (k === 'quote' && s.quote) return block('quote', <QuoteBlock quote={s.quote} onChange={onSlide ? (next) => set({ quote: next }) : undefined} />);
      if (k === 'chart' && chart) return chart(blocks ? 3.4 : 2.5, { flex: 1, minHeight: '10em', display: 'flex' });
      if (k === 'table' && s.table)
        return block('table', <DataTable table={s.table} onChange={onSlide ? (next) => set({ table: next }) : undefined} maxRows={s.chart ? 3 : blocks ? 5 : 9} />);
      return null;
    };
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
          {order.map((k) => (
            <Fragment key={k}>{render(k)}</Fragment>
          ))}
        </div>
      </>
    );
  }

  return (
    <div className="mx-slide">
      {side}
      <div className="mx-slide-body">{body}</div>
      <div className="mx-slide-foot" style={side ? { justifyContent: 'flex-end' } : undefined}>
        {/* Fotot täcker logotypens plats när det går ut i kanten. */}
        {!side && <DocLogo dark={dark} />}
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

function thumbAxis(rail: HTMLElement | null): 'x' | 'y' {
  return rail && getComputedStyle(rail).flexDirection === 'column' ? 'y' : 'x';
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

export function AppearanceBar({
  spec,
  onChange,
  showLabel = true
}: {
  spec: DocumentSpec;
  onChange: (patch: Partial<DocumentSpec>) => void;
  /** Fältet för etiketten (visas på omslaget). */
  showLabel?: boolean;
}) {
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
      {!spec.letter && showLabel && (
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

const GALLERY_ORDER: NewSlideKind[] = [
  'company', 'photo', 'statement', 'timeline', 'content', 'results', 'kpi', 'chart', 'table', 'quote', 'section', 'agenda'
];

/** Mallväljaren (§ 67): varje mall visad som den bild den ger, i dokumentets egna färger. */
function TemplateGallery({
  spec,
  photo,
  onPick,
  onClose
}: {
  spec: DocumentSpec;
  /** Ett foto att visa i mallarnas miniatyrer. */
  photo?: string;
  onPick: (kind: NewSlideKind) => void;
  onClose: () => void;
}) {
  return (
    <div role="dialog" aria-label="Välj mall för den nya bilden">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 font-heading text-[15px] font-semibold text-foreground">Ny bild — välj mall</h3>
        <button type="button" className={BTN} onClick={onClose}>
          <Icon name="x" size={12} /> Avbryt
        </button>
      </div>
      <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
        {GALLERY_ORDER.map((kind) => {
          const sample = newSlide(kind);
          const sampleSpec: DocumentSpec = { ...spec, slides: [sample] };
          const takesPhoto = slidePhotoMode(sample) === 'auto';
          return (
            <button
              key={kind}
              type="button"
              onClick={() => onPick(kind)}
              aria-label={`${NEW_SLIDE_LABEL[kind]}: ${NEW_SLIDE_HINT[kind]}`}
              className="group flex flex-col justify-start rounded-xl border border-default bg-surface p-2 text-left outline-none transition hover:border-strong focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
            >
              <div className="mx-slide-frame" data-thumb="true" aria-hidden>
                <SlideCanvas
                  spec={sampleSpec}
                  index={0}
                  ctx={{ label: '', sectionLabel: kind === 'agenda' ? 'Agenda' : kind === 'section' ? 'Del 01' : '' }}
                  photo={takesPhoto ? photo : undefined}
                  pageNo={2}
                />
              </div>
              <span className="mt-2 block text-[12.5px] font-medium text-foreground">{NEW_SLIDE_LABEL[kind]}</span>
              <span className="block text-[11.5px] leading-snug text-foreground-subtle">{NEW_SLIDE_HINT[kind]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const photoUrl = (id: string) => `/api/kommunikation/resources/${id}/file?thumb=1`;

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
  // Fotoväljaren (§ 67): bildbankens foton hämtas första gången den öppnas.
  const [photoOpen, setPhotoOpen] = useState(false);
  const [bank, setBank] = useState<PickerPhoto[] | null>(null);
  const [bankError, setBankError] = useState<string | null>(null);
  const total = slides.length + 2;
  const cur = Math.min(current, total - 1);
  const slideIdx = cur - 1;
  const slide = slideIdx >= 0 && slideIdx < slides.length ? slides[slideIdx] : null;
  const contexts = useMemo(() => slideContexts(spec), [spec]);
  const railRef = useRef<HTMLDivElement>(null);
  // Dra och släpp i bildlisten (§ 64.6): bilder byter ordning, och en punkt,
  // ett nyckeltal eller ett block som släpps på en bild flyttas dit.
  const dnd = useDocDnd();
  const dragItem = onChange ? dnd?.item ?? null : null;
  const [thumbOver, setThumbOver] = useState<{ i: number; place: DropPlace | 'into' } | null>(null);
  const [dropNote, setDropNote] = useState<string | null>(null);

  // Fotot per bild enligt SAMMA plan som renderaren läser (§ 67): det som
  // valts för bilden, annars dokumentets foton i tur och ordning.
  const photoAt = useMemo(
    () =>
      photoPlan(spec).map((slot) => {
        if (slot === null) return undefined;
        if (typeof slot === 'string') return photoUrl(slot);
        return photos.length ? photos[slot % photos.length].url : undefined;
      }),
    [photos, spec]
  );

  useEffect(() => {
    if (!photoOpen || bank !== null || bankError) return;
    let alive = true;
    fetch('/api/documents/photos', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { photos?: PickerPhoto[] };
        if (alive) setBank(Array.isArray(body.photos) ? body.photos : []);
      })
      .catch(() => {
        if (alive) setBankError('Bildbanken kunde inte hämtas. Stäng väljaren och försök igen.');
      });
    return () => {
      alive = false;
    };
  }, [photoOpen, bank, bankError]);

  useEffect(() => {
    if (!dragItem) setThumbOver(null);
    else setDropNote(null);
  }, [dragItem]);

  useEffect(() => {
    setEditChart(false);
    setAddOpen(false);
    setDropNote(null);
    setBankError(null);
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

  // Fotot på bilden som visas: omslaget och avslutet bär sitt val på dokumentet.
  const photoMode: 'auto' | 'explicit' | 'never' =
    cur === 0 || cur === total - 1 ? 'auto' : slide ? slidePhotoMode(slide) : 'never';
  const photoValue = cur === 0 ? spec.cover_photo : cur === total - 1 ? spec.closing_photo : slide?.photo;
  function pickPhoto(next: string | undefined) {
    if (!onChange) return;
    if (cur === 0) onChange({ ...spec, cover_photo: next });
    else if (cur === total - 1) onChange({ ...spec, closing_photo: next });
    else if (slide) setSlide({ ...slide, photo: next });
  }
  const hasMask = !!slide && (slide.layout === 'company' || slide.layout === 'photo');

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

  /** Var i bildlisten det som dras får släppas (null = inte här). */
  function thumbPlace(i: number, e: React.DragEvent): DropPlace | 'into' | null {
    if (!dragItem) return null;
    const isSlide = i >= 1 && i <= slides.length;
    if (dragItem.type === 'slide') {
      // Omslaget står alltid först och avslutet sist.
      if (i === 0) return 'after';
      if (i === total - 1) return 'before';
      const vertical = !!railRef.current && getComputedStyle(railRef.current).flexDirection === 'column';
      return placeFromPointer(e, vertical ? 'y' : 'x');
    }
    if (dragItem.type === 'row') return null;
    return isSlide && i !== cur ? 'into' : null;
  }

  function dropOnThumb(i: number, place: DropPlace | 'into') {
    const item = dragItem;
    dnd?.end();
    setThumbOver(null);
    if (!item) return;
    if (item.type === 'slide') {
      if (place === 'into') return;
      const before = Math.min(slides.length, Math.max(0, i - 1 + (place === 'after' ? 1 : 0)));
      const next = reorderList(slides, item.index, before);
      if (next === slides) return;
      setSlides(next);
      setCurrent((before > item.index ? before - 1 : before) + 1);
      return;
    }
    if (item.type === 'row' || slideIdx < 0 || slideIdx >= slides.length) return;
    const move: SlideMove =
      item.type === 'block' ? { type: 'block', key: item.key } : item.type === 'bullet' ? { type: 'bullet', index: item.index } : { type: 'kpi', index: item.index };
    const res = moveToSlide(slides, slideIdx, i - 1, move);
    if (res.error) {
      setDropNote(res.error);
      return;
    }
    if (res.slides === slides) return;
    setSlides(res.slides);
    // Visa var det hamnade.
    setCurrent(i);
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
      ].filter((el) => slideAccepts(slide, el.key as SlideBlockKey)) as Array<{ key: Parameters<typeof toggle>[0]; label: string; on: boolean }>
    : [];
  // Avsnittsbilder bär rubrik (och ev. agenda) — där visas inga blockval.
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
          {Array.from({ length: total }, (_, i) => {
            const movable = !!onChange && !!dnd && i >= 1 && i <= slides.length && slides.length > 1;
            const over = thumbOver?.i === i ? thumbOver.place : undefined;
            return (
              <div
                key={i}
                role="button"
                tabIndex={0}
                data-thumb-index={i}
                onClick={() => setCurrent(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setCurrent(i);
                  }
                }}
                aria-current={i === cur}
                aria-label={`Bild ${i + 1}`}
                title={movable ? 'Dra för att byta plats på bilden' : undefined}
                draggable={movable}
                onDragStart={
                  movable
                    ? (e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('application/x-movexum-doc', 'slide');
                        requestAnimationFrame(() => dnd?.begin({ type: 'slide', index: i - 1 }));
                      }
                    : undefined
                }
                onDragEnd={movable ? () => dnd?.end() : undefined}
                onDragOver={
                  dragItem
                    ? (e) => {
                        const place = thumbPlace(i, e);
                        if (!place) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (thumbOver?.i !== i || thumbOver.place !== place) setThumbOver({ i, place });
                      }
                    : undefined
                }
                onDragLeave={
                  dragItem
                    ? (e) => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        setThumbOver((prev) => (prev?.i === i ? null : prev));
                      }
                    : undefined
                }
                onDrop={
                  dragItem
                    ? (e) => {
                        const place = thumbPlace(i, e);
                        if (!place) return;
                        e.preventDefault();
                        e.stopPropagation();
                        dropOnThumb(i, place);
                      }
                    : undefined
                }
                data-dragging={dragItem?.type === 'slide' && dragItem.index === i - 1 ? 'true' : undefined}
                data-drop={over}
                data-drop-axis={over && over !== 'into' ? thumbAxis(railRef.current) : undefined}
                className={`mx-doc-thumb group relative w-[112px] shrink-0 rounded-lg p-1 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila @2xl:w-full ${
                  i === cur ? 'bg-canvas-muted ring-2 ring-brand' : 'hover:bg-canvas-muted'
                }`}
              >
                <div className="mx-slide-frame" data-thumb="true">
                  {canvas(i, false)}
                </div>
                <span className="mt-1 block text-[10.5px] tabular-nums text-foreground-subtle">{i + 1}</span>
              </div>
            );
          })}
          {onChange && (
            <div className="relative shrink-0">
              <button
                type="button"
                className={`${BTN} h-full w-[112px] justify-center @2xl:h-auto @2xl:w-full ${addOpen ? CHIP_ON : ''}`}
                onClick={() => setAddOpen((v) => !v)}
                aria-expanded={addOpen}
                title="Lägg till en bild från en mall"
              >
                <Icon name="plus" size={12} /> Ny bild
              </button>
            </div>
          )}
        </div>

        {/* Bilden */}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 @2xl:p-6" tabIndex={-1}>
          <div className="mx-auto w-full max-w-[1100px]">
            {addOpen && onChange ? (
              <TemplateGallery spec={spec} photo={photos[0]?.url} onPick={add} onClose={() => setAddOpen(false)} />
            ) : (
            <>
            {onChange && meta && (
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <AppearanceBar spec={spec} onChange={meta} showLabel={cur === 0} />
                {photoMode !== 'never' && (
                  <button
                    type="button"
                    className={`${BTN} ${photoOpen ? CHIP_ON : ''}`}
                    onClick={() => setPhotoOpen((v) => !v)}
                    aria-expanded={photoOpen}
                    title="Välj foto ur bildbanken för den här bilden"
                  >
                    <Icon name="image" size={12} /> Byt bild
                  </button>
                )}
                {hasMask && slide && (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-foreground-muted">
                    Bildform
                    {PHOTO_MASKS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={slideMask(slide) === m}
                        onClick={() => setSlide({ ...slide, mask: m })}
                        className={`rounded-md border px-2 py-0.5 transition ${slideMask(slide) === m ? CHIP_ON : 'border-default hover:border-strong'}`}
                      >
                        {PHOTO_MASK_LABEL[m]}
                      </button>
                    ))}
                  </span>
                )}
              </div>
            )}
            <div className="mx-slide-frame">{canvas(cur, !!onChange)}</div>

            {onChange && photoOpen && photoMode !== 'never' && (
              <PhotoPicker
                photos={bank}
                error={bankError}
                value={photoValue}
                allowAuto={photoMode === 'auto'}
                onPick={pickPhoto}
                onClose={() => setPhotoOpen(false)}
              />
            )}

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

            {dropNote && (
              <p className="mt-3 rounded-lg bg-movexum-pastell-orange px-3 py-1.5 text-[12.5px] text-movexum-morkorange" role="status">
                {dropNote}
              </p>
            )}

            {onChange && slide && !isSection && elements.length > 0 && (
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
            </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
