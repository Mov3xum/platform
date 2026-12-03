import type { ChartSpec, KpiSpec } from '../documents/types';
import { AI_DISCLAIMER, BRAND, WORDMARK, svgEscape, trendColor } from '../documents/brand';
import { minimalChartSvg } from '../documents/chart-design';
import { splitKpiValue } from '../documents/deck-layout';

// Inline-visualiseringens SVG (CLAUDE.md § 17.9) — REN modul, enhetstestad.
//
// Följer samma formspråk som de genererade dokumenten (§ 17.3) och
// riktlinjerna i Kommunikationsportalen (§ 62): svart, vitt och EN accentfärg
// (diagramserier = accent + gråskala), Sora i normal vikt för rubrik och stora
// siffror, Nunito Sans för text, versala etiketter med spärrning, tunna linjer
// — inga kort, skuggor, accentbalkar eller gradienter. Diagrammet ritas av
// `minimalChartSvg`, samma renderare som dokumenten använder.
//
// Typsnitten anges vid namn ("Sora", "Nunito Sans"). En SVG som visas som bild
// når inte sidans typsnitt, så klienten bäddar in dem före visning och
// nedladdning (`lib/svg-fonts.ts`).

export const VISUAL_WIDTH = 1200;
const W = VISUAL_WIDTH;
const PAD = 48;
const INNER = W - PAD * 2;
const INK = '#121212';
const MUTED = BRAND.muted;
const RULE = BRAND.border;
const FONT_HEAD = "'Sora', 'Nunito Sans', sans-serif";
const FONT_BODY = "'Nunito Sans', sans-serif";

/** Bredden diagrammet ritas i innan det skalas upp till bildens bredd. */
const CHART_BASE_W = 760;
const KPI_ROW_H = 128;
const FOOTER_H = 72;

export interface InlineVisualSvgInput {
  title?: string;
  subtitle?: string;
  chart?: ChartSpec;
  kpis?: KpiSpec[];
  /** Datumet i sidfoten (injiceras för deterministiska tester). */
  date?: string;
}

export interface InlineVisualSvg {
  svg: string;
  width: number;
  height: number;
  title: string;
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
}

/** Versal etikett med spärrning. */
function label(text: string, x: number, y: number, size = 13): string {
  return `<text x="${x}" y="${y}" font-family="${FONT_BODY}" font-size="${size}" font-weight="600" letter-spacing="${(size * 0.16).toFixed(1)}" fill="${MUTED}">${svgEscape(text.toUpperCase())}</text>`;
}

/** Nyckeltal som stora siffror åtskilda av tunna linjer — inga kort. */
function kpiBlock(kpis: KpiSpec[], y: number): { svg: string; height: number } {
  const cols = Math.min(4, Math.max(1, kpis.length));
  const rows = Math.ceil(kpis.length / cols);
  const cw = INNER / cols;
  const parts: string[] = [];
  kpis.forEach((k, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x0 = PAD + col * cw;
    const top = y + row * KPI_ROW_H;
    const x = col === 0 ? x0 : x0 + 24;
    const room = cw - (col === 0 ? 24 : 48);
    if (col > 0) parts.push(`<line x1="${x0.toFixed(1)}" y1="${top + 4}" x2="${x0.toFixed(1)}" y2="${top + KPI_ROW_H - 28}" stroke="${RULE}" stroke-width="1"/>`);
    parts.push(label(clip(k.label, Math.max(8, Math.floor(room / 10.5))), x, top + 18));

    const { number, suffix } = splitKpiValue(clip(k.value, 22));
    // Stora siffror; krymper när värdet är långt eller kolumnerna många.
    const chars = number.length + (suffix ? suffix.length * 0.5 + 1 : 0);
    const size = Math.max(26, Math.min(46, Math.floor(room / (chars * 0.6))));
    const unit = suffix
      ? `<tspan dx="${Math.round(size * 0.18)}" font-size="${Math.round(size * 0.46)}" fill="${MUTED}">${svgEscape(suffix)}</tspan>`
      : '';
    parts.push(
      `<text x="${x}" y="${top + 70}" font-family="${FONT_HEAD}" font-size="${size}" font-weight="400" fill="${INK}">${svgEscape(number)}${unit}</text>`
    );

    const delta = k.delta ? clip(k.delta, 14) : '';
    const captionRoom = Math.max(0, Math.floor(room / 7.6) - (delta ? delta.length + 2 : 0));
    const caption = k.caption && captionRoom > 4 ? clip(k.caption, captionRoom) : '';
    if (delta || caption) {
      parts.push(
        `<text x="${x}" y="${top + 99}" font-family="${FONT_BODY}" font-size="15">` +
          (delta ? `<tspan font-weight="700" fill="${trendColor(k.trend)}">${svgEscape(delta)}</tspan>` : '') +
          (caption ? `<tspan${delta ? ' dx="10"' : ''} fill="${MUTED}">${svgEscape(caption)}</tspan>` : '') +
          '</text>'
      );
    }
  });
  return { svg: parts.join(''), height: rows * KPI_ROW_H - 12 };
}

/** Höjden diagrammet ritas i (i CHART_BASE_W-skala). */
function chartBaseHeight(chart: ChartSpec): number {
  const rows = Math.max(1, chart.categories.length);
  const legend = chart.series.length > 1 ? 26 : 0;
  if (chart.type === 'pie' || chart.type === 'donut') return Math.min(560, rows * 44);
  if (chart.type === 'hbar') return Math.min(640, rows * 40 + legend);
  return 330;
}

/**
 * Bygger visualiseringen som en fristående SVG med vit bakgrund (krävs för
 * JPEG), rubrik, ev. nyckeltal, ev. diagram och sidfot med AI-märkning
 * (EU AI Act art. 50 — bilden kan lämna plattformen vid nedladdning).
 * All text escapas. Kastar om varken diagram eller nyckeltal finns.
 */
export function buildInlineVisualSvg(input: InlineVisualSvgInput): InlineVisualSvg {
  const chart = input.chart;
  const kpis = input.kpis && input.kpis.length > 0 ? input.kpis : undefined;
  if (!chart && !kpis) throw new Error('Visualiseringen kräver minst ett av chart eller kpis.');

  const title = (input.title || chart?.title || '').trim();
  const subtitle = (input.subtitle || '').trim();
  const parts: string[] = [];

  let y = 40;
  if (title) {
    parts.push(
      `<text x="${PAD}" y="${y + 36}" font-family="${FONT_HEAD}" font-size="30" font-weight="400" fill="${INK}">${svgEscape(clip(title, 62))}</text>`
    );
    y += 54;
    if (subtitle) {
      parts.push(
        `<text x="${PAD}" y="${y + 16}" font-family="${FONT_BODY}" font-size="15.5" fill="${MUTED}">${svgEscape(clip(subtitle, 120))}</text>`
      );
      y += 30;
    }
    y += 14;
    parts.push(`<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="${RULE}" stroke-width="1"/>`);
    y += 30;
  }

  if (kpis) {
    const block = kpiBlock(kpis, y);
    parts.push(block.svg);
    y += block.height;
    if (chart) {
      parts.push(`<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="${RULE}" stroke-width="1"/>`);
      y += 34;
    }
  }

  if (chart) {
    const baseH = chartBaseHeight(chart);
    const scale = INNER / CHART_BASE_W;
    const h = Math.round(baseH * scale);
    // Samma renderare som dokumenten (accent + gråskala, rundade staplar,
    // andelar som liggande staplar). Ritas i basbredd och skalas upp via
    // viewBox så att texten blir läsbar i chattens bredd.
    const inner = minimalChartSvg({ ...chart, title: undefined }, { width: CHART_BASE_W, height: baseH, accent: BRAND.primary });
    parts.push(
      inner.replace(
        /^<svg [^>]*>/,
        `<svg x="${PAD}" y="${y}" width="${INNER}" height="${h}" viewBox="0 0 ${CHART_BASE_W} ${baseH}">`
      )
    );
    y += h + 20;
  }

  const H = Math.round(y + FOOTER_H);
  const date = input.date ?? new Date().toLocaleDateString('sv-SE');
  parts.push(
    `<line x1="${PAD}" y1="${H - 50}" x2="${W - PAD}" y2="${H - 50}" stroke="${RULE}" stroke-width="1"/>`,
    // Ordbilden är Sora i vikt 800 (samma som logotypfilerna).
    `<text x="${PAD}" y="${H - 22}" font-family="${FONT_HEAD}" font-size="17" font-weight="800" fill="${INK}">${WORDMARK}</text>`,
    `<text x="${W - PAD}" y="${H - 23}" text-anchor="end" font-family="${FONT_BODY}" font-size="13" fill="${MUTED}">${svgEscape(AI_DISCLAIMER)} · ${svgEscape(date)}</text>`
  );

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEscape(title || 'Visualisering')}">` +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${BRAND.paper}"/>` +
    parts.join('') +
    '</svg>';
  return { svg, width: W, height: H, title };
}
