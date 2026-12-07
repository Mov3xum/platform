import pptxgen from 'pptxgenjs';
import type { DocumentSpec, DocumentLogo, DocumentLogos, DocumentPhoto, SlideSpec, SlideBlockKey, KpiSpec, CalloutSpec, QuoteSpec, ChartSpec, TableSpec } from './types';
import { FONT_HEADING, FONT_BODY, hex, accentTheme, accentOnDark, trendColor, AI_DISCLAIMER, LOGO_RATIO } from './brand';
import { resolveLogos } from './assets';
import { splitKpiValue, chartNumberFormat, estimateLines, fitLogo } from './deck-layout';
import { seriesColors, shareRows, chartDecimals, valueLabel } from './chart-design';
import {
  COMPANY_MAX_BULLETS,
  COMPANY_MAX_FACTS,
  PHOTO_MAX_BULLETS,
  SLIDE_BLOCK_ORDER,
  TIMELINE_MAX_STEPS,
  isTemplateLayout,
  photoPlan,
  slideBlocks,
  slideMask,
  splitStep,
  statementPatternBox,
  statementPt,
  type PhotoSlot
} from './doc-layout';
import { deckPoints, framePath, maskPath } from './deck-shapes';
import { logoFramePng, type LogoFrame } from './logo-mask';
import type { SlidePhotoMask } from './types';
import type { DeckBackend, DeckSlide } from './deck-canvas';

// PowerPoint-renderare (pptxgenjs, ren JS) i Movexums formspråk (§ 2, § 62),
// samma som i Movexums sociala kanaler:
//
// - Fotot bär omslag, sektioner, citat och avslut (bildbanken i
//   Kommunikationsportalen) med en jämn mörk ton över bilden och vit text.
//   Utan foto: helsvart yta med samma typografi.
// - Svart, vitt och EN accentfärg per presentation — aldrig hela paletten.
// - Sora i normal vikt för rubriker, versala etiketter med stort spärrning,
//   tunna linjer, mycket luft. Inga kort, skuggor, ringar, prickar eller
//   gradienter. Staplar och ytor har mjukt rundade hörn.
//
// Allt ritas på slide masters, så en bild som läggs till i PowerPoint får samma
// yta och sidfot. Deterministiskt: samma spec ger samma fil. Logotypen är
// alltid en bild (tenantens uppladdade logotyp, § 66) — aldrig text.

const W = 13.333;
const H = 7.5;
const MX = 0.8;
const TOP = 0.7;
const FOOT_Y = 7.0;
const BOTTOM = 6.6;
const CW = W - MX * 2;

const WHITE = 'FFFFFF';
const BLACK = '121212';

interface Palette {
  dark: boolean;
  bg: string;
  ink: string;
  soft: string;
  muted: string;
  rule: string;
  strong: string;
  /** Diskret yta (insiktsrutor) — mjukt rundad, ingen kant. */
  panel: string;
  accent: string;
}

function palette(dark: boolean, accent: string): Palette {
  return dark
    ? { dark, bg: BLACK, ink: 'F2F2F2', soft: 'C8C8CC', muted: '8A8A92', rule: '2E2E33', strong: 'F2F2F2', panel: '1F1F23', accent }
    : { dark, bg: WHITE, ink: BLACK, soft: '3F3F46', muted: '76767E', rule: 'E4E4E7', strong: BLACK, panel: 'F4F4F5', accent };
}

interface Ctx {
  pptx: DeckBackend;
  P: Palette;
  logoLight: DeckLogo | null;
  logoDark: DeckLogo | null;
  /** Logotypen som form över ett foto (§ 67), och färdiga ramar per mått + färg. */
  maskLogo: DocumentLogo | null;
  frames: Map<string, LogoFrame | null>;
  photos: DocumentPhoto[];
  /** Uttryckligt valda foton per id, och fotot per bild (omslag, bilderna, avslut). */
  bank: Record<string, DocumentPhoto>;
  plan: PhotoSlot[];
  /** Platsen i planen för bilden som ritas. */
  at: number;
  /** Accentens grundfärg — bär vit text (budskapsbilden), även i mörkt tema. */
  accentBase: string;
  date: string;
  eyebrow: string;
  section: string | null;
  sectionNo: number;
}

const MASTER_CONTENT = 'MOVEXUM_CONTENT';
const MASTER_FEATURE = 'MOVEXUM_FEATURE';

function dataUri(buf: Buffer, mime: string): string {
  return `${mime};base64,${buf.toString('base64')}`;
}

/** Logotyp som pptxgenjs-data + mått (för att passa in den utan förvrängning). */
interface DeckLogo {
  data: string;
  width: number;
  height: number;
}

function deckLogo(logo: DocumentLogo | undefined): DeckLogo | null {
  if (!logo) return null;
  return { data: dataUri(logo.data, logo.type === 'png' ? 'image/png' : 'image/jpeg'), width: logo.width, height: logo.height };
}

/**
 * Ritar logotypen på en plats med höjden `h` (vänsterställd, eller centrerad
 * kring `x` med `center`). Saknas logotypen ritas ingenting — aldrig text.
 */
function wordmark(slide: DeckSlide, logo: DeckLogo | null, x: number, y: number, h: number, center = false) {
  if (!logo) return;
  const box = fitLogo(logo, h, LOGO_RATIO);
  slide.addImage({ data: logo.data, x: center ? x - box.w / 2 : x, y: y + box.dy, w: box.w, h: box.h, altText: 'Logotyp' });
}

/** Versal etikett med stort spärrning — Movexums signatur i alla kanaler. */
function eyebrow(slide: DeckSlide, text: string, x: number, y: number, w: number, color: string, size = 10) {
  slide.addText(text.toUpperCase(), { x, y, w, h: 0.3, fontSize: size, color, fontFace: FONT_BODY, charSpacing: 2.5, margin: 0, valign: 'top' });
}

function defineMasters(ctx: Ctx) {
  const { pptx, P } = ctx;
  const logo = P.dark ? ctx.logoDark : ctx.logoLight;
  const objects: pptxgen.SlideMasterProps['objects'] = [
    {
      text: {
        text: `${AI_DISCLAIMER} · ${ctx.date}`,
        options: { x: W - MX - 7.2, y: FOOT_Y, w: 6.7, h: 0.26, fontSize: 8, color: P.muted, fontFace: FONT_BODY, align: 'right', valign: 'middle', margin: 0 }
      }
    }
  ];
  if (logo) {
    const box = fitLogo(logo, 0.14, LOGO_RATIO);
    objects.unshift({ image: { x: MX, y: FOOT_Y + 0.06 + box.dy, w: box.w, h: box.h, data: logo.data } });
  }
  pptx.defineSlideMaster({
    title: MASTER_CONTENT,
    background: { color: P.bg },
    objects,
    slideNumber: { x: W - MX - 0.4, y: FOOT_Y, w: 0.4, h: 0.26, fontFace: FONT_BODY, fontSize: 8, color: P.muted, align: 'right' }
  });
  pptx.defineSlideMaster({ title: MASTER_FEATURE, background: { color: BLACK } });
}

// ── Fotoytor ──────────────────────────────────────────────────────────────

/**
 * Fotot för bilden som ritas, enligt planen (§ 67): det användaren valt, annars
 * plattformens foton i tur och ordning. Ett valt foto som inte kunde läsas ger
 * ingen bild — aldrig ett annat foto än det som valts.
 */
function currentPhoto(ctx: Ctx): DocumentPhoto | null {
  const slot = ctx.plan[ctx.at];
  if (slot === null || slot === undefined) return null;
  if (typeof slot === 'string') return ctx.bank[slot] ?? null;
  return ctx.photos.length ? ctx.photos[slot % ctx.photos.length] : null;
}

/** Foto som fyller rutan utan förvrängning (beskärs, toppen prioriteras). */
function addPhoto(slide: DeckSlide, photo: DocumentPhoto, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / photo.width, h / photo.height);
  const iw = photo.width * scale;
  const ih = photo.height * scale;
  slide.addImage({
    data: dataUri(photo.data, photo.type === 'png' ? 'image/png' : 'image/jpeg'),
    x, y, w: iw, h: ih,
    sizing: { type: 'crop', x: (iw - w) / 2, y: (ih - h) * 0.35, w, h },
    altText: photo.alt || 'Foto'
  });
}

/** Mörk, jämn ton över fotot så att vit text alltid går att läsa. */
function addShade(slide: DeckSlide, x: number, y: number, w: number, h: number, transparency = 45) {
  slide.addShape('rect', { x, y, w, h, fill: { color: BLACK, transparency }, line: { type: 'none' } });
}

/** Feature-yta: helbildsfoto med ton, eller helsvart. */
function featureSlide(ctx: Ctx, shade = 45): DeckSlide {
  const slide = ctx.pptx.addSlide({ masterName: MASTER_FEATURE });
  const photo = currentPhoto(ctx);
  if (photo) {
    addPhoto(slide, photo, 0, 0, W, H);
    addShade(slide, 0, 0, W, H, shade);
  }
  return slide;
}

function featureFooter(slide: DeckSlide, ctx: Ctx) {
  wordmark(slide, ctx.logoDark, MX, FOOT_Y + 0.04, 0.16);
  slide.addText(`${AI_DISCLAIMER} · ${ctx.date}`, {
    x: W - MX - 7, y: FOOT_Y, w: 7, h: 0.26, fontSize: 8, color: 'C8C8CC', fontFace: FONT_BODY, align: 'right', valign: 'middle', margin: 0
  });
}

/** Stående etikett med en tunn linje under — som i Movexums inlägg. */
function verticalLabel(slide: DeckSlide, text: string, x: number, y: number, len: number, color: string) {
  const label = text.toUpperCase();
  const tw = Math.min(len - 0.6, 0.16 * label.length + 0.3);
  // Roterad 270°: rutan roterar kring sin mitt.
  const cx = x + 0.15;
  const cy = y + tw / 2;
  slide.addText(label, {
    x: cx - tw / 2, y: cy - 0.15, w: tw, h: 0.3, rotate: 270, fontSize: 11, color, fontFace: FONT_BODY, charSpacing: 4, margin: 0, align: 'center', valign: 'middle'
  });
  const ly = y + tw + 0.25;
  if (y + len - ly > 0.4) slide.addShape('line', { x: cx, y: ly, w: 0, h: y + len - ly, line: { color, width: 0.75 } });
}

// ── Rubrikblock på innehållsbilder ────────────────────────────────────────

function addHeader(slide: DeckSlide, ctx: Ctx, s: SlideSpec, box: { x: number; w: number; size: number }): number {
  const { P } = ctx;
  let y = TOP;
  const label = ctx.section || ctx.eyebrow;
  if (label) {
    eyebrow(slide, label, box.x, y, box.w, P.muted);
    y += 0.5;
  }
  if (s.heading) {
    let size = box.size;
    let lines = estimateLines(s.heading, box.w, size, 0.55);
    while (lines > 3 && size > 22) {
      size -= 2;
      lines = estimateLines(s.heading, box.w, size, 0.55);
    }
    const h = (lines * size * 1.14) / 72 + 0.06;
    slide.addText(s.heading, { x: box.x, y, w: box.w, h, fontSize: size, color: P.ink, fontFace: FONT_HEADING, valign: 'top', margin: 0, lineSpacingMultiple: 1.0 });
    y += h + 0.2;
  }
  if (s.subheading) {
    const lines = Math.min(3, estimateLines(s.subheading, box.w, 15, 0.5));
    const h = (lines * 15 * 1.32) / 72 + 0.06;
    slide.addText(s.subheading, { x: box.x, y, w: box.w, h, fontSize: 15, color: P.soft, fontFace: FONT_BODY, valign: 'top', margin: 0, lineSpacingMultiple: 1.12 });
    y += h + 0.1;
  }
  return y + 0.3;
}

// ── Listor: numrerade rader åtskilda av tunna linjer ──────────────────────

function addList(slide: DeckSlide, ctx: Ctx, bullets: string[], x: number, y: number, w: number, maxH: number, big: boolean) {
  const { P } = ctx;
  if (!bullets.length) return y;
  const numW = big ? 0.75 : 0.6;
  const textW = w - numW;
  const pad = big ? 0.44 : 0.32;
  let size = big ? 19 : 16;
  const need = (fs: number) => bullets.reduce((sum, b) => sum + (estimateLines(b, textW, fs, 0.5) * fs * 1.28) / 72 + pad, 0);
  while (need(size) > maxH && size > 12) size -= 1;
  const extra = big ? Math.max(0, Math.min(0.3, (maxH - need(size)) / bullets.length)) : 0;
  let cy = y;
  bullets.forEach((b, i) => {
    const textH = (estimateLines(b, textW, size, 0.5) * size * 1.28) / 72;
    slide.addShape('line', { x, y: cy, w, h: 0, line: { color: P.rule, width: 0.75 } });
    slide.addText(String(i + 1).padStart(2, '0'), {
      x, y: cy + 0.19, w: numW, h: 0.3, fontSize: big ? 12 : 11, color: P.muted, fontFace: FONT_BODY, charSpacing: 2, margin: 0, valign: 'top'
    });
    slide.addText(b, { x: x + numW, y: cy + 0.15, w: textW, h: textH + 0.1, fontSize: size, color: P.ink, fontFace: FONT_BODY, margin: 0, valign: 'top', lineSpacingMultiple: 1.08 });
    cy += textH + pad + extra;
  });
  slide.addShape('line', { x, y: cy, w, h: 0, line: { color: P.rule, width: 0.75 } });
  return cy + 0.2;
}

// ── Nyckeltal: stora siffror, tunna avdelare, ingen ram ───────────────────

function addStats(
  slide: DeckSlide,
  ctx: Ctx,
  kpis: KpiSpec[],
  x: number,
  y: number,
  w: number,
  maxFs: number,
  opts: { minFs?: number; perRow?: number } = {}
): number {
  const { P } = ctx;
  const perRow = opts.perRow ?? (kpis.length <= 4 ? kpis.length : Math.ceil(kpis.length / 2));
  const colW = w / perRow;
  const pad = 0.3;
  const parts = kpis.map((k) => splitKpiValue(k.value));
  const longest = Math.max(...parts.map((p) => p.number.length + p.suffix.length * 0.45), 1);
  const fs = Math.max(opts.minFs ?? 26, Math.min(maxFs, ((colW - pad - 0.1) * 72) / (longest * 0.6)));
  const valueH = (fs * 1.08) / 72;
  let cy = y;
  for (let r = 0; r < kpis.length; r += perRow) {
    const row = kpis.slice(r, r + perRow);
    const hasMeta = row.some((k) => k.caption || k.delta);
    const rowH = 0.45 + valueH + (hasMeta ? 0.62 : 0.12);
    row.forEach((k, i) => {
      const x0 = x + i * colW;
      const tx = i === 0 ? x0 : x0 + pad;
      const tw = colW - (i === 0 ? pad : pad * 2) + (i === row.length - 1 ? pad : 0);
      if (i > 0) slide.addShape('line', { x: x0, y: cy, w: 0, h: rowH, line: { color: P.rule, width: 0.75 } });
      eyebrow(slide, k.label, tx, cy, tw, P.muted, 9);
      const p = parts[r + i];
      const runs: pptxgen.TextProps[] = [{ text: p.number, options: { fontSize: fs } }];
      if (p.suffix) runs.push({ text: ` ${p.suffix}`, options: { fontSize: Math.round(fs * 0.42) } });
      slide.addText(runs, { x: tx, y: cy + 0.42, w: tw, h: valueH, color: P.ink, fontFace: FONT_HEADING, margin: 0, valign: 'bottom' });
      const meta: pptxgen.TextProps[] = [];
      if (k.delta) meta.push({ text: k.delta, options: { color: k.trend === 'down' ? hex(trendColor('down')) : P.accent, bold: true } });
      if (k.caption) meta.push({ text: `${k.delta ? '  ' : ''}${k.caption}`, options: { color: P.soft } });
      if (meta.length) slide.addText(meta, { x: tx, y: cy + 0.5 + valueH, w: tw, h: 0.52, fontSize: 12, fontFace: FONT_BODY, margin: 0, valign: 'top' });
    });
    cy += rowH + 0.35;
  }
  return cy;
}

// ── Insikt och citat ──────────────────────────────────────────────────────

function addCallout(slide: DeckSlide, ctx: Ctx, c: CalloutSpec, x: number, y: number, w: number): number {
  const { P } = ctx;
  const bodyLines = estimateLines(c.body, w - 0.6, 14, 0.5);
  const h = Math.min(2.8, 0.5 + (c.title ? 0.4 : 0) + (bodyLines * 14 * 1.32) / 72);
  slide.addShape('roundRect', { x, y, w, h, rectRadius: 0.16, fill: { color: P.panel }, line: { type: 'none' } });
  const runs: pptxgen.TextProps[] = [];
  if (c.title) runs.push({ text: c.title.toUpperCase(), options: { fontSize: 9.5, color: P.muted, charSpacing: 4, breakLine: true, paraSpaceAfter: 6 } });
  runs.push({ text: c.body, options: { fontSize: 14, color: P.ink } });
  slide.addText(runs, { x: x + 0.3, y: y + 0.24, w: w - 0.6, h: h - 0.42, fontFace: FONT_BODY, valign: 'top', margin: 0, lineSpacingMultiple: 1.14, fit: 'shrink' });
  return y + h + 0.25;
}

function addQuoteSlide(ctx: Ctx, s: SlideSpec, q: QuoteSpec) {
  const slide = featureSlide(ctx, 50);
  if (s.heading) eyebrow(slide, s.heading, MX, TOP, 9, 'E4E4E7');
  const size = q.text.length > 220 ? 26 : q.text.length > 120 ? 32 : 40;
  const lines = estimateLines(q.text, 10.6, size, 0.55);
  const th = Math.min(4.4, (lines * size * 1.18) / 72 + 0.1);
  const y = Math.max(1.6, (H - th) / 2 - 0.2);
  slide.addText(`“${q.text}”`, { x: MX, y, w: 10.6, h: th, fontSize: size, color: WHITE, fontFace: FONT_HEADING, margin: 0, valign: 'top', lineSpacingMultiple: 1.04, fit: 'shrink' });
  if (q.attribution) {
    slide.addShape('line', { x: MX, y: y + th + 0.4, w: 0.5, h: 0, line: { color: WHITE, width: 0.75 } });
    eyebrow(slide, q.attribution, MX + 0.7, y + th + 0.27, 9, WHITE, 10);
  }
  featureFooter(slide, ctx);
  if (s.notes) slide.addNotes(s.notes);
}

// ── Tabell: tunna linjer, versal rubrikrad, siffror högerställda ──────────

function isNumericCell(v: string | number): boolean {
  if (typeof v === 'number') return true;
  const t = String(v).trim();
  return /\d/.test(t) && /^[-+−]?[\d\s .,]+(%|\s?[a-zA-ZåäöÅÄÖ]{1,4})?$/.test(t);
}

function addTable(slide: DeckSlide, ctx: Ctx, table: TableSpec, x: number, y: number, w: number, maxH: number) {
  const { P } = ctx;
  const rowH = 0.46;
  const rows = table.rows.slice(0, Math.max(1, Math.floor((maxH - 0.75) / rowH)));
  const hidden = table.rows.length - rows.length;
  const cols = table.columns.length;
  const numeric = table.columns.map((_, ci) => rows.length > 0 && rows.every((r) => r[ci] === undefined || r[ci] === '' || isNumericCell(r[ci])));
  const emphCol = table.emphasizeLastColumn ? cols - 1 : -1;
  const none = { type: 'none' as const };
  const align = (ci: number) => (numeric[ci] ? 'right' : 'left') as 'right' | 'left';
  // OBS: pptxgenjs tolkar cellmarginaler i TUM.
  const margin = (ci: number, b: number) => [0, ci === cols - 1 ? 0 : 0.12, b, ci === 0 ? 0 : 0.12] as [number, number, number, number];
  const header = table.columns.map((c, ci) => ({
    text: c.toUpperCase(),
    options: {
      color: P.muted, fontSize: 9, charSpacing: 3, fontFace: FONT_BODY, valign: 'bottom' as const, align: align(ci),
      border: [none, none, { type: 'solid' as const, color: P.strong, pt: 1 }, none] as [pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps],
      margin: margin(ci, 0.09)
    }
  }));
  const body = rows.map((r) =>
    table.columns.map((_, ci) => {
      const v = r[ci];
      const text = typeof v === 'number' ? valueLabel(v, Number.isInteger(v) ? 0 : 1) : String(v ?? '');
      return {
        text,
        options: {
          color: ci === emphCol ? P.accent : P.ink, fontSize: 13, fontFace: ci === emphCol || ci === 0 ? FONT_HEADING : FONT_BODY,
          valign: 'middle' as const, align: align(ci),
          border: [none, none, { type: 'solid' as const, color: P.rule, pt: 0.75 }, none] as [pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps],
          margin: margin(ci, 0)
        }
      };
    })
  );
  const weights = table.columns.map((c, ci) => Math.max(c.length * 0.8, ...rows.map((r) => String(r[ci] ?? '').length), 4));
  const sum = weights.reduce((a, b) => a + b, 0);
  let colW = weights.map((wt) => Math.max(0.9, (wt / sum) * w));
  const k = w / colW.reduce((a, b) => a + b, 0);
  colW = colW.map((c) => c * k);
  slide.addTable([header, ...body], { x, y, w, colW, rowH: [0.42, ...rows.map(() => rowH)], autoPage: false });
  if (hidden > 0) {
    slide.addText(`+ ${hidden} rader till i underlaget`, { x, y: y + 0.42 + rows.length * rowH + 0.12, w, h: 0.28, fontSize: 10, color: P.muted, fontFace: FONT_BODY, margin: 0 });
  }
}

// ── Diagram: rundade staplar i accent + gråskala, inga ringar ─────────────

function addLegend(slide: DeckSlide, ctx: Ctx, names: string[], colors: string[], x: number, y: number, w: number) {
  let lx = x + w;
  for (let i = names.length - 1; i >= 0; i--) {
    const label = names[i].slice(0, 28);
    const tw = Math.max(0.4, label.length * 0.085) + 0.45;
    lx -= tw;
    slide.addShape('roundRect', { x: lx, y: y + 0.11, w: 0.26, h: 0.07, rectRadius: 0.035, fill: { color: colors[i] }, line: { type: 'none' } });
    slide.addText(label, { x: lx + 0.34, y, w: tw - 0.34, h: 0.3, fontSize: 11, color: ctx.P.soft, fontFace: FONT_BODY, margin: 0, valign: 'middle' });
  }
}

function addChart(slide: DeckSlide, ctx: Ctx, chart: ChartSpec, x: number, y: number, w: number, h: number) {
  if (chart.title) {
    eyebrow(slide, chart.title, x, y, w, ctx.P.muted, 9.5);
    y += 0.5;
    h -= 0.5;
  }
  if (chart.type === 'pie' || chart.type === 'donut') return addShareRows(slide, ctx, chart, x, y, w, h);
  if (chart.type === 'hbar') return addHBars(slide, ctx, chart, x, y, w, h);
  if (chart.type === 'bar' && chart.categories.length <= 16) return addVBars(slide, ctx, chart, x, y, w, h);
  return addLineChart(slide, ctx, chart, x, y, w, h);
}

function addHBars(slide: DeckSlide, ctx: Ctx, chart: ChartSpec, x: number, y: number, w: number, h: number) {
  const { P } = ctx;
  const ns = chart.series.length;
  const colors = seriesColors(P.accent, ns, P.dark).map(hex);
  if (ns > 1) addLegend(slide, ctx, chart.series.map((s) => s.name), colors, x, y - 0.45, w);
  const all = chart.series.flatMap((s) => s.values);
  const dec = chartDecimals(all);
  const max = Math.max(...all.map((v) => Math.abs(v)), 1);
  const n = Math.max(1, chart.categories.length);
  const rowH = Math.min(0.62, h / n);
  const labelW = Math.min(w * 0.32, Math.max(1.1, Math.max(...chart.categories.map((c) => Math.min(30, c.length))) * 0.095 + 0.2));
  const valueW = 1.3;
  const plotW = w - labelW - valueW;
  const thick = Math.min(0.26, (rowH * 0.5) / ns);
  const fs = rowH < 0.42 ? 11 : 13;
  chart.categories.forEach((cat, ci) => {
    const cy = y + ci * rowH + rowH / 2;
    slide.addText(cat, { x, y: cy - rowH / 2, w: labelW - 0.15, h: rowH, fontSize: fs, color: P.ink, fontFace: FONT_BODY, margin: 0, valign: 'middle', fit: 'shrink' });
    chart.series.forEach((s, si) => {
      const v = s.values[ci] ?? 0;
      const bw = Math.max(thick, (Math.abs(v) / max) * plotW);
      const by = cy - (thick * ns) / 2 + si * thick;
      slide.addShape('roundRect', { x: x + labelW, y: by + 0.015, w: bw, h: thick - 0.03, rectRadius: (thick - 0.03) / 2, fill: { color: colors[si] }, line: { type: 'none' } });
      if (ns === 1) {
        slide.addText(valueLabel(v, dec, chart.unit), { x: x + labelW + bw + 0.14, y: cy - 0.17, w: valueW, h: 0.34, fontSize: fs, color: P.ink, fontFace: FONT_HEADING, margin: 0, valign: 'middle' });
      }
    });
  });
}

function addVBars(slide: DeckSlide, ctx: Ctx, chart: ChartSpec, x: number, y: number, w: number, h: number) {
  const { P } = ctx;
  const ns = chart.series.length;
  const colors = seriesColors(P.accent, ns, P.dark).map(hex);
  if (ns > 1) addLegend(slide, ctx, chart.series.map((s) => s.name), colors, x, y - 0.45, w);
  const all = chart.series.flatMap((s) => s.values);
  const dec = chartDecimals(all);
  const n = Math.max(1, chart.categories.length);
  const stacked = !!chart.stacked && ns > 1;
  const totals = chart.categories.map((_, ci) => chart.series.reduce((a, s) => a + Math.abs(s.values[ci] ?? 0), 0));
  const max = Math.max(...(stacked ? totals : all.map((v) => Math.abs(v))), 1);
  const labelH = 0.45;
  const valueH = ns === 1 || stacked ? 0.4 : 0.1;
  const base = y + h - labelH;
  const plotH = h - labelH - valueH;
  const band = w / n;
  const group = Math.min(band * 0.62, stacked ? 1.1 : 0.9 * ns);
  const bw = stacked ? group : group / ns;
  const fs = n > 10 ? 10 : 12;
  slide.addShape('line', { x, y: base, w, h: 0, line: { color: P.rule, width: 0.75 } });
  chart.categories.forEach((cat, ci) => {
    const gx = x + ci * band + (band - group) / 2;
    let stackTop = base;
    chart.series.forEach((s, si) => {
      const v = Math.abs(s.values[ci] ?? 0);
      const bh = Math.max(0.04, (v / max) * plotH);
      const bx = stacked ? gx : gx + si * bw + 0.03;
      const by = stacked ? stackTop - bh : base - bh;
      const width = stacked ? bw : bw - 0.06;
      slide.addShape('roundRect', { x: bx, y: by, w: width, h: bh, rectRadius: Math.min(0.08, width / 2, bh / 2), fill: { color: colors[si] }, line: { type: 'none' } });
      if (stacked) stackTop -= bh;
    });
    const topV = stacked ? totals[ci] : ns === 1 ? chart.series[0].values[ci] ?? 0 : null;
    if (topV !== null) {
      const top = stacked ? stackTop : base - Math.max(0.04, (Math.abs(topV) / max) * plotH);
      slide.addText(valueLabel(topV, dec, chart.unit), { x: x + ci * band, y: top - 0.38, w: band, h: 0.32, fontSize: fs, color: P.ink, fontFace: FONT_HEADING, align: 'center', valign: 'bottom', margin: 0 });
    }
    slide.addText(cat, { x: x + ci * band + 0.04, y: base + 0.1, w: band - 0.08, h: labelH - 0.1, fontSize: fs - 1, color: P.soft, fontFace: FONT_BODY, align: 'center', valign: 'top', margin: 0, fit: 'shrink' });
  });
}

function addShareRows(slide: DeckSlide, ctx: Ctx, chart: ChartSpec, x: number, y: number, w: number, h: number) {
  const { P } = ctx;
  const { rows, total } = shareRows(chart);
  const dec = chartDecimals([...rows.map((r) => r.value), total]);
  // Summan som en stor siffra överst — andelarna som rundade staplar under.
  slide.addText(
    [
      { text: valueLabel(total, dec), options: { fontSize: 40, color: P.ink, fontFace: FONT_HEADING } },
      { text: `  ${chart.unit ? `${chart.unit} ` : ''}totalt`, options: { fontSize: 14, color: P.muted, fontFace: FONT_BODY } }
    ],
    { x, y, w, h: 0.7, margin: 0, valign: 'bottom' }
  );
  const top = y + 1.0;
  const n = Math.max(1, rows.length);
  const rowH = Math.min(0.72, (y + h - top) / n);
  const labelW = Math.min(w * 0.34, 3.6);
  const valueW = 2.4;
  const barW = w - labelW - valueW - 0.3;
  rows.forEach((r, i) => {
    const cy = top + i * rowH + rowH / 2;
    slide.addText(r.label, { x, y: cy - rowH / 2, w: labelW - 0.2, h: rowH, fontSize: 14, color: P.ink, fontFace: FONT_BODY, margin: 0, valign: 'middle', fit: 'shrink' });
    slide.addShape('roundRect', { x: x + labelW, y: cy - 0.07, w: barW, h: 0.14, rectRadius: 0.07, fill: { color: P.rule }, line: { type: 'none' } });
    slide.addShape('roundRect', { x: x + labelW, y: cy - 0.07, w: Math.max(0.14, barW * r.share), h: 0.14, rectRadius: 0.07, fill: { color: P.accent }, line: { type: 'none' } });
    slide.addText(
      [
        { text: valueLabel(r.value, dec, chart.unit), options: { color: P.ink, fontFace: FONT_HEADING } },
        { text: `   ${r.pct} %`, options: { color: P.muted, fontFace: FONT_BODY } }
      ],
      { x: x + w - valueW, y: cy - rowH / 2, w: valueW, h: rowH, fontSize: 14, align: 'right', valign: 'middle', margin: 0 }
    );
  });
}

function addLineChart(slide: DeckSlide, ctx: Ctx, chart: ChartSpec, x: number, y: number, w: number, h: number) {
  const { P } = ctx;
  const ns = chart.series.length;
  const colors = seriesColors(P.accent, ns, P.dark).map(hex);
  if (ns > 1) addLegend(slide, ctx, chart.series.map((s) => s.name), colors, x, y - 0.45, w);
  const fmt = chartNumberFormat(chartDecimals(chart.series.flatMap((s) => s.values)), chart.unit);
  const type = chart.type === 'area' ? 'area' : chart.type === 'bar' ? 'bar' : 'line';
  slide.addChart(type, chart.series.map((s) => ({ name: s.name, labels: chart.categories, values: s.values })), {
    x, y, w, h,
    chartColors: colors,
    chartColorsOpacity: chart.type === 'area' ? 30 : 100,
    barGrouping: chart.stacked ? 'stacked' : 'clustered',
    showLegend: false,
    lineSize: 3, lineDataSymbol: 'none',
    catAxisLabelFontFace: FONT_BODY, catAxisLabelFontSize: 11, catAxisLabelColor: P.soft,
    catAxisLineShow: true, catAxisLineColor: P.rule, catAxisMajorTickMark: 'none',
    valAxisLineShow: false, valAxisMajorTickMark: 'none',
    valAxisLabelFontFace: FONT_BODY, valAxisLabelFontSize: 10, valAxisLabelColor: P.muted, valAxisLabelFormatCode: fmt,
    valGridLine: { style: 'solid', color: P.rule, size: 0.75 }, catGridLine: { style: 'none' }
  });
}

// ── Bildtyper ─────────────────────────────────────────────────────────────

function addSectionSlide(ctx: Ctx, s: SlideSpec) {
  // En "sektion" med punkter (eller rubriken Agenda/Innehåll) är en agenda:
  // den numreras inte och blir inte etikett på bilderna som följer.
  const isAgenda = !!s.bullets?.length || /^(agenda|innehåll|dagordning)\b/i.test(s.heading || '');
  const slide = featureSlide(ctx, 52);
  let label = 'Agenda';
  if (!isAgenda) {
    ctx.sectionNo += 1;
    ctx.section = s.heading || null;
    label = `Del ${String(ctx.sectionNo).padStart(2, '0')}`;
  }
  verticalLabel(slide, label, MX - 0.1, TOP, BOTTOM - TOP, WHITE);
  const x = MX + 0.75;
  const heading = s.heading || '';
  const size = heading.length > 60 ? 38 : 50;
  const lines = estimateLines(heading, 10.2, size, 0.55);
  const hh = (lines * size * 1.08) / 72 + 0.1;
  const listN = Math.min(8, s.bullets?.length ?? 0);
  const blockH = hh + (s.subheading ? 1.0 : 0) + (listN ? 0.4 + listN * 0.46 : 0);
  let y = Math.max(TOP + 0.2, (H - blockH) / 2 - 0.1);
  slide.addText(heading, { x, y, w: 10.2, h: hh, fontSize: size, color: WHITE, fontFace: FONT_HEADING, margin: 0, valign: 'top', lineSpacingMultiple: 1.0 });
  y += hh + 0.25;
  if (s.subheading) {
    slide.addText(s.subheading, { x, y, w: 9.4, h: 0.9, fontSize: 17, color: 'E4E4E7', fontFace: FONT_BODY, margin: 0, valign: 'top', lineSpacingMultiple: 1.15 });
    y += 1.0;
  }
  if (listN && s.bullets) {
    y += 0.15;
    s.bullets.slice(0, 8).forEach((b, i) => {
      slide.addText(
        [
          { text: String(i + 1).padStart(2, '0'), options: { fontSize: 11, color: 'C8C8CC', charSpacing: 2 } },
          { text: `     ${b}`, options: { fontSize: 18, color: WHITE } }
        ],
        { x, y: y + i * 0.46, w: 10, h: 0.42, fontFace: FONT_BODY, margin: 0, valign: 'middle' }
      );
    });
  }
  featureFooter(slide, ctx);
  if (s.notes) slide.addNotes(s.notes);
}

function chartLegendH(chart: ChartSpec): number {
  return chart.series.length > 1 && chart.type !== 'pie' && chart.type !== 'donut' ? 0.45 : 0;
}

/** Tar emot ritanrop utan att rita — för att mäta ett blocks höjd i förväg. */
const DRY_SLIDE = new Proxy({}, { get: () => () => undefined }) as DeckSlide;

const QUOTE_BLOCK_H = 1.35;
const TABLE_HEAD_H = 0.42;
const TABLE_ROW_H = 0.46;

function addQuoteBlock(slide: DeckSlide, ctx: Ctx, q: QuoteSpec, y: number): number {
  const { P } = ctx;
  slide.addText(`“${q.text}”`, { x: MX, y, w: CW, h: 0.8, fontSize: 22, color: P.ink, fontFace: FONT_HEADING, margin: 0, valign: 'top', fit: 'shrink' });
  if (q.attribution) eyebrow(slide, q.attribution, MX, y + 0.88, CW, P.muted, 9);
  return y + QUOTE_BLOCK_H;
}

/**
 * Staplar bildens block i den ordning användaren valt (§ 64.6). Block med
 * given höjd (nyckeltal, punkter, insikt, citat) mäts först; diagram och
 * tabell delar på det som blir över, så ett diagram mitt på bilden lämnar
 * plats åt det som står under.
 */
function addOrderedStack(slide: DeckSlide, ctx: Ctx, s: SlideSpec, order: SlideBlockKey[], top: number) {
  const bullets = s.bullets ?? [];
  const chart = order.includes('chart') ? s.chart : undefined;
  const table = order.includes('table') ? s.table : undefined;
  const heights: Partial<Record<SlideBlockKey, number>> = {};
  if (s.kpis?.length) heights.kpis = addStats(DRY_SLIDE, ctx, s.kpis, MX, 0, CW, 44);
  if (s.callout) heights.callout = addCallout(DRY_SLIDE, ctx, s.callout, MX, 0, CW);
  if (s.quote) heights.quote = QUOTE_BLOCK_H;
  const sum = () => Object.values(heights).reduce((a, b) => a + (b ?? 0), 0);
  const listRoom = Math.max(1, chart || table ? Math.min(2.4, BOTTOM - top - sum() - 2.2) : BOTTOM - top - sum());
  if (bullets.length) heights.bullets = addList(DRY_SLIDE, ctx, bullets, MX, 0, CW, listRoom, false);
  const free = BOTTOM - top - sum();

  const last = order[order.length - 1];
  const tableRoom = chart ? Math.max(1.4, free * 0.45) : free;
  const shown = table ? Math.min(table.rows.length, Math.max(1, Math.floor((tableRoom - 0.75) / TABLE_ROW_H))) : 0;
  const tableH = table ? TABLE_HEAD_H + shown * TABLE_ROW_H + (shown < table.rows.length ? 0.4 : 0) + (last === 'table' ? 0 : 0.3) : 0;
  const chartH = chart ? free - tableH : 0;

  let y = top;
  for (const key of order) {
    if (key === 'kpis' && s.kpis?.length) y = addStats(slide, ctx, s.kpis, MX, y, CW, 44);
    else if (key === 'bullets' && bullets.length) y = addList(slide, ctx, bullets, MX, y, CW, listRoom, false);
    else if (key === 'callout' && s.callout) y = addCallout(slide, ctx, s.callout, MX, y, CW);
    else if (key === 'quote' && s.quote) y = addQuoteBlock(slide, ctx, s.quote, y);
    else if (key === 'chart' && chart) {
      const legend = chartLegendH(chart);
      const h = chartH - legend - (last === 'chart' ? 0 : 0.3);
      if (h > 1.2) {
        addChart(slide, ctx, chart, MX, y + legend, CW, h);
        y += chartH;
      }
    } else if (key === 'table' && table && BOTTOM - y > 0.9) {
      addTable(slide, ctx, table, MX, y, CW, 0.75 + shown * TABLE_ROW_H + 0.01);
      y += tableH;
    }
  }
}

// ── Mallar med fast uppställning (§ 67) ───────────────────────────────────

/**
 * Ett foto synligt genom en form: fotot fyller rutan, och ovanpå läggs en ram
 * i bakgrundens färg med formen som hål. Utan foto ritas formen själv i
 * accentfärgen, så bilden aldrig får en tom ruta.
 */
function addMaskedPhoto(slide: DeckSlide, ctx: Ctx, mask: SlidePhotoMask, x: number, y: number, w: number, h: number) {
  const { P } = ctx;
  const photo = currentPhoto(ctx);
  const bleed = 0.03;
  if (mask === 'logo') {
    // Logotypen som form: en ram i bakgrundens färg med logotypen som hål.
    const key = `${w.toFixed(2)}x${h.toFixed(2)}:${P.bg}`;
    if (!ctx.frames.has(key)) ctx.frames.set(key, ctx.maskLogo ? logoFramePng(ctx.maskLogo, w, h, P.bg) : null);
    const frame = ctx.frames.get(key);
    if (photo) addPhoto(slide, photo, x, y, w, h);
    else slide.addShape('rect', { x, y, w, h, fill: { color: P.accent }, line: { type: 'none' } });
    // Utan logotyp med genomskinlig bakgrund finns ingen form — bilden visas rak.
    if (frame) {
      slide.addImage({ data: dataUri(frame.data, 'image/png'), x: x - bleed, y: y - bleed, w: w + bleed * 2, h: h + bleed * 2, altText: '' });
    }
    return;
  }
  if (!photo) {
    slide.addShape('custGeom', { x, y, w, h, points: deckPoints(maskPath(mask, w, h)), fill: { color: P.accent }, line: { type: 'none' } });
    return;
  }
  addPhoto(slide, photo, x, y, w, h);
  if (mask === 'plain') return;
  slide.addShape('custGeom', {
    x: x - bleed, y: y - bleed, w: w + bleed * 2, h: h + bleed * 2,
    points: deckPoints(framePath(mask, w, h, bleed)),
    fill: { color: P.bg },
    line: { type: 'none' }
  });
}

/** Bolag: namn, en mening, fakta och kort om bolaget — med bolagets bild i vald form. */
function addCompanySlide(ctx: Ctx, s: SlideSpec) {
  const slide = ctx.pptx.addSlide({ masterName: MASTER_CONTENT });
  const box = 5.3;
  const bx = W - MX - box;
  const by = TOP + (BOTTOM - TOP - box) / 2;
  addMaskedPhoto(slide, ctx, slideMask(s), bx, by, box, box);
  const leftW = bx - MX - 0.7;
  let y = addHeader(slide, ctx, s, { x: MX, w: leftW, size: 40 });
  const facts = (s.kpis ?? []).slice(0, COMPANY_MAX_FACTS);
  if (facts.length) {
    y = addStats(slide, ctx, facts, MX, y, leftW, 24, { minFs: 13, perRow: facts.length === 4 ? 2 : Math.min(3, facts.length) });
  }
  const bullets = (s.bullets ?? []).slice(0, COMPANY_MAX_BULLETS);
  if (bullets.length && BOTTOM - y > 0.8) addList(slide, ctx, bullets, MX, y, leftW, BOTTOM - y, false);
  if (s.notes) slide.addNotes(s.notes);
}

/** Bild och text: fotot till vänster (rakt ut i kanten, eller genom en form), texten till höger. */
function addPhotoSlide(ctx: Ctx, s: SlideSpec) {
  const slide = ctx.pptx.addSlide({ masterName: MASTER_CONTENT });
  const mask = slideMask(s);
  let tx: number;
  if (mask === 'plain') {
    addMaskedPhoto(slide, ctx, mask, 0, 0, 5.7, H);
    tx = 6.5;
  } else {
    const box = 5.2;
    addMaskedPhoto(slide, ctx, mask, MX, TOP + (BOTTOM - TOP - box) / 2, box, box);
    tx = MX + box + 0.7;
  }
  const tw = W - MX - tx;
  let y = addHeader(slide, ctx, s, { x: tx, w: tw, size: 34 });
  const bullets = (s.bullets ?? []).slice(0, PHOTO_MAX_BULLETS);
  const calloutH = s.callout ? addCallout(DRY_SLIDE, ctx, s.callout, tx, 0, tw) : 0;
  if (bullets.length) y = addList(slide, ctx, bullets, tx, y, tw, Math.max(1, BOTTOM - y - calloutH), false);
  if (s.callout && BOTTOM - y > 0.6) addCallout(slide, ctx, s.callout, tx, y, tw);
  if (s.notes) slide.addNotes(s.notes);
}

/** Budskap: en mening på accentfärgad yta (eller valt foto) med logotypen som mönster. */
function addStatementSlide(ctx: Ctx, s: SlideSpec) {
  const slide = ctx.pptx.addSlide({ masterName: MASTER_FEATURE });
  const photo = currentPhoto(ctx);
  if (photo) {
    addPhoto(slide, photo, 0, 0, W, H);
    addShade(slide, 0, 0, W, H, 45);
  } else {
    slide.addShape('rect', { x: 0, y: 0, w: W, h: H, fill: { color: ctx.accentBase }, line: { type: 'none' } });
  }
  // Mönstret: logotypen stor och svag, delvis utanför kanten. Utan logotyp inget mönster.
  const mark = ctx.logoDark;
  if (mark) {
    const box = statementPatternBox(mark.width / mark.height);
    slide.addImage({ data: mark.data, x: box.x, y: box.y, w: box.w, h: box.h, transparency: 88, altText: '' });
  }
  const label = ctx.section || ctx.eyebrow;
  if (label) eyebrow(slide, label, MX, TOP, 9, WHITE);
  const heading = s.heading || '';
  const size2 = statementPt(heading);
  const tw = 9.4;
  const lines = estimateLines(heading, tw, size2, 0.55);
  const th = Math.min(4.6, (lines * size2 * 1.1) / 72 + 0.1);
  const subH = s.subheading ? 1.0 : 0;
  const y = Math.max(1.5, (H - th - subH) / 2 - 0.1);
  slide.addText(heading, { x: MX, y, w: tw, h: th, fontSize: size2, color: WHITE, fontFace: FONT_HEADING, margin: 0, valign: 'top', lineSpacingMultiple: 1.0, fit: 'shrink' });
  if (s.subheading) {
    slide.addText(s.subheading, { x: MX, y: y + th + 0.3, w: 8.4, h: 0.9, fontSize: 18, color: WHITE, fontFace: FONT_BODY, margin: 0, valign: 'top', lineSpacingMultiple: 1.15 });
  }
  featureFooter(slide, ctx);
  if (s.notes) slide.addNotes(s.notes);
}

/** Tidslinje: stegen i kolumner längs en tunn linje, varje steg märkt med accentfärgen. */
function addTimelineSlide(ctx: Ctx, s: SlideSpec) {
  const { P } = ctx;
  const slide = ctx.pptx.addSlide({ masterName: MASTER_CONTENT });
  const top = addHeader(slide, ctx, s, { x: MX, w: CW * 0.8, size: 32 });
  const steps = (s.bullets ?? []).slice(0, TIMELINE_MAX_STEPS).map(splitStep);
  const n = Math.max(1, steps.length);
  const gap = 0.4;
  const colW = (CW - gap * (n - 1)) / n;
  const titleFs = n <= 3 ? 24 : n <= 4 ? 20 : 17;
  const bodyFs = n <= 4 ? 14 : 12.5;
  const y0 = Math.max(top + 0.3, 3.1);
  const lineY = y0 + 0.55;
  slide.addShape('line', { x: MX, y: lineY, w: CW, h: 0, line: { color: P.rule, width: 0.75 } });
  steps.forEach((step, i) => {
    const x = MX + i * (colW + gap);
    eyebrow(slide, String(i + 1).padStart(2, '0'), x, y0, colW, P.muted, 11);
    slide.addShape('roundRect', { x, y: lineY - 0.035, w: Math.min(colW, 0.9), h: 0.07, rectRadius: 0.035, fill: { color: P.accent }, line: { type: 'none' } });
    const titleLines = Math.min(3, estimateLines(step.title, colW, titleFs, 0.55));
    const th = (titleLines * titleFs * 1.14) / 72 + 0.08;
    const ty = lineY + 0.4;
    slide.addText(step.title, { x, y: ty, w: colW, h: th, fontSize: titleFs, color: P.ink, fontFace: FONT_HEADING, margin: 0, valign: 'top', lineSpacingMultiple: 1.0, fit: 'shrink' });
    if (step.body) {
      const by = ty + th + 0.15;
      slide.addText(step.body, { x, y: by, w: colW, h: Math.max(0.4, BOTTOM - by), fontSize: bodyFs, color: P.soft, fontFace: FONT_BODY, margin: 0, valign: 'top', lineSpacingMultiple: 1.12, fit: 'shrink' });
    }
  });
  if (s.notes) slide.addNotes(s.notes);
}

function addTemplateSlide(ctx: Ctx, s: SlideSpec) {
  if (s.layout === 'company') return addCompanySlide(ctx, s);
  if (s.layout === 'photo') return addPhotoSlide(ctx, s);
  if (s.layout === 'statement') return addStatementSlide(ctx, s);
  return addTimelineSlide(ctx, s);
}

function addContentSlide(ctx: Ctx, s: SlideSpec) {
  if (s.layout === 'section' || s.layout === 'title') return addSectionSlide(ctx, s);
  if (isTemplateLayout(s.layout)) return addTemplateSlide(ctx, s);
  if (s.quote && !s.bullets?.length && !s.kpis?.length && !s.chart && !s.table && !s.callout) return addQuoteSlide(ctx, s, s.quote);

  const slide = ctx.pptx.addSlide({ masterName: MASTER_CONTENT });
  const bullets = s.bullets ?? [];
  const hasChart = !!s.chart;
  const hasTable = !!(s.table && s.table.columns.length > 0);
  const hasKpis = !!(s.kpis && s.kpis.length);

  // 1) Text: rubrik till vänster, numrerad lista till höger.
  if (bullets.length && bullets.length <= 6 && !hasChart && !hasTable && !hasKpis && !s.quote) {
    const leftW = 4.6;
    let ly = addHeader(slide, ctx, s, { x: MX, w: leftW, size: 34 });
    if (s.callout) ly = addCallout(slide, ctx, s.callout, MX, ly, leftW);
    const lx = MX + leftW + 0.8;
    addList(slide, ctx, bullets, lx, TOP + 0.5, W - MX - lx, BOTTOM - TOP - 0.6, true);
    if (s.notes) slide.addNotes(s.notes);
    return;
  }

  // 2) Diagram + punkter: insikterna till vänster, diagrammet till höger —
  //    eller tvärtom när användaren dragit diagrammet före punkterna (§ 64.6).
  const order = slideBlocks(s);
  if (hasChart && bullets.length && !hasTable && !hasKpis && s.chart) {
    const y = addHeader(slide, ctx, s, { x: MX, w: CW, size: 32 });
    const textW = 4.2;
    const gap = 0.7;
    const chartW = CW - textW - gap;
    const chartFirst = order.indexOf('chart') < order.indexOf('bullets');
    const tx = chartFirst ? MX + chartW + gap : MX;
    const cx = chartFirst ? MX : MX + textW + gap;
    const calloutFirst = !!s.callout && order.indexOf('callout') < order.indexOf('bullets');
    let ty = y;
    if (calloutFirst && s.callout) ty = addCallout(slide, ctx, s.callout, tx, ty, textW);
    const ly = addList(slide, ctx, bullets, tx, ty, textW, BOTTOM - ty, false);
    if (!calloutFirst && s.callout) addCallout(slide, ctx, s.callout, tx, ly + 0.1, textW);
    const legend = chartLegendH(s.chart);
    addChart(slide, ctx, s.chart, cx, y + legend, chartW, BOTTOM - y - legend);
    if (s.notes) slide.addNotes(s.notes);
    return;
  }

  // 3) Allt annat staplas under rubriken i full bredd.
  let y = addHeader(slide, ctx, s, { x: MX, w: CW * 0.8, size: 32 });
  // Egen blockordning (§ 64.6), eller diagram OCH tabell på samma bild: höjden
  // fördelas i förväg så att varje block får plats i den ordning det står.
  const standard = SLIDE_BLOCK_ORDER.filter((k) => order.includes(k));
  if (order.join() !== standard.join() || (hasChart && hasTable)) {
    addOrderedStack(slide, ctx, s, order, y);
    if (s.notes) slide.addNotes(s.notes);
    return;
  }
  if (hasKpis && s.kpis) {
    const alone = !bullets.length && !hasChart && !hasTable && !s.callout && !s.quote;
    if (alone) {
      const rowsN = s.kpis.length <= 4 ? 1 : 2;
      const est = rowsN * 2.0;
      y = addStats(slide, ctx, s.kpis, MX, Math.max(y, y + (BOTTOM - y - est) / 2 - 0.1), CW, rowsN === 1 ? 72 : 52);
    } else {
      y = addStats(slide, ctx, s.kpis, MX, y, CW, 44);
    }
  }
  if (bullets.length) {
    const room = hasChart || hasTable ? Math.min(2.4, BOTTOM - y - 2.2) : BOTTOM - y;
    y = addList(slide, ctx, bullets, MX, y, CW, Math.max(1, room), false);
  }
  if (s.callout) y = addCallout(slide, ctx, s.callout, MX, y, CW);
  if (s.quote) y = addQuoteBlock(slide, ctx, s.quote, y);
  if (hasChart && s.chart) {
    const legend = chartLegendH(s.chart);
    if (BOTTOM - y - legend > 1.2) addChart(slide, ctx, s.chart, MX, y + legend, CW, BOTTOM - y - legend);
    y = BOTTOM;
  }
  if (hasTable && s.table && BOTTOM - y > 0.9) addTable(slide, ctx, s.table, MX, y, CW, BOTTOM - y);
  if (s.notes) slide.addNotes(s.notes);
}

// ── Omslag och avslut ─────────────────────────────────────────────────────

function addCover(ctx: Ctx, spec: DocumentSpec) {
  const slide = featureSlide(ctx, 48);
  wordmark(slide, ctx.logoDark, MX, TOP, 0.3);
  if (ctx.eyebrow) verticalLabel(slide, ctx.eyebrow, W - MX - 0.3, TOP, 4.4, WHITE);
  const size = spec.title.length > 70 ? 40 : spec.title.length > 40 ? 50 : 60;
  const lines = estimateLines(spec.title, 10.2, size, 0.55);
  const th = (lines * size * 1.04) / 72 + 0.1;
  const subH = spec.subtitle ? 0.85 : 0;
  const ty = Math.max(1.8, 5.85 - subH - th);
  slide.addText(spec.title, { x: MX, y: ty, w: 10.2, h: th, fontSize: size, color: WHITE, fontFace: FONT_HEADING, margin: 0, valign: 'top', lineSpacingMultiple: 0.98 });
  if (spec.subtitle) {
    slide.addText(spec.subtitle, { x: MX, y: ty + th + 0.2, w: 9.6, h: 0.65, fontSize: 18, color: 'E4E4E7', fontFace: FONT_BODY, margin: 0, valign: 'top' });
  }
  // Datum i en tunn kontur-pill, som knapparna i Movexums inlägg.
  const pillText = ctx.date.toUpperCase();
  const pw = pillText.length * 0.1 + 0.7;
  slide.addShape('roundRect', { x: MX, y: 6.42, w: pw, h: 0.38, rectRadius: 0.19, line: { color: WHITE, width: 0.75 } });
  slide.addText(pillText, { x: MX, y: 6.42, w: pw, h: 0.38, fontSize: 9, color: WHITE, fontFace: FONT_BODY, charSpacing: 4, align: 'center', valign: 'middle', margin: 0 });
  slide.addText(AI_DISCLAIMER, { x: W - MX - 6, y: FOOT_Y, w: 6, h: 0.26, fontSize: 8, color: 'C8C8CC', fontFace: FONT_BODY, margin: 0, align: 'right', valign: 'middle' });
}

function addClosing(ctx: Ctx) {
  const slide = featureSlide(ctx, 55);
  // Avslutet bär bara logotypen, mitt på bilden.
  const h = 0.62;
  wordmark(slide, ctx.logoDark, W / 2, (H - h) / 2, h, true);
}

/** Bildens mått i tum (16:9) — delas med PDF-ritaren. */
export const DECK_SIZE_IN = { w: W, h: H } as const;

/**
 * Ritar hela presentationen — omslag, bilderna och avslut — på `backend`.
 * Samma anrop ger PowerPoint-filen (pptxgenjs) och PDF-exporten.
 */
export function buildDeck(backend: DeckBackend, spec: DocumentSpec, logos: DocumentLogos): void {
  const dark = spec.theme === 'dark';
  // EN accent per presentation: dokumentets accent (ljus variant på svart).
  const accent = hex(dark ? accentOnDark(spec.accent) : accentTheme(spec.accent).base);
  const ctx: Ctx = {
    pptx: backend,
    P: palette(dark, accent),
    logoLight: deckLogo(logos.light),
    logoDark: deckLogo(logos.dark),
    maskLogo: logos.light ?? logos.dark ?? null,
    frames: new Map(),
    photos: spec.photos ?? [],
    bank: spec.photoBank ?? {},
    plan: photoPlan(spec),
    at: 0,
    accentBase: hex(accentTheme(spec.accent).base),
    date: new Date().toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' }),
    eyebrow: (spec.eyebrow || '').trim(),
    section: null,
    sectionNo: 0
  };
  defineMasters(ctx);
  addCover(ctx, spec);
  const slides = spec.slides || [];
  slides.forEach((s, i) => {
    ctx.at = i + 1;
    addContentSlide(ctx, s);
  });
  ctx.at = slides.length + 1;
  addClosing(ctx);
}

export async function renderPptx(spec: DocumentSpec): Promise<Buffer> {
  const logos = await resolveLogos(spec);
  const pptx = new pptxgen();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = spec.author || 'Movexum';
  pptx.company = 'Movexum';
  pptx.title = spec.title;
  pptx.theme = { headFontFace: FONT_HEADING, bodyFontFace: FONT_BODY };

  buildDeck(pptx, spec, logos);

  const out = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}
