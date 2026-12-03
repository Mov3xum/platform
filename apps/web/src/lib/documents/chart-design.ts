import type { ChartSpec } from './types';
import { formatChartValue } from './deck-layout';

// Gemensamma diagramregler för genererade dokument (PowerPoint, PDF, Word).
// Ren modul — ingen IO — enhetstestad i chart-design.test.ts.
//
// Formspråket är minimalt: svart, vitt och EN accentfärg per dokument (aldrig
// hela paletten), mjukt rundade staplar, inga cirkel-/munkdiagram, inga
// punktmarkörer, inga gradienter. Andelar ritas som liggande staplar med
// procent i stället för som ringar.

/**
 * Neutrala toner som kompletterar accenten. Grått först — accenten kan vara
 * mörkblå, som inte går att skilja från svart i ett diagram.
 */
export const NEUTRALS_LIGHT = ['#a1a1aa', '#d4d4d8', '#52525b', '#121212'] as const;
export const NEUTRALS_DARK = ['#a1a1aa', '#52525b', '#d4d4d8', '#f2f2f2'] as const;

/**
 * Seriefärger: första serien i accenten, därefter svart/vitt och gråtoner.
 * Fler serier än toner återanvänder sista gråtonen — fler än fyra serier i
 * samma diagram är ändå svårläst.
 */
export function seriesColors(accent: string, n: number, dark = false): string[] {
  const rest = dark ? NEUTRALS_DARK : NEUTRALS_LIGHT;
  const out = [accent];
  for (let i = 1; i < Math.max(1, n); i++) out.push(rest[Math.min(i - 1, rest.length - 1)]);
  return out;
}

export interface ShareRow {
  label: string;
  value: number;
  /** Andel 0–1 av summan. */
  share: number;
  /** Andel i hela procent, avrundad. */
  pct: number;
}

/** Cirkel-/munkdata som rader med andel (största först behåller ordningen). */
export function shareRows(chart: ChartSpec): { rows: ShareRow[]; total: number } {
  const values = chart.categories.map((_, i) => Math.max(0, chart.series[0]?.values[i] ?? 0));
  const total = values.reduce((a, b) => a + b, 0);
  const rows = chart.categories.map((label, i) => {
    const share = total > 0 ? values[i] / total : 0;
    return { label, value: values[i], share, pct: Math.round(share * 100) };
  });
  return { rows, total };
}

/** En decimal om något värde (eller summan) har decimaler, annars heltal. */
export function chartDecimals(values: number[]): 0 | 1 {
  return values.some((v) => Number.isFinite(v) && !Number.isInteger(v)) ? 1 : 0;
}

/** "56,6 Mkr" — svenskt talformat med enhet. */
export function valueLabel(v: number, decimals: number, unit?: string): string {
  return `${formatChartValue(v, decimals)}${unit ? ` ${unit}` : ''}`;
}

/** Jämn skalmax för värdeaxel (1, 2, 5 × 10^n). */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

// ── SVG (Word) ────────────────────────────────────────────────────────────

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FONT = "'Nunito Sans', Arial, sans-serif";
const FONT_HEAD = "'Sora', 'Nunito Sans', Arial, sans-serif";

function fit(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/**
 * Minimal SVG av ett diagram i dokumentens formspråk (används i Word, där
 * diagrammet bäddas in som bild). Deterministisk, inga externa resurser.
 */
export function minimalChartSvg(chart: ChartSpec, opts: { width: number; height: number; accent: string }): string {
  const { width: W, height: H, accent } = opts;
  const ink = '#121212';
  const muted = '#6b6b72';
  const rule = '#e6e6ea';
  const parts: string[] = [];
  const text = (x: number, y: number, s: string, o: { size?: number; weight?: number; fill?: string; anchor?: string; head?: boolean } = {}) =>
    parts.push(
      `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${o.head ? FONT_HEAD : FONT}" font-size="${o.size ?? 12}" font-weight="${o.weight ?? 400}" fill="${o.fill ?? ink}" text-anchor="${o.anchor ?? 'start'}">${esc(s)}</text>`
    );
  const rect = (x: number, y: number, w: number, h: number, r: number, fill: string) =>
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="${r.toFixed(1)}" fill="${fill}"/>`);
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, sw = 1) =>
    parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${sw}"/>`);

  const isShare = chart.type === 'pie' || chart.type === 'donut';
  const all = chart.series.flatMap((s) => s.values);
  const decimals = chartDecimals(all);

  if (isShare) {
    const { rows } = shareRows(chart);
    const rowH = Math.min(44, H / Math.max(1, rows.length));
    const labelW = W * 0.34;
    const valueW = 120;
    const barW = W - labelW - valueW - 16;
    rows.forEach((r, i) => {
      const y = i * rowH;
      const cy = y + rowH / 2;
      text(0, cy + 4, fit(r.label, 34), { size: 13 });
      rect(labelW, cy - 5, barW, 10, 5, '#f0f0f2');
      rect(labelW, cy - 5, Math.max(10, barW * r.share), 10, 5, accent);
      text(W, cy + 4, `${r.pct} %`, { size: 12, fill: muted, anchor: 'end' });
      text(W - 46, cy + 4, valueLabel(r.value, decimals, chart.unit), { size: 13, anchor: 'end', head: true });
    });
  } else if (chart.type === 'line' || chart.type === 'area') {
    const colors = seriesColors(accent, chart.series.length);
    const max = niceMax(Math.max(0, ...all));
    const left = 44;
    const top = chart.series.length > 1 ? 30 : 10;
    const bottom = H - 26;
    const pw = W - left - 10;
    for (let g = 0; g <= 4; g++) {
      const y = bottom - ((bottom - top) * g) / 4;
      line(left, y, W, y, rule);
      text(left - 8, y + 4, formatChartValue((max * g) / 4, 0), { size: 10, fill: muted, anchor: 'end' });
    }
    const n = Math.max(1, chart.categories.length - 1);
    chart.series.forEach((s, si) => {
      const pts = s.values.map((v, i) => `${(left + (pw * i) / n).toFixed(1)},${(bottom - (Math.max(0, v) / max) * (bottom - top)).toFixed(1)}`);
      parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${colors[si]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`);
    });
    const every = Math.ceil(chart.categories.length / 10);
    chart.categories.forEach((c, i) => {
      if (i % every === 0) text(left + (pw * i) / n, H - 6, fit(c, 12), { size: 10, fill: muted, anchor: 'middle' });
    });
    if (chart.series.length > 1) legendSvg(parts, chart.series.map((s) => s.name), colors, W);
  } else if (chart.type === 'hbar') {
    const colors = seriesColors(accent, chart.series.length);
    const ns = chart.series.length;
    const rowH = Math.min(40, (H - (ns > 1 ? 26 : 0)) / Math.max(1, chart.categories.length));
    const labelW = Math.min(W * 0.32, 12 + 7 * Math.max(...chart.categories.map((c) => Math.min(30, c.length))));
    const valueW = 90;
    const plotW = W - labelW - valueW;
    const max = Math.max(...all.map((v) => Math.abs(v)), 1);
    const y0 = ns > 1 ? 26 : 0;
    chart.categories.forEach((c, ci) => {
      const cy = y0 + ci * rowH + rowH / 2;
      text(0, cy + 4, fit(c, 30), { size: 12 });
      const bh = Math.min(14, (rowH * 0.6) / ns);
      // Flera serier: en serie utan värde i raden ritas inte alls (en
      // ministapel skulle se ut som ett litet belopp), och de som finns
      // centreras mot radens etikett.
      const shown = chart.series
        .map((s, si) => ({ si, raw: s.values[ci] ?? 0 }))
        .filter((e) => ns === 1 || Math.abs(e.raw) > 0);
      shown.forEach((e, k) => {
        const v = Math.abs(e.raw);
        const by = cy - (bh * shown.length) / 2 + k * bh;
        const bw = Math.max(bh, (v / max) * plotW);
        rect(labelW, by + 1, bw, bh - 2, (bh - 2) / 2, colors[e.si]);
        if (ns === 1) text(labelW + bw + 8, cy + 4, valueLabel(e.raw, decimals, chart.unit), { size: 12, head: true });
        // Värdet står efter varje stapel även med flera serier (diagrammet
        // har ingen värdeaxel).
        else text(labelW + bw + 6, by + bh / 2 + 3.5, valueLabel(e.raw, decimals, chart.unit), { size: 10, fill: muted });
      });
    });
    if (ns > 1) legendSvg(parts, chart.series.map((s) => s.name), colors, W);
  } else {
    const colors = seriesColors(accent, chart.series.length);
    const ns = chart.series.length;
    const cats = chart.categories.length || 1;
    const top = ns > 1 ? 40 : 22;
    const bottom = H - 26;
    const max = Math.max(...all.map((v) => Math.abs(v)), 1);
    const band = W / cats;
    const group = band * 0.62;
    const bw = group / ns;
    line(0, bottom, W, bottom, rule);
    chart.categories.forEach((c, ci) => {
      const gx = ci * band + (band - group) / 2;
      chart.series.forEach((s, si) => {
        const v = Math.abs(s.values[ci] ?? 0);
        const h = Math.max(2, (v / max) * (bottom - top));
        const x = gx + si * bw + 2;
        rect(x, bottom - h, bw - 4, h, Math.min(6, (bw - 4) / 2), colors[si]);
        if (ns === 1) text(x + (bw - 4) / 2, bottom - h - 7, valueLabel(s.values[ci] ?? 0, decimals, chart.unit), { size: 11, anchor: 'middle', head: true });
        else {
          // Flera serier: värdet utan enhet över stapeln när det ryms.
          const lbl = valueLabel(s.values[ci] ?? 0, decimals);
          if (lbl.length * 5.6 <= bw + 2) text(x + (bw - 4) / 2, bottom - h - 5, lbl, { size: 10, fill: muted, anchor: 'middle' });
        }
      });
      text(ci * band + band / 2, H - 6, fit(c, Math.max(6, Math.floor(band / 7))), { size: 11, fill: muted, anchor: 'middle' });
    });
    if (ns > 1) legendSvg(parts, chart.series.map((s) => s.name), colors, W);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}

function legendSvg(parts: string[], names: string[], colors: string[], W: number) {
  let x = W;
  for (let i = names.length - 1; i >= 0; i--) {
    const label = fit(names[i], 24);
    const w = 22 + label.length * 6.4 + 16;
    x -= w;
    parts.push(`<rect x="${x.toFixed(1)}" y="6" width="14" height="5" rx="2.5" fill="${colors[i]}"/>`);
    parts.push(`<text x="${(x + 20).toFixed(1)}" y="12" font-family="${FONT}" font-size="11" fill="#3f3f46">${esc(label)}</text>`);
  }
}
