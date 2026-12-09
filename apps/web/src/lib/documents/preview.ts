import type { DocumentSpec, KpiSpec, ChartSpec } from './types';
import { BRAND, accentTheme, svgEscape } from './brand';
import { SheetCalc } from '../sheets/calc';
import { colName } from '../sheets/a1';
import { gridColCount, gridRowCount, hasHeader, normalizeSheets } from '../sheets/model';

// Kompakt, deterministisk SVG-förhandsgranskning av ett dokuments första sida.
// Visas inline i chatten (som <img src=data:image/svg+xml…>) så användaren ser
// hur det genererade dokumentet ser ut utan att rastrera Office-filer. Speglar
// formspråket (svart omslag, stora siffror, rundade staplar). Ingen PII utöver det
// agenten redan fick visa i svaret; escapas och cappas i storlek.

const W = 560;

function wrapApprox(text: string, max: number, perLine: number, lines: number): string[] {
  const words = String(text).split(/\s+/);
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > perLine && line) {
      out.push(line);
      line = w;
      if (out.length >= lines) break;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (out.length < lines && line) out.push(line);
  return out.slice(0, lines).map((l) => (l.length > max ? l.slice(0, max - 1) + '…' : l));
}

function firstKpis(spec: DocumentSpec): KpiSpec[] | undefined {
  const from = (arr?: Array<{ kpis?: KpiSpec[] }>) => arr?.find((x) => x.kpis && x.kpis.length)?.kpis;
  return from(spec.slides) || from(spec.sections) || from(spec.sheets);
}

function firstChart(spec: DocumentSpec): ChartSpec | undefined {
  const from = (arr?: Array<{ chart?: ChartSpec }>) => arr?.find((x) => x.chart)?.chart;
  return from(spec.slides) || from(spec.sections);
}

function firstBullets(spec: DocumentSpec): string[] | undefined {
  const from = (arr?: Array<{ bullets?: string[] }>) => arr?.find((x) => x.bullets && x.bullets.length)?.bullets;
  return from(spec.slides) || from(spec.sections);
}

const INK = '#121212';
const MUTED = '#76767e';
const RULE = '#e4e4e7';

function spaced(text: string, x: number, y: number, size: number, fill: string, anchor = 'start'): string {
  return `<text x="${x}" y="${y}" font-family="Nunito Sans, sans-serif" font-size="${size}" letter-spacing="${(size * 0.22).toFixed(1)}" fill="${fill}" text-anchor="${anchor}">${svgEscape(text.toUpperCase())}</text>`;
}

/** Nyckeltal som stora siffror med tunna avdelare (som i dokumenten). */
function kpiRow(kpis: KpiSpec[], x: number, y: number, w: number, fg: string): string {
  const items = kpis.slice(0, 3);
  const cw = w / items.length;
  return items
    .map((k, i) => {
      const cx = x + i * cw + (i === 0 ? 0 : 14);
      const val = svgEscape(k.value.length > 10 ? k.value.slice(0, 10) : k.value);
      const lab = k.label.length > 18 ? k.label.slice(0, 18) : k.label;
      const div = i > 0 ? `<line x1="${x + i * cw}" y1="${y}" x2="${x + i * cw}" y2="${y + 62}" stroke="${RULE}"/>` : '';
      return `${div}${spaced(lab, cx, y + 12, 8, MUTED)}<text x="${cx}" y="${y + 48}" font-family="Sora, sans-serif" font-size="28" fill="${fg}">${val}</text>`;
    })
    .join('');
}

/** Rundade staplar i accenten — aldrig cirklar eller regnbåge. */
function miniChart(chart: ChartSpec, x: number, y: number, w: number, h: number, accent: string): string {
  const isShare = chart.type === 'pie' || chart.type === 'donut';
  const vals = (chart.series[0]?.values || []).slice(0, isShare ? 4 : 7).map((v) => Math.abs(v));
  const max = Math.max(1, ...vals);
  if (isShare || chart.type === 'hbar') {
    const rowH = Math.min(24, h / Math.max(1, vals.length));
    return vals
      .map((v, i) => {
        const by = y + i * rowH;
        const bw = Math.max(8, (v / max) * (w * 0.7));
        return `<rect x="${x + w * 0.3}" y="${by}" width="${bw.toFixed(1)}" height="8" rx="4" fill="${accent}"/>`;
      })
      .join('');
  }
  const bw = (w - (vals.length - 1) * 10) / Math.max(1, vals.length);
  return vals
    .map((v, i) => {
      const bh = Math.max(4, (v / max) * (h - 8));
      return `<rect x="${(x + i * (bw + 10)).toFixed(1)}" y="${(y + h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${accent}"/>`;
    })
    .join('');
}

function bulletLines(bullets: string[], x: number, y: number, fg: string): string {
  return bullets
    .slice(0, 4)
    .map((b, i) => {
      const ly = y + i * 26;
      const txt = svgEscape(b.length > 62 ? b.slice(0, 62) + '…' : b);
      return `<line x1="${x}" y1="${ly - 17}" x2="${W - x}" y2="${ly - 17}" stroke="${RULE}"/>${spaced(String(i + 1).padStart(2, '0'), x, ly, 9, MUTED)}<text x="${x + 30}" y="${ly}" font-family="Nunito Sans, sans-serif" font-size="13" fill="${fg}">${txt}</text>`;
    })
    .join('');
}

/** Brevets förhandsgranskning: brevhuvud, mottagare, ämnesrad, text, signatur. */
function renderLetterPreview(spec: DocumentSpec): string {
  const H = 340;
  const pad = 32;
  const letter = spec.letter || {};
  const recipient = (letter.recipient || []).slice(0, 3);
  const firstPara =
    spec.sections?.flatMap((s) => [...(s.paragraphs || []), ...(s.bullets || [])]).slice(0, 3) || [];
  const dateLine = [letter.place, letter.date || new Date().toLocaleDateString('sv-SE')].filter(Boolean).join(' ');
  const rec = recipient
    .map((l, i) => `<text x="${pad}" y="${96 + i * 15}" font-family="Nunito Sans, sans-serif" font-size="11" fill="${BRAND.inkSoft}">${svgEscape(l.slice(0, 50))}</text>`)
    .join('');
  const subjectY = 96 + Math.max(recipient.length, 1) * 15 + 26;
  const paras = firstPara
    .map((p, i) => `<text x="${pad}" y="${subjectY + 26 + i * 17}" font-family="Nunito Sans, sans-serif" font-size="11" fill="${BRAND.inkSoft}">${svgEscape(p.length > 78 ? p.slice(0, 78) + '…' : p)}</text>`)
    .join('');
  const sig = letter.signature?.name
    ? `<text x="${pad}" y="${H - 40}" font-family="Sora, sans-serif" font-size="11" fill="#121212">${svgEscape(letter.signature.name)}</text>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEscape(spec.title)}">
  <rect x="8" y="8" width="${W - 16}" height="${H - 16}" rx="16" fill="#ffffff" stroke="${BRAND.border}"/>
  ${rec}
  <text x="${W - pad}" y="96" text-anchor="end" font-family="Nunito Sans, sans-serif" font-size="11" fill="${BRAND.muted}">${svgEscape(dateLine)}</text>
  <text x="${pad}" y="${subjectY}" font-family="Sora, sans-serif" font-size="15" fill="#121212">${svgEscape(spec.title.length > 56 ? spec.title.slice(0, 56) + '…' : spec.title)}</text>
  ${paras}
  ${sig}
</svg>`;
  return svg.replace(/\n\s*/g, ' ').trim();
}

/**
 * Presentationens omslag, i samma uppställning som filens första bild
 * (render-pptx.ts `addCover`): helsvart yta i 16:9, stående etikett uppe till
 * höger, titeln nedtill i Sora, undertitel och datum i en kontur-pill. Fotot
 * och logotypen ryms inte i en SVG-bild — kortet i chatten ritar därför det
 * riktiga omslaget (`DeckCoverCard`); den här bilden är reserven.
 */
function renderDeckCoverPreview(spec: DocumentSpec): string {
  const H = 315;
  const x0 = 8;
  const y0 = 8;
  const w = W - 16;
  const h = H - 16;
  // 1 enhet = 1/80 av bildens bredd, som i dokumentpanelen (12 pt = 1 enhet).
  const u = w / 80;
  const left = x0 + 4.8 * u;
  const titlePt = spec.title.length > 70 ? 40 : spec.title.length > 40 ? 50 : 60;
  const size = (titlePt / 12) * u;
  const perLine = Math.max(10, Math.floor((61 * u) / (size * 0.55)));
  const lines = wrapApprox(spec.title, perLine + 2, perLine, 4);
  const pillY = y0 + h - 5.4 * u - 1.9 * u;
  const subtitle = spec.subtitle ? (spec.subtitle.length > 80 ? spec.subtitle.slice(0, 80) + '…' : spec.subtitle) : '';
  const subY = pillY - 2.6 * u;
  const lastTitleY = (subtitle ? subY - 2.4 * u : pillY - 2.6 * u);
  const titleSvg = lines
    .map(
      (l, i) =>
        `<text x="${left.toFixed(1)}" y="${(lastTitleY - (lines.length - 1 - i) * size * 1.04).toFixed(1)}" font-family="Sora, sans-serif" font-size="${size.toFixed(1)}" letter-spacing="-0.2" fill="#ffffff">${svgEscape(l)}</text>`
    )
    .join('');
  const date = new Date()
    .toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' })
    .toUpperCase();
  const pillSize = 0.75 * u;
  const pillW = date.length * pillSize * 0.95 + 3.2 * pillSize;
  const pillH = 2.5 * pillSize;
  const eyebrow = spec.eyebrow?.trim().toUpperCase().slice(0, 40) || '';
  const ex = x0 + w - 4.8 * u - 0.6 * u;
  const ey = y0 + 4.2 * u;
  const eSize = 0.92 * u;
  const eLen = eyebrow.length * eSize * 0.95;
  const eyebrowSvg = eyebrow
    ? // Stående etikett som läses nedifrån och upp, med en tunn linje under — som i filen.
      `<g transform="translate(${ex.toFixed(1)} ${ey.toFixed(1)}) rotate(-90)"><text x="0" y="${(eSize * 0.35).toFixed(1)}" text-anchor="end" font-family="Nunito Sans, sans-serif" font-size="${eSize.toFixed(1)}" letter-spacing="${(eSize * 0.33).toFixed(1)}" fill="#ffffff">${svgEscape(eyebrow)}</text><line x1="${(-(eLen + 1.4 * u)).toFixed(1)}" y1="0" x2="${(-24 * u).toFixed(1)}" y2="0" stroke="#ffffff" stroke-width="0.7"/></g>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEscape(spec.title)}">
  <rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="14" fill="${INK}"/>
  ${eyebrowSvg}
  ${titleSvg}
  ${subtitle ? `<text x="${left.toFixed(1)}" y="${subY.toFixed(1)}" font-family="Nunito Sans, sans-serif" font-size="${(1.5 * u).toFixed(1)}" fill="#e4e4e7">${svgEscape(subtitle)}</text>` : ''}
  <rect x="${left.toFixed(1)}" y="${pillY.toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="${(pillH / 2).toFixed(1)}" fill="none" stroke="#ffffff" stroke-width="0.7"/>
  <text x="${(left + pillW / 2).toFixed(1)}" y="${(pillY + pillH / 2 + pillSize * 0.36).toFixed(1)}" text-anchor="middle" font-family="Nunito Sans, sans-serif" font-size="${pillSize.toFixed(1)}" letter-spacing="${(pillSize * 0.33).toFixed(1)}" fill="#ffffff">${svgEscape(date)}</text>
</svg>`;
  return svg.replace(/\n\s*/g, ' ').trim();
}

/**
 * Kalkylbladets förhandsbild: första bladet som ett litet rutnät med
 * kolumnbokstäver, radnummer och de UTRÄKNADE värdena (§ 70) — samma tal som
 * panelen och filen visar. Högst sex kolumner och åtta rader.
 */
function renderSheetPreview(spec: DocumentSpec): string {
  const H = 340;
  const pad = 22;
  const sheets = normalizeSheets(spec.sheets ?? [], 12);
  const sheet = sheets[0];
  const accent = accentTheme(spec.accent).base;
  const title = spec.title.length > 58 ? spec.title.slice(0, 58) + '…' : spec.title;
  const gridX = pad;
  const gridY = 66;
  const gridW = W - pad * 2;
  const rowHeadW = 26;
  const rowH = 24;
  let grid = '';
  if (sheet) {
    const calc = new SheetCalc(sheets);
    const cols = Math.max(1, Math.min(6, gridColCount(sheet)));
    const rows = Math.max(1, Math.min(8, gridRowCount(sheet)));
    const cw = (gridW - rowHeadW) / cols;
    const maxChars = Math.max(4, Math.floor(cw / 6.2));
    const head = hasHeader(sheet);
    // Kolumnbokstäver.
    grid += `<rect x="${gridX}" y="${gridY}" width="${gridW}" height="${rowH - 6}" fill="#f4f4f5"/>`;
    for (let c = 0; c < cols; c++) {
      grid += `<text x="${(gridX + rowHeadW + c * cw + cw / 2).toFixed(1)}" y="${gridY + 13}" text-anchor="middle" font-family="Nunito Sans, sans-serif" font-size="9" fill="${MUTED}">${colName(c)}</text>`;
    }
    const y0 = gridY + rowH - 6;
    for (let r = 0; r < rows; r++) {
      const y = y0 + r * rowH;
      const isHead = head && r === 0;
      if (isHead) grid += `<rect x="${gridX + rowHeadW}" y="${y}" width="${gridW - rowHeadW}" height="${rowH}" fill="${accent}"/>`;
      grid += `<rect x="${gridX}" y="${y}" width="${rowHeadW}" height="${rowH}" fill="#f4f4f5"/>`;
      grid += `<text x="${gridX + rowHeadW / 2}" y="${y + 16}" text-anchor="middle" font-family="Nunito Sans, sans-serif" font-size="9" fill="${MUTED}">${r + 1}</text>`;
      for (let c = 0; c < cols; c++) {
        const raw = calc.display(0, r, c);
        if (!raw) continue;
        const text = raw.length > maxChars ? raw.slice(0, maxChars - 1) + '…' : raw;
        const right = !isHead && calc.kind(0, r, c) === 'number';
        const style = calc.style(0, r, c);
        const x = right ? gridX + rowHeadW + (c + 1) * cw - 7 : gridX + rowHeadW + c * cw + 7;
        const weight = isHead || style?.bold ? ' font-weight="700"' : '';
        const family = isHead ? 'Sora, sans-serif' : 'Nunito Sans, sans-serif';
        grid += `<text x="${x.toFixed(1)}" y="${y + 16}" text-anchor="${right ? 'end' : 'start'}" font-family="${family}" font-size="10.5"${weight} fill="${isHead ? '#ffffff' : INK}">${svgEscape(text)}</text>`;
      }
      grid += `<line x1="${gridX}" y1="${y + rowH}" x2="${gridX + gridW}" y2="${y + rowH}" stroke="${RULE}"/>`;
    }
    for (let c = 0; c <= cols; c++) {
      const x = gridX + rowHeadW + c * cw;
      grid += `<line x1="${x.toFixed(1)}" y1="${gridY}" x2="${x.toFixed(1)}" y2="${y0 + rows * rowH}" stroke="${RULE}"/>`;
    }
    grid += `<rect x="${gridX}" y="${gridY}" width="${gridW}" height="${rowH - 6 + rows * rowH}" fill="none" stroke="${RULE}"/>`;
  }
  // Bladflikar nedtill.
  let tabs = '';
  let tx = pad;
  for (const [i, s] of sheets.slice(0, 4).entries()) {
    const name = s.name.length > 16 ? s.name.slice(0, 15) + '…' : s.name;
    const tw = name.length * 6 + 18;
    if (tx + tw > W - pad) break;
    tabs += `<rect x="${tx}" y="${H - 40}" width="${tw}" height="18" rx="4" fill="${i === 0 ? '#ffffff' : '#f4f4f5'}" stroke="${RULE}"/>`;
    tabs += `<text x="${tx + tw / 2}" y="${H - 27.5}" text-anchor="middle" font-family="Nunito Sans, sans-serif" font-size="9.5" fill="${i === 0 ? INK : MUTED}">${svgEscape(name)}</text>`;
    tx += tw + 6;
  }
  const more = sheets.length > 4 ? `<text x="${tx + 2}" y="${H - 27.5}" font-family="Nunito Sans, sans-serif" font-size="9.5" fill="${MUTED}">+${sheets.length - 4}</text>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEscape(spec.title)}">
  <clipPath id="clip"><rect x="8" y="8" width="${W - 16}" height="${H - 16}" rx="14"/></clipPath>
  <g clip-path="url(#clip)">
    <rect x="8" y="8" width="${W - 16}" height="${H - 16}" fill="#ffffff"/>
    ${spaced('Kalkylblad', pad, 30, 8, MUTED)}
    <text x="${pad}" y="52" font-family="Sora, sans-serif" font-size="16" fill="${INK}">${svgEscape(title)}</text>
    ${grid}
    <rect x="8" y="${H - 50}" width="${W - 16}" height="42" fill="#ffffff"/>
    <line x1="8" y1="${H - 50}" x2="${W - 8}" y2="${H - 50}" stroke="${RULE}"/>
    ${tabs}${more}
  </g>
  <rect x="8.5" y="8.5" width="${W - 17}" height="${H - 17}" rx="14" fill="none" stroke="${RULE}"/>
</svg>`;
  return svg.replace(/\n\s*/g, ' ').trim();
}

export function renderPreviewSvg(spec: DocumentSpec): string {
  if (spec.letter) return renderLetterPreview(spec);
  if (spec.kind === 'pptx') return renderDeckCoverPreview(spec);
  if (spec.kind === 'xlsx') return renderSheetPreview(spec);
  // Samma formspråk som dokumenten: svart omslag (foto i själva filen), vit
  // text, versal etikett, Sora i normal vikt; innehållet på vitt med EN accent.
  const dark = spec.theme === 'dark';
  const accent = dark ? '#00a8de' : accentTheme(spec.accent).base;
  const H = 340;
  const pad = 28;
  const fg = dark ? '#f2f2f2' : INK;

  const titleLines = wrapApprox(spec.title, 46, 36, 2);
  // En titel på två rader får ett högre omslag och börjar högre upp, så den
  // varken krockar med undertiteln eller med wordmarken.
  const extra = titleLines.length > 1 ? 24 : 0;
  const bandH = 132 + extra;
  const lineH = 27;
  const titleY = bandH - 58 - (titleLines.length - 1) * lineH;
  const titleSvg = titleLines
    .map((l, i) => `<text x="${pad}" y="${titleY + i * lineH}" font-family="Sora, sans-serif" font-size="23" fill="#ffffff">${svgEscape(l)}</text>`)
    .join('');
  const subtitle = spec.subtitle
    ? `<text x="${pad}" y="${bandH - 14}" font-family="Nunito Sans, sans-serif" font-size="12" fill="#e4e4e7">${svgEscape(spec.subtitle.length > 70 ? spec.subtitle.slice(0, 70) + '…' : spec.subtitle)}</text>`
    : '';

  const bodyY = bandH + 30;
  let body = '';
  const kpis = firstKpis(spec);
  const chart = firstChart(spec);
  const bullets = firstBullets(spec);
  if (kpis) body = kpiRow(kpis, pad, bodyY, W - pad * 2, fg);
  else if (chart) body = miniChart(chart, pad, bodyY, W - pad * 2, H - bodyY - 30, accent);
  else if (bullets) body = bulletLines(bullets, pad, bodyY + 16, fg);
  else body = [0, 1, 2].map((i) => `<line x1="${pad}" y1="${bodyY + i * 24}" x2="${W - pad}" y2="${bodyY + i * 24}" stroke="${RULE}"/>`).join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${svgEscape(spec.title)}">
  <clipPath id="clip"><rect x="8" y="8" width="${W - 16}" height="${H - 16}" rx="14"/></clipPath>
  <g clip-path="url(#clip)">
    <rect x="8" y="8" width="${W - 16}" height="${H - 16}" fill="${dark ? INK : '#ffffff'}"/>
    <rect x="8" y="8" width="${W - 16}" height="${bandH}" fill="${INK}"/>
    ${spec.eyebrow?.trim() ? spaced(spec.eyebrow.trim(), W - pad, 38, 8, '#e4e4e7', 'end') : ''}
    ${titleSvg}
    ${subtitle}
    ${body}
  </g>
  <rect x="8.5" y="8.5" width="${W - 17}" height="${H - 17}" rx="14" fill="none" stroke="${RULE}"/>
</svg>`;
  return svg.replace(/\n\s*/g, ' ').trim();
}
