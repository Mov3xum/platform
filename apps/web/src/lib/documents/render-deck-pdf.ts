import {
  PDFDocument,
  StandardFonts,
  LineCapStyle,
  clip,
  degrees,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setCharacterSpacing,
  type PDFFont,
  type PDFImage,
  type PDFPage
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type pptxgen from 'pptxgenjs';
import type { DocumentSpec } from './types';
import { FONT_HEADING, rgb01, roundedRectPath } from './brand';
import { loadPdfFonts, resolveLogos } from './assets';
import { niceMax } from './chart-design';
import { formatChartValue } from './deck-layout';
import { buildDeck, DECK_SIZE_IN } from './render-pptx';
import type { DeckBackend, DeckChartSeries, DeckSlide } from './deck-canvas';
import { pointsToSvgPath } from './deck-shapes';

// Presentationen som PDF, bild för bild (§ 66). Ingen egen layout: bildernas
// uppställning ritas av SAMMA kod som PowerPoint-filen (`buildDeck` i
// render-pptx.ts) — den här filen är bara en ritare som tar emot samma
// anrop (text, former, bilder, tabeller, diagram i tum och punkter) och ritar
// dem på en PDF-sida med pdf-lib. Ren JS, ingen headless browser, inga
// nätverksanrop.
//
// Text mäts med typsnittens riktiga mått (PowerPoint mäter själv), så
// radbrytningar kan skilja något mot PowerPoint-filen. En text som inte ryms
// i sin ruta krymps i stället för att rinna över nästa block.

const IN = 72;
const PAGE_W = DECK_SIZE_IN.w * IN;
const PAGE_H = DECK_SIZE_IN.h * IN;

/** Radhöjd per typsnitt — samma antaganden som layoutens höjdberäkningar. */
const LH_HEADING = 1.14;
const LH_BODY = 1.2;

type RGB = { r: number; g: number; b: number };
const col = (c: RGB) => rgb(c.r, c.g, c.b);
const hexColor = (c: string | undefined, fallback = '121212'): RGB => rgb01(`#${(c || fallback).replace(/^#/, '')}`);

interface Fonts {
  body: PDFFont;
  bold: PDFFont;
  heading: PDFFont;
  unicode: boolean;
}

interface Style {
  font: PDFFont;
  size: number;
  color: RGB;
  spacing: number;
  heading: boolean;
}

interface Seg {
  text: string;
  style: Style;
  width: number;
}

interface Line {
  segs: Seg[];
  width: number;
  height: number;
  /** Avstånd från radens överkant till baslinjen. */
  baseline: number;
  spaceAfter: number;
}

interface Para {
  runs: Array<{ text: string; style: Style }>;
  spaceAfter: number;
}

function winAnsi(s: string): string {
  return s
    .replace(/[—–]/g, '-')
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, '');
}

function dataOf(raw: string | undefined): { mime: string; bytes: Buffer } | null {
  const m = /^(?:data:)?(image\/(?:png|jpe?g));base64,(.+)$/s.exec(raw || '');
  if (!m) return null;
  return { mime: m[1], bytes: Buffer.from(m[2], 'base64') };
}

class PdfDeck implements DeckBackend {
  private masters = new Map<string, pptxgen.SlideMasterProps>();
  private ops: Array<() => Promise<void> | void> = [];
  private images = new Map<string, Promise<PDFImage | null>>();
  private charsets = new Map<PDFFont, Set<number>>();
  private slideNo = 0;
  private pdf: PDFDocument;
  private fonts: Fonts;

  constructor(pdf: PDFDocument, fonts: Fonts) {
    this.pdf = pdf;
    this.fonts = fonts;
  }

  defineSlideMaster(props: pptxgen.SlideMasterProps): void {
    this.masters.set(props.title, props);
  }

  addSlide(props?: { masterName?: string }): DeckSlide {
    const page = this.pdf.addPage([PAGE_W, PAGE_H]);
    this.slideNo += 1;
    const slide = new PdfSlide(this, page);
    const master = props?.masterName ? this.masters.get(props.masterName) : undefined;
    const bg = master?.background && 'color' in master.background ? master.background.color : undefined;
    if (bg) {
      const color = hexColor(bg);
      this.push(() => page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: col(color) }));
    }
    for (const obj of master?.objects ?? []) {
      if ('image' in obj) slide.addImage(obj.image);
      else if ('text' in obj) slide.addText(obj.text.text ?? '', obj.text.options);
      else if ('rect' in obj) slide.addShape('rect', obj.rect);
      else if ('line' in obj) slide.addShape('line', obj.line);
    }
    if (master?.slideNumber) slide.addText(String(this.slideNo), { ...master.slideNumber, valign: 'middle' });
    return slide;
  }

  push(op: () => Promise<void> | void) {
    this.ops.push(op);
  }

  /** Ritar allt i den ordning det lades till (bilder bäddas in vid behov). */
  async flush(): Promise<void> {
    for (const op of this.ops) await op();
    this.ops = [];
  }

  image(data: string | undefined): Promise<PDFImage | null> {
    const key = data || '';
    let hit = this.images.get(key);
    if (!hit) {
      const parsed = dataOf(data);
      hit = parsed
        ? (parsed.mime === 'image/png' ? this.pdf.embedPng(parsed.bytes) : this.pdf.embedJpg(parsed.bytes)).catch(() => null)
        : Promise.resolve(null);
      this.images.set(key, hit);
    }
    return hit;
  }

  /** Text som typsnittet kan rita: okända tecken tas bort i stället för att bli tomma rutor. */
  clean(text: string, font: PDFFont): string {
    const s = String(text ?? '').replace(/\t/g, '  ').replace(/[​-‍﻿]/g, '');
    if (!this.fonts.unicode) return winAnsi(s);
    let set = this.charsets.get(font);
    if (!set) {
      set = new Set(font.getCharacterSet());
      this.charsets.set(font, set);
    }
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0) ?? 0;
      if (ch === '\n' || ch === ' ' || set.has(cp)) out += ch;
      else if (cp === 0x2212 && set.has(0x2d)) out += '-';
    }
    return out;
  }

  style(o: { fontFace?: string; bold?: boolean; fontSize?: number; color?: string; charSpacing?: number }, base?: Style): Style {
    const heading = o.fontFace ? o.fontFace === FONT_HEADING : (base?.heading ?? false);
    const bold = o.bold ?? (base ? base.font === this.fonts.bold : false);
    return {
      font: heading ? this.fonts.heading : bold ? this.fonts.bold : this.fonts.body,
      size: o.fontSize ?? base?.size ?? 12,
      color: o.color ? hexColor(o.color) : (base?.color ?? hexColor('121212')),
      spacing: o.charSpacing ?? base?.spacing ?? 0,
      heading
    };
  }
}

function widthOf(text: string, s: Style, scale: number): number {
  return s.font.widthOfTextAtSize(text, s.size * scale) + s.spacing * scale * Array.from(text).length;
}

/** Bryter styckena i rader som ryms på bredden `maxW` (punkter). */
function layout(paras: Para[], maxW: number, scale: number, lsm: number): Line[] {
  const lines: Line[] = [];
  for (const para of paras) {
    let segs: Seg[] = [];
    let width = 0;
    const flush = (spaceAfter: number) => {
      // En tom rad får styckets grundstil som höjd.
      const styles = segs.length ? segs.map((s) => s.style) : para.runs.slice(0, 1).map((r) => r.style);
      let height = 0;
      let baseline = 0;
      for (const st of styles) {
        const size = st.size * scale;
        const h = size * (st.heading ? LH_HEADING : LH_BODY) * lsm;
        const full = st.font.heightAtSize(size);
        const asc = st.font.heightAtSize(size, { descender: false });
        if (h > height) {
          height = h;
          baseline = (h - full) / 2 + asc;
        }
      }
      lines.push({ segs, width, height, baseline, spaceAfter });
      segs = [];
      width = 0;
    };
    const add = (text: string, style: Style) => {
      const last = segs[segs.length - 1];
      if (last && last.style === style) {
        last.text += text;
        last.width = widthOf(last.text, style, scale);
      } else {
        segs.push({ text, style, width: widthOf(text, style, scale) });
      }
      width = segs.reduce((a, s) => a + s.width, 0);
    };
    for (const run of para.runs) {
      const parts = run.text.split(/(\s+)/).filter((p) => p.length > 0);
      for (const part of parts) {
        if (/^\s+$/.test(part)) {
          if (part.includes('\n')) {
            flush(0);
            continue;
          }
          // Mellanrum först på en rad ritas inte.
          if (segs.length) add(' ', run.style);
          continue;
        }
        let word = part;
        if (segs.length && width + widthOf(word, run.style, scale) > maxW) {
          // Radbryt före ordet — släpp mellanrummet som stod sist på raden.
          const last = segs[segs.length - 1];
          if (last.text.endsWith(' ')) {
            last.text = last.text.slice(0, -1);
            last.width = widthOf(last.text, last.style, scale);
            width = segs.reduce((a, s) => a + s.width, 0);
          }
          flush(0);
        }
        // Ett ord som är bredare än hela raden delas tecken för tecken.
        while (widthOf(word, run.style, scale) > maxW && Array.from(word).length > 1) {
          const chars = Array.from(word);
          let n = chars.length - 1;
          while (n > 1 && widthOf(chars.slice(0, n).join(''), run.style, scale) > maxW) n -= 1;
          add(chars.slice(0, n).join(''), run.style);
          flush(0);
          word = chars.slice(n).join('');
        }
        add(word, run.style);
      }
    }
    const last = segs[segs.length - 1];
    if (last && last.text.endsWith(' ')) {
      last.text = last.text.slice(0, -1);
      last.width = widthOf(last.text, last.style, scale);
      width = segs.reduce((a, s) => a + s.width, 0);
    }
    flush(para.spaceAfter * scale);
  }
  return lines;
}

const totalHeight = (lines: Line[]) => lines.reduce((a, l) => a + l.height + l.spaceAfter, 0);

class PdfSlide implements DeckSlide {
  private deck: PdfDeck;
  private page: PDFPage;

  constructor(deck: PdfDeck, page: PDFPage) {
    this.deck = deck;
    this.page = page;
  }

  private drawSeg(text: string, x: number, baselineTop: number, s: Style, scale: number, rotate = 0) {
    if (!text) return;
    const size = s.size * scale;
    const spacing = s.spacing * scale;
    if (spacing) this.page.pushOperators(pushGraphicsState(), setCharacterSpacing(spacing));
    this.page.drawText(text, {
      x,
      y: PAGE_H - baselineTop,
      size,
      font: s.font,
      color: col(s.color),
      ...(rotate ? { rotate: degrees(rotate) } : {})
    });
    if (spacing) this.page.pushOperators(popGraphicsState());
  }

  addText(text: string | pptxgen.TextProps[], options: pptxgen.TextPropsOptions = {}): unknown {
    const o = options;
    const base = this.deck.style(o);
    const lsm = o.lineSpacingMultiple ?? 1;
    const raw: pptxgen.TextProps[] = typeof text === 'string' ? [{ text }] : text;
    const paras: Para[] = [];
    let cur: Para = { runs: [], spaceAfter: 0 };
    for (const r of raw) {
      const ro = r.options ?? {};
      const style = this.deck.style(ro, base);
      cur.runs.push({ text: this.deck.clean(r.text ?? '', style.font), style });
      if (ro.breakLine) {
        cur.spaceAfter = ro.paraSpaceAfter ?? 0;
        paras.push(cur);
        cur = { runs: [], spaceAfter: 0 };
      }
    }
    if (cur.runs.length) paras.push(cur);
    if (!paras.length) return this;

    const x = Number(o.x ?? 0) * IN;
    const y = Number(o.y ?? 0) * IN;
    const w = Number(o.w ?? DECK_SIZE_IN.w) * IN;
    const h = Number(o.h ?? 0) * IN;

    // Stående etikett: en rad, roterad kring rutans mitt så att den läses nedifrån och upp.
    if (o.rotate) {
      const s = paras[0].runs[0].style;
      const line = paras.flatMap((p) => p.runs.map((r) => r.text)).join(' ');
      const tw = widthOf(line, s, 1);
      const cx = x + w / 2;
      const cyTop = y + h / 2;
      this.deck.push(() => this.drawSeg(line, cx + s.size * 0.35, cyTop + tw / 2, s, 1, 90));
      return this;
    }

    // Krymp text som inte ryms: alltid för rutor märkta `fit`, annars bara
    // vid tydligt överskott (PowerPoint låter texten rinna över — en PDF kan
    // inte rättas i efterhand).
    const shrink = o.fit === 'shrink';
    let scale = 1;
    let lines = layout(paras, w, scale, lsm);
    if (h > 0) {
      const tolerance = shrink ? 2 : h * 0.18 + 4;
      const floor = shrink ? 0.5 : 0.72;
      while (totalHeight(lines) > h + tolerance && scale > floor) {
        scale = Math.max(floor, scale - 0.06);
        lines = layout(paras, w, scale, lsm);
      }
    }
    const total = totalHeight(lines);
    const top = o.valign === 'middle' ? y + (h - total) / 2 : o.valign === 'bottom' ? y + h - total : y;
    const align = o.align ?? 'left';
    const used = scale;
    this.deck.push(() => {
      let ly = top;
      for (const line of lines) {
        let lx = align === 'center' ? x + (w - line.width) / 2 : align === 'right' ? x + w - line.width : x;
        for (const seg of line.segs) {
          this.drawSeg(seg.text, lx, ly + line.baseline, seg.style, used);
          lx += seg.width;
        }
        ly += line.height + line.spaceAfter;
      }
    });
    return this;
  }

  addShape(shapeName: pptxgen.SHAPE_NAME | 'custGeom', options: pptxgen.ShapeProps = {}): unknown {
    const o = options;
    const x = Number(o.x ?? 0) * IN;
    const y = Number(o.y ?? 0) * IN;
    const w = Number(o.w ?? 0) * IN;
    const h = Number(o.h ?? 0) * IN;
    const fill = o.fill?.color ? hexColor(o.fill.color) : null;
    const opacity = o.fill?.transparency !== undefined ? 1 - Math.max(0, Math.min(100, o.fill.transparency)) / 100 : undefined;
    const stroke = o.line && o.line.type !== 'none' && o.line.color ? hexColor(o.line.color) : null;
    const strokeW = o.line?.width ?? 0.75;
    if (shapeName === 'line') {
      if (!stroke) return this;
      this.deck.push(() =>
        this.page.drawLine({
          start: { x, y: PAGE_H - y },
          end: { x: x + w, y: PAGE_H - (y + h) },
          thickness: strokeW,
          color: col(stroke)
        })
      );
      return this;
    }
    if (shapeName === 'custGeom') {
      // Egen form (§ 67): punkterna står i tum från formens övre vänstra hörn.
      const d = pointsToSvgPath((o.points ?? []) as unknown as Array<Record<string, unknown>>, IN);
      if (!d) return this;
      this.deck.push(() =>
        this.page.drawSvgPath(d, {
          x,
          y: PAGE_H - y,
          color: fill ? col(fill) : undefined,
          opacity,
          borderColor: stroke ? col(stroke) : undefined,
          borderWidth: stroke ? strokeW : 0
        })
      );
      return this;
    }
    if (shapeName === 'roundRect') {
      const r = Number(o.rectRadius ?? 0) * IN;
      this.deck.push(() =>
        this.page.drawSvgPath(roundedRectPath(w, h, r), {
          x,
          y: PAGE_H - y,
          color: fill ? col(fill) : undefined,
          opacity,
          borderColor: stroke ? col(stroke) : undefined,
          borderWidth: stroke ? strokeW : 0
        })
      );
      return this;
    }
    this.deck.push(() =>
      this.page.drawRectangle({
        x,
        y: PAGE_H - (y + h),
        width: w,
        height: h,
        color: fill ? col(fill) : undefined,
        opacity,
        borderColor: stroke ? col(stroke) : undefined,
        borderWidth: stroke ? strokeW : 0
      })
    );
    return this;
  }

  addImage(options: pptxgen.ImageProps): unknown {
    const o = options;
    const x = Number(o.x ?? 0) * IN;
    const y = Number(o.y ?? 0) * IN;
    const w = Number(o.w ?? 0) * IN;
    const h = Number(o.h ?? 0) * IN;
    const crop = o.sizing && o.sizing.type === 'crop' ? o.sizing : null;
    this.deck.push(async () => {
      const img = await this.deck.image(o.data);
      if (!img) return;
      if (!crop) {
        // `transparency` (0–100) = svag bild, t.ex. logotypen som mönster (§ 67).
        const t = Number((o as { transparency?: number }).transparency ?? 0);
        const opacity = t > 0 ? 1 - Math.min(100, t) / 100 : undefined;
        this.page.drawImage(img, { x, y: PAGE_H - (y + h), width: w, height: h, ...(opacity !== undefined ? { opacity } : {}) });
        return;
      }
      // Beskuren bild: rutan (crop.w × crop.h) står på (x, y); bilden i full
      // storlek (w × h) är förskjuten med crop.x/crop.y bakom rutan.
      const bw = Number(crop.w ?? 0) * IN;
      const bh = Number(crop.h ?? 0) * IN;
      const ox = Number(crop.x ?? 0) * IN;
      const oy = Number(crop.y ?? 0) * IN;
      this.page.pushOperators(pushGraphicsState(), rectangle(x, PAGE_H - (y + bh), bw, bh), clip(), endPath());
      this.page.drawImage(img, { x: x - ox, y: PAGE_H - (y - oy + h), width: w, height: h });
      this.page.pushOperators(popGraphicsState());
    });
    return this;
  }

  addTable(tableRows: pptxgen.TableRow[], options: pptxgen.TableProps = {}): unknown {
    const o = options;
    const x0 = Number(o.x ?? 0) * IN;
    const y0 = Number(o.y ?? 0) * IN;
    const colW = (Array.isArray(o.colW) ? o.colW : []).map((c) => Number(c) * IN);
    const rowH = Array.isArray(o.rowH) ? o.rowH.map((r) => Number(r) * IN) : [];
    const defaultRowH = typeof o.rowH === 'number' ? o.rowH * IN : 0.4 * IN;
    let y = y0;
    tableRows.forEach((row, ri) => {
      const rh = rowH[ri] ?? defaultRowH;
      let x = x0;
      row.forEach((cell, ci) => {
        const cw = colW[ci] ?? (Number(o.w ?? 0) * IN) / Math.max(1, row.length);
        const co = cell.options ?? {};
        const style = this.deck.style(co);
        const margin = Array.isArray(co.margin) ? co.margin.map((m) => Number(m) * IN) : [0, 0, 0, 0];
        const [, mr = 0, mb = 0, ml = 0] = margin;
        const innerW = Math.max(4, cw - ml - mr);
        let text = this.deck.clean(typeof cell.text === 'string' ? cell.text : '', style.font).replace(/\n/g, ' ');
        if (widthOf(text, style, 1) > innerW) {
          while (text && widthOf(`${text}…`, style, 1) > innerW) text = text.slice(0, -1);
          text = text ? `${this.deck.clean(`${text}…`, style.font)}` : '';
        }
        const tw = widthOf(text, style, 1);
        const full = style.font.heightAtSize(style.size);
        const asc = style.font.heightAtSize(style.size, { descender: false });
        const baseline = co.valign === 'bottom' ? y + rh - mb - (full - asc) : y + (rh - mb - full) / 2 + asc;
        const tx = co.align === 'right' ? x + cw - mr - tw : co.align === 'center' ? x + ml + (innerW - tw) / 2 : x + ml;
        const cx = x;
        const border = Array.isArray(co.border) ? co.border[2] : undefined;
        const rule = border && border.type !== 'none' && border.color ? { color: hexColor(border.color), pt: border.pt ?? 0.75 } : null;
        const bottom = y + rh;
        this.deck.push(() => {
          this.drawSeg(text, tx, baseline, style, 1);
          if (rule) {
            this.page.drawLine({
              start: { x: cx, y: PAGE_H - bottom },
              end: { x: cx + cw, y: PAGE_H - bottom },
              thickness: rule.pt,
              color: col(rule.color)
            });
          }
        });
        x += cw;
      });
      y += rh;
    });
    return this;
  }

  /** Linje-, yt- och (täta) stapeldiagram — det layouten lämnar åt ett "riktigt" diagram. */
  addChart(type: 'area' | 'bar' | 'line', data: DeckChartSeries[], options: pptxgen.IChartOpts = {}): unknown {
    const o = options;
    const x = Number(o.x ?? 0) * IN;
    const y = Number(o.y ?? 0) * IN;
    const w = Number(o.w ?? 0) * IN;
    const h = Number(o.h ?? 0) * IN;
    const colors = (o.chartColors ?? ['121212']).map((c) => hexColor(c));
    const grid = hexColor(typeof o.valGridLine?.color === 'string' ? o.valGridLine.color : 'E4E4E7');
    const catStyle = this.deck.style({ fontSize: o.catAxisLabelFontSize ?? 11, color: o.catAxisLabelColor ?? '3F3F46' });
    const valStyle = this.deck.style({ fontSize: o.valAxisLabelFontSize ?? 10, color: o.valAxisLabelColor ?? '76767E' });
    const cats = data[0]?.labels ?? [];
    const n = Math.max(1, cats.length);
    const stacked = o.barGrouping === 'stacked' && data.length > 1;
    const all = data.flatMap((s) => s.values.map((v) => (Number.isFinite(v) ? v : 0)));
    const totals = cats.map((_, i) => data.reduce((a, s) => a + Math.max(0, s.values[i] ?? 0), 0));
    const hi = niceMax(Math.max(1e-9, ...(stacked && type !== 'line' ? totals : all)));
    const lo = Math.min(0, ...all) < 0 ? -niceMax(Math.abs(Math.min(...all))) : 0;
    const decimals = hi - lo < 10 && all.some((v) => !Number.isInteger(v)) ? 1 : 0;

    const axisW = 0.62 * IN;
    const labelH = 0.34 * IN;
    const px = x + axisW;
    const pw = w - axisW;
    const pTop = y + 6;
    const pBottom = y + h - labelH;
    const ph = pBottom - pTop;
    if (pw <= 10 || ph <= 10) return this;
    const yOf = (v: number) => pBottom - ((v - lo) / (hi - lo)) * ph;
    const xOf = (i: number) => (type === 'bar' ? px + (pw * (i + 0.5)) / n : n === 1 ? px + pw / 2 : px + (pw * i) / (n - 1));
    const opacity = type === 'area' ? Math.max(0.05, Math.min(1, (o.chartColorsOpacity ?? 30) / 100)) : 1;
    const lineW = Number(o.lineSize ?? 3);

    this.deck.push(() => {
      const page = this.page;
      for (let g = 0; g <= 4; g++) {
        const v = lo + ((hi - lo) * g) / 4;
        const gy = yOf(v);
        page.drawLine({ start: { x: px, y: PAGE_H - gy }, end: { x: px + pw, y: PAGE_H - gy }, thickness: 0.75, color: col(grid) });
        const label = this.deck.clean(formatChartValue(v, decimals), valStyle.font);
        const lw = widthOf(label, valStyle, 1);
        this.drawSeg(label, px - 8 - lw, gy + valStyle.size * 0.35, valStyle, 1);
      }
      if (type === 'bar') {
        const band = pw / n;
        const group = Math.min(band * 0.7, 0.9 * IN);
        const bw = stacked ? group : group / Math.max(1, data.length);
        cats.forEach((_, ci) => {
          let stackTop = yOf(0);
          data.forEach((s, si) => {
            const v = Math.max(0, s.values[ci] ?? 0);
            const bh = Math.max(1, yOf(0) - yOf(v));
            const bx = px + ci * band + (band - group) / 2 + (stacked ? 0 : si * bw);
            const top = stacked ? stackTop - bh : yOf(0) - bh;
            page.drawSvgPath(roundedRectPath(Math.max(1.5, bw - 1.5), bh, Math.min(3, bw / 2, bh / 2)), {
              x: bx,
              y: PAGE_H - top,
              color: col(colors[si % colors.length])
            });
            if (stacked) stackTop -= bh;
          });
        });
      } else {
        data.forEach((s, si) => {
          const c = colors[si % colors.length];
          const pts = s.values.map((v, i) => ({ x: xOf(i), y: yOf(Number.isFinite(v) ? v : 0) }));
          if (!pts.length) return;
          if (type === 'area' && pts.length > 1) {
            const d =
              `M 0 ${(yOf(lo) - pts[0].y).toFixed(2)} ` +
              pts.map((p) => `L ${(p.x - pts[0].x).toFixed(2)} ${(p.y - pts[0].y).toFixed(2)}`).join(' ') +
              ` L ${(pts[pts.length - 1].x - pts[0].x).toFixed(2)} ${(yOf(lo) - pts[0].y).toFixed(2)} Z`;
            page.drawSvgPath(d, { x: pts[0].x, y: PAGE_H - pts[0].y, color: col(c), opacity });
          }
          for (let i = 1; i < pts.length; i++) {
            page.drawLine({
              start: { x: pts[i - 1].x, y: PAGE_H - pts[i - 1].y },
              end: { x: pts[i].x, y: PAGE_H - pts[i].y },
              thickness: type === 'area' ? Math.min(2, lineW) : lineW,
              color: col(c),
              lineCap: LineCapStyle.Round
            });
          }
        });
      }
      // Baslinje och kategorier — högst ett dussin etiketter så de inte krockar.
      page.drawLine({ start: { x: px, y: PAGE_H - pBottom }, end: { x: px + pw, y: PAGE_H - pBottom }, thickness: 0.75, color: col(grid) });
      const step = Math.max(1, Math.ceil(n / 12));
      const room = (pw / n) * step - 6;
      cats.forEach((cat, i) => {
        if (i % step !== 0) return;
        let label = this.deck.clean(cat, catStyle.font);
        while (label.length > 1 && widthOf(label, catStyle, 1) > room) label = label.slice(0, -1);
        const lw = widthOf(label, catStyle, 1);
        const cx = Math.max(px, Math.min(px + pw - lw, xOf(i) - lw / 2));
        this.drawSeg(label, cx, pBottom + catStyle.size + 6, catStyle, 1);
      });
    });
    return this;
  }

  addNotes(): unknown {
    // Talarmanuset hör till den som presenterar — det följer inte med i PDF:en.
    return this;
  }
}

/** Presentationen som PDF: en sida per bild, samma uppställning som PowerPoint-filen. */
export async function renderDeckPdf(spec: DocumentSpec): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(spec.title);
  pdf.setCreator('Movexum OS');
  pdf.setProducer('Movexum OS');
  if (spec.author) pdf.setAuthor(spec.author);

  let fonts: Fonts | null = null;
  const files = await loadPdfFonts();
  if (files) {
    try {
      fonts = {
        body: await pdf.embedFont(files.regular, { subset: true }),
        bold: await pdf.embedFont(files.bold, { subset: true }),
        heading: await pdf.embedFont(files.heading, { subset: true }),
        unicode: true
      };
    } catch {
      fonts = null;
    }
  }
  if (!fonts) {
    const body = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    fonts = { body, bold, heading: body, unicode: false };
  }

  const deck = new PdfDeck(pdf, fonts);
  buildDeck(deck, spec, await resolveLogos(spec));
  await deck.flush();
  return Buffer.from(await pdf.save());
}
