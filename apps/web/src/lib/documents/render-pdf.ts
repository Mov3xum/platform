import { PDFDocument, StandardFonts, LineCapStyle, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { DocumentLogo, DocumentSpec, SectionSpec, TableSpec, ChartSpec, KpiSpec, CalloutSpec, QuoteSpec, LetterSpec } from './types';
import {
  BRAND,
  rgb01,
  generatedFooter,
  accentTheme,
  trendColor,
  tint,
  roundedRectPath,
  type AccentTheme,
  letterDate,
  LOGO_RATIO,
  AI_DISCLAIMER
} from './brand';
import { loadPdfFonts, resolveLogos } from './assets';
import { splitKpiValue, formatChartValue, fitLogo } from './deck-layout';
import { paperCoverPhoto } from './doc-layout';
import { seriesColors, shareRows, chartDecimals } from './chart-design';

// PDF-renderare (pdf-lib, ren JS — ingen headless browser). Egen layout-motor
// med 2026-designspråk: omslag med accent-panel + geometriska former, rundade
// kort med mjuka skuggor, KPI-/stat-kort, callout-rutor, pull-quotes, nativa
// vektordiagram (bar/hbar/line/area/pie/donut) och zebra-tabeller i en kort-
// container. Allt deterministiskt.
//
// Typsnitt: Sora (rubriker) + Nunito Sans (brödtext) bäddas in från .ttf/.otf
// i public/fonts om de finns (via fontkit) — annars Helvetica-fallback.

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 54;
const INK = rgb01(BRAND.ink);
const INK_SOFT = rgb01(BRAND.inkSoft);
const MUTED = rgb01(BRAND.muted);
const BORDER = rgb01(BRAND.border);
const HAIRLINE = rgb01(BRAND.hairline);
const WHITE = rgb(1, 1, 1);
/** Mjukt rundad, diskret yta för insikter (ingen kant, ingen skugga). */
const PANEL = rgb01('#f4f4f5');

type RGB = { r: number; g: number; b: number };
const col = (c: RGB) => rgb(c.r, c.g, c.b);

function winAnsi(s: string): string {
  return String(s ?? '')
    .replace(/[—–]/g, '-')
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/\t/g, '  ')
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, '');
}

interface Ctx {
  pdf: PDFDocument;
  page: PDFPage;
  body: PDFFont;
  bold: PDFFont;
  heading: PDFFont;
  unicode: boolean;
  accent: AccentTheme;
  /** Logotypen för ljus resp. mörk yta — null om ingen bild finns. */
  logoLight: PdfLogo | null;
  logoDark: PdfLogo | null;
  /** Dokumentets titel — löpande rubrik i sidhuvudet. */
  runningTitle: string;
  y: number;
  width: number;
  height: number;
}

export interface PdfLogo {
  img: PDFImage;
  width: number;
  height: number;
}

/** Bäddar in en logotyp (PNG/JPEG). null om bilden inte kan läsas. */
export async function embedPdfLogo(pdf: PDFDocument, logo: DocumentLogo | undefined | null): Promise<PdfLogo | null> {
  if (!logo) return null;
  try {
    const img = logo.type === 'png' ? await pdf.embedPng(logo.data) : await pdf.embedJpg(logo.data);
    return { img, width: logo.width, height: logo.height };
  } catch {
    return null;
  }
}

/**
 * Ritar logotypen på en plats med höjden `h` vars underkant är `y`. Saknas
 * logotypen ritas ingenting — den skrivs aldrig ut som text.
 */
export function drawPdfLogo(page: PDFPage, logo: PdfLogo | null, x: number, y: number, h: number) {
  if (!logo) return;
  const box = fitLogo(logo, h, LOGO_RATIO);
  page.drawImage(logo.img, { x, y: y + box.dy, width: box.w, height: box.h });
}

function clean(ctx: Ctx, s: string): string {
  const str = String(s ?? '').replace(/\t/g, '  ');
  return ctx.unicode ? str.replace(/[\u200B-\u200D\uFEFF]/g, "") : winAnsi(str);
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
        out.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out.length ? out : [''];
}

// ── Geometri-primitiver ───────────────────────────────────────────────────
function card(
  page: PDFPage,
  x: number,
  topY: number,
  w: number,
  h: number,
  r: number,
  opts: { fill?: RGB; border?: RGB; borderW?: number; fillOpacity?: number } = {}
) {
  page.drawSvgPath(roundedRectPath(w, h, r), {
    x,
    y: topY,
    color: opts.fill ? col(opts.fill) : undefined,
    opacity: opts.fillOpacity,
    borderColor: opts.border ? col(opts.border) : undefined,
    borderWidth: opts.borderW ?? (opts.border ? 1 : 0)
  });
}

function fitCell(ctx: Ctx, font: PDFFont, text: string, size: number, maxW: number): string {
  let shown = clean(ctx, text);
  if (font.widthOfTextAtSize(shown, size) <= maxW) return shown;
  while (shown && font.widthOfTextAtSize(`${shown}…`, size) > maxW) shown = shown.slice(0, -1);
  return shown ? `${shown}…` : '';
}

/** Versaler med spärrning (pdf-lib saknar teckenavstånd — tecken för tecken). */
function drawSpaced(ctx: Ctx, page: PDFPage, text: string, x: number, y: number, size: number, color: RGB, spacing = size * 0.22): number {
  let cx = x;
  for (const ch of clean(ctx, text.toUpperCase())) {
    page.drawText(ch, { x: cx, y, size, font: ctx.body, color: col(color) });
    cx += ctx.body.widthOfTextAtSize(ch, size) + spacing;
  }
  return cx - x;
}

function spacedWidth(ctx: Ctx, text: string, size: number, spacing = size * 0.22): number {
  let w = 0;
  for (const ch of clean(ctx, text.toUpperCase())) w += ctx.body.widthOfTextAtSize(ch, size) + spacing;
  return w;
}

function drawWordmark(ctx: Ctx, page: PDFPage, x: number, y: number, h: number, dark: boolean) {
  drawPdfLogo(page, dark ? ctx.logoDark : ctx.logoLight, x, y, h);
}

function drawHeader(ctx: Ctx, page: PDFPage) {
  // Sidhuvud: wordmark till vänster, dokumentets titel till höger, hårlinje.
  drawWordmark(ctx, page, MARGIN, ctx.height - 34, 10, false);
  let t = ctx.runningTitle;
  while (t.length > 4 && spacedWidth(ctx, t, 6.5) > ctx.width * 0.6) t = t.slice(0, -2);
  if (t !== ctx.runningTitle) t = `${t.trimEnd()}…`;
  drawSpaced(ctx, page, t, A4[0] - MARGIN - spacedWidth(ctx, t, 6.5), ctx.height - 32, 6.5, MUTED);
  page.drawLine({ start: { x: MARGIN, y: ctx.height - 42 }, end: { x: A4[0] - MARGIN, y: ctx.height - 42 }, thickness: 0.5, color: col(BORDER) });
}

function newPage(ctx: Ctx) {
  ctx.page = ctx.pdf.addPage(A4);
  drawHeader(ctx, ctx.page);
  ctx.y = ctx.height - 66;
}

function ensure(ctx: Ctx, needed: number) {
  if (ctx.y - needed < MARGIN + 26) newPage(ctx);
}

function drawLines(
  ctx: Ctx,
  text: string,
  opts: { size: number; font?: 'body' | 'bold' | 'heading'; color?: RGB; indent?: number; gap?: number; lh?: number }
) {
  const font = opts.font === 'heading' ? ctx.heading : opts.font === 'bold' ? ctx.bold : ctx.body;
  const color = opts.color ?? INK;
  const indent = opts.indent ?? 0;
  const lineH = opts.size * (opts.lh ?? 1.5);
  const lines = wrap(clean(ctx, text), font, opts.size, ctx.width - indent);
  for (const ln of lines) {
    ensure(ctx, lineH);
    ctx.page.drawText(ln, { x: MARGIN + indent, y: ctx.y - opts.size, size: opts.size, font, color: col(color) });
    ctx.y -= lineH;
  }
  if (opts.gap) ctx.y -= opts.gap;
}

// ── Nyckeltal: stora siffror i kolumner med hårlinjer (inga kort) ───────
function drawKpis(ctx: Ctx, kpis: KpiSpec[]) {
  const perRow = kpis.length <= 4 ? kpis.length : Math.ceil(kpis.length / 2);
  if (perRow === 0) return;
  const colW = ctx.width / perRow;
  const pad = 12;
  const primary = col(INK);
  const parts = kpis.map((k) => splitKpiValue(k.value));
  // Samma siffergrad i hela gruppen: den bredaste siffran bestämmer.
  let size = 34;
  const widthAt = (sz: number, i: number) =>
    ctx.heading.widthOfTextAtSize(clean(ctx, parts[i].number), sz) +
    (parts[i].suffix ? ctx.heading.widthOfTextAtSize(clean(ctx, ` ${parts[i].suffix}`), sz * 0.5) : 0);
  while (size > 15 && kpis.some((_, i) => widthAt(size, i) > colW - pad * 2)) size -= 1;
  for (let r = 0; r < kpis.length; r += perRow) {
    const row = kpis.slice(r, r + perRow);
    const capLines = row.map((k) => (k.caption || k.delta ? wrap(clean(ctx, [k.delta, k.caption].filter(Boolean).join('  ')), ctx.body, 8.5, colW - pad * 2).slice(0, 2) : []));
    const labelLines = row.map((k) => wrap(clean(ctx, k.label.toUpperCase()), ctx.bold, 8.6, colW - pad * 2).slice(0, 2));
    const labH = Math.max(...labelLines.map((l) => l.length)) * 10;
    const capH = Math.max(0, ...capLines.map((l) => l.length)) * 12;
    const h = 14 + labH + size + 8 + capH + 6;
    ensure(ctx, h + 10);
    const top = ctx.y;
    row.forEach((k, i) => {
      const x0 = MARGIN + i * colW;
      const tx = i === 0 ? x0 : x0 + pad;
      if (i > 0) ctx.page.drawLine({ start: { x: x0, y: top }, end: { x: x0, y: top - h }, thickness: 0.5, color: col(BORDER) });
      let yy = top - 6;
      for (const ln of labelLines[i]) {
        drawSpaced(ctx, ctx.page, ln, tx, yy - 7, 6.5, MUTED);
        yy -= 10;
      }
      yy -= size + 2;
      const p = parts[r + i];
      const num = clean(ctx, p.number);
      ctx.page.drawText(num, { x: tx, y: yy, size, font: ctx.heading, color: primary });
      if (p.suffix) {
        ctx.page.drawText(clean(ctx, ` ${p.suffix}`), { x: tx + ctx.heading.widthOfTextAtSize(num, size), y: yy, size: size * 0.5, font: ctx.heading, color: primary });
      }
      yy -= 14;
      capLines[i].forEach((ln, li) => {
        // Förändringen (delta) i trendfärg, bildtexten dämpad.
        const isDelta = li === 0 && !!k.delta;
        if (isDelta) {
          const d = clean(ctx, k.delta || '');
          ctx.page.drawText(d, { x: tx, y: yy, size: 8.5, font: ctx.bold, color: col(k.trend === 'down' ? rgb01(trendColor('down')) : rgb01(ctx.accent.base)) });
          const rest = ln.slice(d.length).trimStart();
          if (rest) ctx.page.drawText(rest, { x: tx + ctx.bold.widthOfTextAtSize(d, 8.5) + 5, y: yy, size: 8.5, font: ctx.body, color: col(INK_SOFT) });
        } else {
          ctx.page.drawText(ln, { x: tx, y: yy, size: 8.5, font: ctx.body, color: col(INK_SOFT) });
        }
        yy -= 12;
      });
    });
    ctx.y = top - h - 14;
  }
}

// ── Callout-ruta ──────────────────────────────────────────────────────────
function drawCallout(ctx: Ctx, c: CalloutSpec) {
  const pad = 14;
  const innerW = ctx.width - pad * 2 - 6;
  const titleLines = c.title ? wrap(clean(ctx, c.title), ctx.bold, 11, innerW) : [];
  const bodyLines = wrap(clean(ctx, c.body), ctx.body, 10.5, innerW);
  const h = pad * 2 + titleLines.length * 16 + bodyLines.length * 15 + (titleLines.length ? 3 : 0);
  ensure(ctx, h + 12);
  const top = ctx.y;
  card(ctx.page, MARGIN, top, ctx.width, h, 10, { fill: PANEL });

  let yy = top - pad;
  const textX = MARGIN + pad + 4;
  for (const ln of titleLines) {
    drawSpaced(ctx, ctx.page, ln, textX, yy - 9, 7, MUTED);
    yy -= 16;
  }
  if (titleLines.length) yy -= 3;
  for (const ln of bodyLines) {
    ctx.page.drawText(ln, { x: textX, y: yy - 10.5, size: 10.5, font: ctx.body, color: col(INK) });
    yy -= 15;
  }
  ctx.y = top - h - 12;
}

// ── Citat: stor text i Sora, attribution i spärrade versaler ───────────────
function drawQuote(ctx: Ctx, q: QuoteSpec) {
  const lines = wrap(clean(ctx, `“${q.text}”`), ctx.heading, 17, ctx.width - 20);
  const h = 8 + lines.length * 24 + (q.attribution ? 22 : 0);
  ensure(ctx, h + 14);
  const top = ctx.y;
  let yy = top - 4;
  for (const ln of lines) {
    ctx.page.drawText(ln, { x: MARGIN, y: yy - 17, size: 17, font: ctx.heading, color: col(INK) });
    yy -= 24;
  }
  if (q.attribution) {
    ctx.page.drawLine({ start: { x: MARGIN, y: yy - 6 }, end: { x: MARGIN + 18, y: yy - 6 }, thickness: 0.75, color: col(INK) });
    drawSpaced(ctx, ctx.page, q.attribution, MARGIN + 26, yy - 9, 6.5, MUTED);
  }
  ctx.y = top - h - 14;
}

// ── Tabell (kort-container, rundad header, zebra) ─────────────────────────
function drawTable(ctx: Ctx, table: TableSpec) {
  const cols = table.columns.length || (table.rows[0]?.length ?? 0);
  if (cols === 0) return;
  const colW = ctx.width / cols;
  const rowH = 24;
  const headH = 26;
  const size = 9;
  const pad = 8;
  const emphCol = table.emphasizeLastColumn ? cols - 1 : -1;
  // Max för data-bar.
  let maxVal = 0;
  if (emphCol >= 0) {
    for (const r of table.rows) {
      const v = Number(r[emphCol]);
      if (Number.isFinite(v)) maxVal = Math.max(maxVal, Math.abs(v));
    }
  }

  ensure(ctx, headH + rowH);
  const top = ctx.y;
  // Rubrikrad: versaler i dämpad ton över en kraftig linje (inga fyllda block).
  table.columns.forEach((c, i) => {
    drawSpaced(ctx, ctx.page, fitCell(ctx, ctx.bold, String(c), 6.5, (colW - pad * 2) * 0.75), MARGIN + i * colW + (i === 0 ? 0 : pad), top - headH + 9, 6.5, MUTED);
  });
  ctx.page.drawLine({ start: { x: MARGIN, y: top - headH + 2 }, end: { x: MARGIN + ctx.width, y: top - headH + 2 }, thickness: 1.2, color: col(INK) });
  ctx.y = top - headH;

  table.rows.forEach((r, ri) => {
    ensure(ctx, rowH);
    const ry = ctx.y;
    r.slice(0, cols).forEach((cell, i) => {
      const cx = MARGIN + i * colW + (i === 0 ? 0 : pad);
      const raw = typeof cell === 'number' ? formatChartValue(cell, Number.isInteger(cell) ? 0 : 1) : String(cell);
      const emph = i === emphCol;
      const font = emph || i === 0 ? ctx.bold : ctx.body;
      const shown = fitCell(ctx, font, raw, size, colW - pad * 2);
      ctx.page.drawText(shown, { x: cx, y: ry - rowH + 8, size, font, color: col(emph ? rgb01(ctx.accent.base) : INK) });
      if (emph && maxVal > 0 && Number.isFinite(Number(cell))) {
        // Data-bar EFTER värdet — aldrig under texten.
        const tw = font.widthOfTextAtSize(shown, size) + 6;
        const room = colW - pad * 2 - tw;
        if (room > 12) {
          const barW = room * Math.min(1, Math.abs(Number(cell)) / maxVal);
          ctx.page.drawSvgPath(roundedRectPath(Math.max(2, barW), 4, 2), {
            x: cx + tw,
            y: ry - rowH + 13,
            color: col(rgb01(tint(ctx.accent.base, 0.55)))
          });
        }
      }
    });
    // Radlinje.
    ctx.page.drawLine({
      start: { x: MARGIN, y: ry - rowH },
      end: { x: MARGIN + ctx.width, y: ry - rowH },
      thickness: 0.5,
      color: col(BORDER)
    });
    ctx.y -= rowH;
  });
  ctx.y -= 14;
}

// ── Nativa vektordiagram ──────────────────────────────────────────────────
function drawChart(ctx: Ctx, chart: ChartSpec) {
  const plotH = 196;
  const titleH = chart.title ? 22 : 0;
  const isPie = chart.type === 'pie' || chart.type === 'donut';
  const legendH = chart.series.length > 1 && !isPie ? 22 : 0;
  const cardH = 6 + titleH + plotH + legendH + 6;
  ensure(ctx, cardH + 14);
  const top = ctx.y;

  // Inget kort: rubrik som liten etikett, diagrammet direkt på papperet.
  let innerTop = top - 4;
  if (chart.title) {
    ctx.page.drawText(fitCell(ctx, ctx.bold, chart.title, 9.5, ctx.width), {
      x: MARGIN,
      y: innerTop - 10,
      size: 9.5,
      font: ctx.bold,
      color: col(INK_SOFT)
    });
    innerTop -= titleH;
  }

  const px = MARGIN;
  const pw = ctx.width;
  const pyTop = innerTop;
  const pyBot = pyTop - plotH;

  if (chart.type === 'pie' || chart.type === 'donut') {
    drawShares(ctx, chart, px, pyTop, pw, plotH);
  } else if (chart.type === 'line' || chart.type === 'area') {
    drawLineChart(ctx, chart, px, pyTop, pw, plotH);
  } else {
    drawBarChart(ctx, chart, px, pyTop, pw, plotH);
  }

  // Förklaring (cirkeldiagram har sin egen bredvid diagrammet).
  if (legendH > 0) drawLegend(ctx, chart.series.map((s) => s.name), px, pyBot - 4, pw);

  ctx.y = top - cardH - 14;
}

/** Seriefärg: första serien i dokumentets accent, sedan Movexums palett. */
function seriesColor(ctx: Ctx, i: number): RGB {
  // Svart, vitt och EN accent: första serien i accenten, sedan gråskala.
  return rgb01(seriesColors(ctx.accent.base, i + 1)[i]);
}

function unitSuffix(chart: ChartSpec): string {
  return chart.unit ? ` ${chart.unit}` : '';
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

function fmtAxis(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toFixed(a % 1_000_000 ? 1 : 0)}M`;
  if (a >= 1_000) return `${(v / 1_000).toFixed(a % 1_000 ? 1 : 0)}k`;
  return String(Math.round(v));
}

function drawBarChart(ctx: Ctx, chart: ChartSpec, x: number, top: number, w: number, h: number) {
  const horizontal = chart.type === 'hbar';
  const cats = chart.categories;
  const series = chart.series;
  let max = 0;
  for (const s of series) for (const v of s.values) max = Math.max(max, Math.abs(v));
  max = niceMax(max);
  const axisGap = 30;

  const decimals = series.some((s) => s.values.some((v) => !Number.isInteger(v))) ? 1 : 0;
  const valueText = (v: number) => clean(ctx, formatChartValue(v, decimals) + unitSuffix(chart));
  if (horizontal) {
    const labelW = Math.min(w * 0.34, Math.max(40, ...cats.map((c) => ctx.body.widthOfTextAtSize(clean(ctx, c), 9))) + 8);
    const plotX = x + labelW;
    const valW = Math.max(...(series[0]?.values ?? [0]).map((v) => ctx.bold.widthOfTextAtSize(valueText(v), 8.5))) + 8;
    const plotW = w - labelW - valW;
    const bandH = (h - 4) / Math.max(1, cats.length);
    let rawMax = 0;
    for (const v of series[0]?.values ?? []) rawMax = Math.max(rawMax, Math.abs(v));
    cats.forEach((cat, ci) => {
      const cy = top - ci * bandH - bandH / 2;
      ctx.page.drawText(fitCell(ctx, ctx.body, cat, 9, labelW - 8), { x, y: cy - 3, size: 9, font: ctx.body, color: col(INK_SOFT) });
      const val = series[0]?.values[ci] ?? 0;
      const barW = rawMax > 0 ? (Math.abs(val) / rawMax) * plotW : 0;
      const bh = Math.min(10, bandH * 0.45);
      ctx.page.drawSvgPath(roundedRectPath(Math.max(bh, barW), bh, bh / 2), { x: plotX, y: cy + bh / 2, color: col(seriesColor(ctx, 0)) });
      ctx.page.drawText(valueText(val), { x: plotX + barW + 5, y: cy - 3, size: 8.5, font: ctx.bold, color: col(INK) });
    });
    return;
  }

  // Vertikal: gridlines + grupperade staplar.
  const plotBottom = top - h + 16;
  const plotTop = top;
  const plotH = plotTop - plotBottom;
  for (let g = 0; g <= 4; g++) {
    const gy = plotBottom + (plotH * g) / 4;
    ctx.page.drawLine({ start: { x: x + axisGap, y: gy }, end: { x: x + w, y: gy }, thickness: 0.5, color: col(HAIRLINE) });
    ctx.page.drawText(fmtAxis((max * g) / 4), { x, y: gy - 3, size: 7.5, font: ctx.body, color: col(MUTED) });
  }
  const bandW = (w - axisGap) / Math.max(1, cats.length);
  const ns = series.length;
  const groupW = bandW * 0.7;
  const barW = groupW / ns;
  cats.forEach((cat, ci) => {
    const bx = x + axisGap + ci * bandW + (bandW - groupW) / 2;
    series.forEach((s, si) => {
      const val = Math.abs(s.values[ci] ?? 0);
      const bh = (val / max) * plotH;
      ctx.page.drawSvgPath(roundedRectPath(Math.max(2, barW - 3), Math.max(1, bh), Math.min(5, (barW - 3) / 2, bh / 2)), {
        x: bx + si * barW,
        y: plotBottom + bh,
        color: col(seriesColor(ctx, si))
      });
      if (ns === 1 && cats.length <= 12) {
        const t = valueText(s.values[ci] ?? 0);
        const tw = ctx.bold.widthOfTextAtSize(t, 8);
        ctx.page.drawText(t, { x: bx + (barW - 3) / 2 - tw / 2, y: plotBottom + bh + 4, size: 8, font: ctx.bold, color: col(INK) });
      }
    });
    ctx.page.drawText(fitCell(ctx, ctx.body, cat, 8, bandW - 2), {
      x: x + axisGap + ci * bandW + 2,
      y: plotBottom - 12,
      size: 8,
      font: ctx.body,
      color: col(MUTED)
    });
  });
}

function drawLineChart(ctx: Ctx, chart: ChartSpec, x: number, top: number, w: number, h: number) {
  const cats = chart.categories;
  const series = chart.series;
  let max = 0;
  for (const s of series) for (const v of s.values) max = Math.max(max, Math.abs(v));
  max = niceMax(max);
  const axisGap = 30;
  const plotBottom = top - h + 16;
  const plotTop = top;
  const plotH = plotTop - plotBottom;
  const plotW = w - axisGap;
  for (let g = 0; g <= 4; g++) {
    const gy = plotBottom + (plotH * g) / 4;
    ctx.page.drawLine({ start: { x: x + axisGap, y: gy }, end: { x: x + w, y: gy }, thickness: 0.5, color: col(HAIRLINE) });
    ctx.page.drawText(fmtAxis((max * g) / 4), { x, y: gy - 3, size: 7.5, font: ctx.body, color: col(MUTED) });
  }
  const n = Math.max(1, cats.length - 1);
  series.forEach((s, si) => {
    const c = seriesColor(ctx, si);
    const pts = s.values.map((v, i) => ({
      x: x + axisGap + (plotW * i) / n,
      y: plotBottom + (Math.abs(v) / max) * plotH
    }));
    for (let i = 1; i < pts.length; i++) {
      ctx.page.drawLine({ start: pts[i - 1], end: pts[i], thickness: 2.2, color: col(c), lineCap: LineCapStyle.Round });
    }

  });
  cats.forEach((cat, ci) => {
    ctx.page.drawText(fitCell(ctx, ctx.body, cat, 8, plotW / Math.max(1, cats.length)), {
      x: x + axisGap + (plotW * ci) / n - 6,
      y: plotBottom - 12,
      size: 8,
      font: ctx.body,
      color: col(MUTED)
    });
  });
}

/** Andelar som rundade staplar med värde och procent — inga ringar. */
function drawShares(ctx: Ctx, chart: ChartSpec, x: number, top: number, w: number, h: number) {
  const { rows, total } = shareRows(chart);
  const dec = chartDecimals([...rows.map((r) => r.value), total]);
  const sumT = clean(ctx, formatChartValue(total, dec));
  ctx.page.drawText(sumT, { x, y: top - 26, size: 26, font: ctx.heading, color: col(INK) });
  const unitT = clean(ctx, `${chart.unit ? `${chart.unit} ` : ''}totalt`);
  ctx.page.drawText(unitT, { x: x + ctx.heading.widthOfTextAtSize(sumT, 26) + 6, y: top - 26, size: 9, font: ctx.body, color: col(MUTED) });
  const startY = top - 46;
  const rowH = Math.min(26, (h - 46) / Math.max(1, rows.length));
  const labelW = Math.min(w * 0.36, 180);
  const valW = 110;
  const barW = w - labelW - valW - 12;
  rows.forEach((r, i) => {
    const cy = startY - i * rowH - rowH / 2;
    ctx.page.drawText(fitCell(ctx, ctx.body, r.label, 9.5, labelW - 8), { x, y: cy - 3.5, size: 9.5, font: ctx.body, color: col(INK) });
    ctx.page.drawSvgPath(roundedRectPath(barW, 6, 3), { x: x + labelW, y: cy + 3, color: col(rgb01('#e4e4e7')) });
    ctx.page.drawSvgPath(roundedRectPath(Math.max(6, barW * r.share), 6, 3), { x: x + labelW, y: cy + 3, color: col(rgb01(ctx.accent.base)) });
    const v = clean(ctx, `${formatChartValue(r.value, dec)}${unitSuffix(chart)}`);
    const pct = clean(ctx, `${r.pct} %`);
    const pw = ctx.body.widthOfTextAtSize(pct, 9);
    ctx.page.drawText(pct, { x: x + w - pw, y: cy - 3.5, size: 9, font: ctx.body, color: col(MUTED) });
    ctx.page.drawText(v, { x: x + w - pw - 10 - ctx.heading.widthOfTextAtSize(v, 9.5), y: cy - 3.5, size: 9.5, font: ctx.heading, color: col(INK) });
  });
}

function drawLegend(ctx: Ctx, labels: string[], x: number, y: number, w: number) {
  let lx = x;
  const size = 8.5;
  for (let i = 0; i < labels.length; i++) {
    const label = clean(ctx, labels[i]);
    const lw = 17 + ctx.body.widthOfTextAtSize(label, size) + 14;
    if (lx + lw > x + w) break;
    ctx.page.drawSvgPath(roundedRectPath(12, 3.5, 1.75), {
      x: lx,
      y: y - 2,
      color: col(seriesColor(ctx, i))
    });
    ctx.page.drawText(label, { x: lx + 17, y: y - 7, size, font: ctx.body, color: col(INK_SOFT) });
    lx += lw;
  }
}

// ── Sektion ───────────────────────────────────────────────────────────────
function drawSection(ctx: Ctx, s: SectionSpec) {
  if (s.heading) {
    const size = s.level === 3 ? 13 : s.level === 2 ? 16 : 22;
    ctx.y -= 10;
    // Rubriken får aldrig bli ensam sist på en sida: kräv plats för några rader till.
    ensure(ctx, size * 2 + 70);
    if (!s.level || s.level === 1) {
      drawLines(ctx, s.heading, { size, font: 'heading', color: INK, gap: 6, lh: 1.25 });
    } else {
      drawLines(ctx, s.heading, { size, font: 'heading', color: s.level === 3 ? INK_SOFT : INK, gap: 4 });
    }
  }
  for (const p of s.paragraphs || []) drawLines(ctx, p, { size: 10.5, color: INK_SOFT, gap: 8 });
  for (const b of s.bullets || []) {
    ensure(ctx, 16);
    ctx.page.drawLine({ start: { x: MARGIN, y: ctx.y - 7 }, end: { x: MARGIN + 7, y: ctx.y - 7 }, thickness: 0.9, color: col(INK) });
    drawLines(ctx, b, { size: 10.5, color: INK_SOFT, indent: 14, gap: 4 });
  }
  if (s.kpis && s.kpis.length) drawKpis(ctx, s.kpis);
  if (s.callout) drawCallout(ctx, s.callout);
  if (s.quote) drawQuote(ctx, s.quote);
  if (s.chart) drawChart(ctx, s.chart);
  if (s.table && (s.table.columns.length > 0 || s.table.rows.length > 0)) drawTable(ctx, s.table);
}

/** Brevmallen (§ 62): brevhuvud, mottagare, ämnesrad, text, signatur. */
function drawLetter(ctx: Ctx, spec: DocumentSpec, letter: LetterSpec) {
  const page = ctx.page;
  const top = ctx.height;
  drawWordmark(ctx, page, MARGIN, top - 64, 20, false);

  let sy = top - 80;
  for (const l of letter.sender ?? []) {
    page.drawText(clean(ctx, l), { x: MARGIN, y: sy, size: 8.5, font: ctx.body, color: col(MUTED) });
    sy -= 12;
  }
  const right = (text: string, y: number, size: number, color: RGB) => {
    const t = clean(ctx, text);
    const w = ctx.body.widthOfTextAtSize(t, size);
    page.drawText(t, { x: A4[0] - MARGIN - w, y, size, font: ctx.body, color: col(color) });
  };
  right([letter.place, letter.date || letterDate()].filter(Boolean).join(' '), top - 80, 9.5, INK_SOFT);
  if (letter.reference) right(`Vår referens: ${letter.reference}`, top - 93, 8.5, MUTED);

  const lineY = Math.min(sy, top - 100) - 6;
  page.drawLine({ start: { x: MARGIN, y: lineY }, end: { x: A4[0] - MARGIN, y: lineY }, thickness: 0.75, color: col(BORDER) });

  ctx.y = lineY - 40;
  for (const l of letter.recipient || []) drawLines(ctx, l, { size: 10.5, color: INK, lh: 1.35 });
  ctx.y -= letter.recipient && letter.recipient.length ? 30 : 10;
  drawLines(ctx, spec.title, { size: 15, font: 'heading', color: INK, gap: 12 });
  if (letter.greeting) drawLines(ctx, letter.greeting, { size: 10.5, color: INK_SOFT, gap: 8 });
  for (const s of spec.sections || []) drawSection(ctx, s);
  ctx.y -= 10;
  drawLines(ctx, letter.closing || 'Med vänliga hälsningar', { size: 10.5, color: INK_SOFT, gap: 26 });
  const sig = letter.signature;
  if (sig) {
    drawLines(ctx, sig.name, { size: 11, font: 'heading', color: INK, lh: 1.4 });
    for (const l of [sig.title, sig.organization, sig.email, sig.phone].filter(Boolean) as string[]) {
      drawLines(ctx, l, { size: 9.5, color: INK_SOFT, lh: 1.35 });
    }
  }
}

export async function renderPdf(spec: DocumentSpec): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(spec.title);
  pdf.setCreator('Movexum OS');
  pdf.setProducer('Movexum OS');

  let body: PDFFont;
  let bold: PDFFont;
  let heading: PDFFont;
  let unicode = false;
  const fonts = await loadPdfFonts();
  if (fonts) {
    try {
      body = await pdf.embedFont(fonts.regular, { subset: true });
      bold = await pdf.embedFont(fonts.bold, { subset: true });
      heading = await pdf.embedFont(fonts.heading, { subset: true });
      unicode = true;
    } catch {
      body = await pdf.embedFont(StandardFonts.Helvetica);
      bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      heading = bold;
    }
  } else {
    body = await pdf.embedFont(StandardFonts.Helvetica);
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    heading = bold;
  }

  const accent = accentTheme(spec.accent);
  const logos = await resolveLogos(spec);
  const [logoLight, logoDark] = await Promise.all([embedPdfLogo(pdf, logos.light), embedPdfLogo(pdf, logos.dark)]);
  const cover = pdf.addPage(A4);
  const ctx: Ctx = {
    pdf,
    page: cover,
    body,
    bold,
    heading,
    unicode,
    accent,
    logoLight,
    logoDark,
    runningTitle: spec.title,
    y: A4[1] - MARGIN,
    width: A4[0] - MARGIN * 2,
    height: A4[1]
  };

  if (spec.letter) {
    drawLetter(ctx, spec, spec.letter);
    return finishPdf(pdf, ctx, true);
  }

  // ── Omslag: helsida som Movexums inlägg — foto med mörk ton (bildbanken)
  // eller helsvart, vit wordmark, spärrad etikett, rubrik i Sora, datum i
  // en tunn kontur-pill. Inga gradienter, ingen färgpalett.
  cover.drawRectangle({ x: 0, y: 0, width: A4[0], height: A4[1], color: col(rgb01('#121212')) });
  const photo = paperCoverPhoto(spec);
  if (photo) {
    try {
      const img = photo.type === 'png' ? await pdf.embedPng(photo.data) : await pdf.embedJpg(photo.data);
      // Fyll sidan utan förvrängning (sidkanten beskär överskottet).
      const scale = Math.max(A4[0] / img.width, A4[1] / img.height);
      const iw = img.width * scale;
      const ih = img.height * scale;
      cover.drawImage(img, { x: (A4[0] - iw) / 2, y: A4[1] - ih + (ih - A4[1]) * 0.35, width: iw, height: ih });
      cover.drawRectangle({ x: 0, y: 0, width: A4[0], height: A4[1], color: col(rgb01('#121212')), opacity: 0.5 });
    } catch {
      /* svart yta räcker */
    }
  }
  drawWordmark(ctx, cover, MARGIN, A4[1] - MARGIN - 14, 16, true);
  const label = (spec.eyebrow || '').trim();
  if (label) drawSpaced(ctx, cover, label, A4[0] - MARGIN - spacedWidth(ctx, label, 7.5), A4[1] - MARGIN - 9, 7.5, rgb01('#e4e4e7'));

  const titleSize = spec.title.length > 60 ? 30 : 38;
  const titleLines = wrap(clean(ctx, spec.title), heading, titleSize, ctx.width - 20);
  const subLines = spec.subtitle ? wrap(clean(ctx, spec.subtitle), body, 13, ctx.width - 40) : [];
  let cy = 210 + subLines.length * 19 + (subLines.length ? 16 : 0) + titleLines.length * titleSize * 1.1;
  for (const ln of titleLines) {
    cover.drawText(ln, { x: MARGIN, y: cy - titleSize, size: titleSize, font: heading, color: WHITE });
    cy -= titleSize * 1.1;
  }
  cy -= 16;
  for (const ln of subLines) {
    cover.drawText(ln, { x: MARGIN, y: cy - 13, size: 13, font: body, color: col(rgb01('#e4e4e7')) });
    cy -= 19;
  }
  const dateT = letterDate();
  const pillW = spacedWidth(ctx, dateT, 7) + 24;
  cover.drawSvgPath(roundedRectPath(pillW, 20, 10), { x: MARGIN, y: 150, borderColor: WHITE, borderWidth: 0.75 });
  drawSpaced(ctx, cover, dateT, MARGIN + 12, 137, 7, rgb01('#ffffff'));
  if (spec.author) cover.drawText(clean(ctx, spec.author), { x: MARGIN + pillW + 12, y: 137, size: 9, font: body, color: col(rgb01('#e4e4e7')) });
  cover.drawText(clean(ctx, AI_DISCLAIMER), { x: MARGIN, y: MARGIN - 20, size: 8, font: body, color: col(rgb01('#c8c8cc')) });

  // Innehållet börjar på en egen sida.
  newPage(ctx);

  for (const s of spec.sections || []) drawSection(ctx, s);

  return finishPdf(pdf, ctx, false);
}

// ── Footer + sidnummer (efter paginering) ─────────────────────────────────
async function finishPdf(pdf: PDFDocument, ctx: Ctx, footerOnFirst: boolean): Promise<Buffer> {
  const body = ctx.body;
  const pages = pdf.getPages();
  const total = pages.length;
  const disclaimer = clean(ctx, generatedFooter());
  pages.forEach((p, i) => {
    if (i === 0 && !footerOnFirst) return;
    p.drawLine({ start: { x: MARGIN, y: MARGIN - 6 }, end: { x: A4[0] - MARGIN, y: MARGIN - 6 }, thickness: 0.5, color: col(BORDER) });
    p.drawText(disclaimer, { x: MARGIN, y: MARGIN - 20, size: 8, font: body, color: col(MUTED) });
    const pageLabel = `${i + 1} / ${total}`;
    const w = body.widthOfTextAtSize(pageLabel, 8);
    p.drawText(pageLabel, { x: A4[0] - MARGIN - w, y: MARGIN - 20, size: 8, font: body, color: col(MUTED) });
  });

  const bytes = await pdf.save();
  return Buffer.from(bytes);
}
