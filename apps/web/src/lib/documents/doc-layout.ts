import type {
  CalloutSpec,
  ChartSpec,
  DocumentSpec,
  KpiSpec,
  QuoteSpec,
  SectionSpec,
  SheetSpec,
  SlideBlockKey,
  SlideSpec,
  TableSpec
} from './types';

// Layoutregler och standardinnehåll för dokumentpanelen (§ 64). Ren modul:
// samma val som renderarna gör (render-pptx.ts) uttryckta som data, så det
// man ser i chatten har samma uppställning som den nedladdade filen.
// Enhetstestad i doc-layout.test.ts.

/** Hur en bild ställs upp — speglar addContentSlide i render-pptx.ts. */
export type SlideVariant = 'section' | 'quote' | 'split' | 'chart-split' | 'stack';

export function isAgendaSlide(s: SlideSpec): boolean {
  return !!s.bullets?.length || /^(agenda|innehåll|dagordning)\b/i.test(s.heading || '');
}

export function slideVariant(s: SlideSpec): SlideVariant {
  if (s.layout === 'section' || s.layout === 'title') return 'section';
  const bullets = s.bullets ?? [];
  const hasChart = !!s.chart;
  const hasTable = !!(s.table && s.table.columns.length > 0);
  const hasKpis = !!(s.kpis && s.kpis.length);
  if (s.quote && !bullets.length && !hasKpis && !hasChart && !hasTable && !s.callout) return 'quote';
  if (bullets.length && bullets.length <= 6 && !hasChart && !hasTable && !hasKpis && !s.quote) return 'split';
  if (hasChart && bullets.length && !hasTable && !hasKpis) return 'chart-split';
  return 'stack';
}

export interface SlideContext {
  /** Etiketten ovanför rubriken: pågående sektion, annars dokumentets etikett. */
  label: string;
  /** "Del 01" / "Agenda" på sektionsbilder. */
  sectionLabel: string;
}

/** Sektionsräkning och etiketter per bild, i samma ordning som renderaren går. */
export function slideContexts(spec: DocumentSpec): SlideContext[] {
  let section: string | null = null;
  let no = 0;
  const eyebrow = (spec.eyebrow || '').trim();
  return (spec.slides ?? []).map((s) => {
    if (slideVariant(s) === 'section') {
      if (isAgendaSlide(s)) return { label: '', sectionLabel: 'Agenda' };
      no += 1;
      section = s.heading || null;
      return { label: '', sectionLabel: `Del ${String(no).padStart(2, '0')}` };
    }
    return { label: section || eyebrow, sectionLabel: '' };
  });
}

/** Rubrikstorlek (pt) på omslaget — samma trappa som renderaren. */
export function coverTitlePt(title: string): number {
  return title.length > 70 ? 40 : title.length > 40 ? 50 : 60;
}

export function quotePt(text: string): number {
  return text.length > 220 ? 26 : text.length > 120 ? 32 : 40;
}

// ── Standardinnehåll för nya delar ────────────────────────────────────────
// Tydliga platshållare — aldrig påhittade siffror. Validatorn släpper en bild
// utan innehåll, så varje ny bild får något att skriva i.

export const NEW_KPIS: KpiSpec[] = [
  { label: 'Nyckeltal', value: '0' },
  { label: 'Nyckeltal', value: '0' },
  { label: 'Nyckeltal', value: '0' }
];

export const NEW_CHART: ChartSpec = {
  type: 'bar',
  categories: ['A', 'B', 'C'],
  series: [{ name: 'Serie 1', values: [0, 0, 0] }]
};

export const NEW_TABLE: TableSpec = {
  columns: ['Kolumn 1', 'Kolumn 2'],
  rows: [
    ['', ''],
    ['', '']
  ]
};

export const NEW_CALLOUT: CalloutSpec = { variant: 'info', title: 'Insikt', body: 'Skriv insikten här.' };
export const NEW_QUOTE: QuoteSpec = { text: 'Skriv citatet här.' };

export type NewSlideKind = 'content' | 'section' | 'kpi' | 'chart' | 'table' | 'quote';

export const NEW_SLIDE_LABEL: Record<NewSlideKind, string> = {
  content: 'Rubrik och punkter',
  section: 'Avsnittsbild',
  kpi: 'Nyckeltal',
  chart: 'Diagram',
  table: 'Tabell',
  quote: 'Citat'
};

export function newSlide(kind: NewSlideKind): SlideSpec {
  switch (kind) {
    case 'section':
      return { layout: 'section', heading: 'Nytt avsnitt' };
    case 'kpi':
      return { layout: 'kpi', heading: 'Nyckeltal', kpis: NEW_KPIS.map((k) => ({ ...k })) };
    case 'chart':
      return { layout: 'chart', heading: 'Ny rubrik', chart: structuredClone(NEW_CHART) };
    case 'table':
      return { layout: 'table', heading: 'Ny rubrik', table: structuredClone(NEW_TABLE) };
    case 'quote':
      return { layout: 'quote', quote: { ...NEW_QUOTE } };
    case 'content':
    default:
      return { layout: 'content', heading: 'Ny rubrik', bullets: ['Skriv en punkt'] };
  }
}

export function newSection(): SectionSpec {
  return { heading: 'Ny rubrik', level: 1, paragraphs: ['Skriv texten här.'] };
}

export function newSheetRow(sheet: SheetSpec): Array<string | number> {
  return sheet.columns.map(() => '');
}

// ── Dra och släpp (§ 64.6) ────────────────────────────────────────────────
// Dokumentet är en struktur, inte en fri yta: att "flytta" något betyder att
// byta dess plats i strukturen (ordning i en lista, blockens ordning på bilden,
// eller vilken bild det hör till). Renderaren läser samma ordning, så filen
// följer det man ser.

/** Standardordningen — den renderaren använde innan block kunde flyttas. */
export const SLIDE_BLOCK_ORDER: readonly SlideBlockKey[] = ['kpis', 'bullets', 'callout', 'quote', 'chart', 'table'];

export const SLIDE_BLOCK_LABEL: Record<SlideBlockKey, string> = {
  kpis: 'nyckeltalen',
  bullets: 'punkterna',
  callout: 'insikten',
  quote: 'citatet',
  chart: 'diagrammet',
  table: 'tabellen'
};

export const MAX_SLIDE_BULLETS = 50;
export const MAX_SLIDE_KPIS = 8;

export function isSlideBlockKey(v: unknown): v is SlideBlockKey {
  return typeof v === 'string' && (SLIDE_BLOCK_ORDER as readonly string[]).includes(v);
}

export function hasSlideBlock(s: SlideSpec, key: SlideBlockKey): boolean {
  if (key === 'bullets') return !!s.bullets?.length;
  if (key === 'kpis') return !!s.kpis?.length;
  if (key === 'table') return !!(s.table && s.table.columns.length > 0);
  return !!s[key];
}

/** Tolkar en sparad ordning: bara kända block, varje block en gång. Tom ⇒ undefined. */
export function normalizeSlideOrder(raw: unknown): SlideBlockKey[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SlideBlockKey[] = [];
  for (const v of raw) if (isSlideBlockKey(v) && !out.includes(v)) out.push(v);
  return out.length ? out : undefined;
}

/**
 * Bildens block i den ordning de visas: den sparade ordningen först, därefter
 * block den inte nämner i standardordning. Block som saknas på bilden utelämnas.
 */
export function slideBlocks(s: SlideSpec): SlideBlockKey[] {
  const wanted = normalizeSlideOrder(s.order) ?? [];
  const all = [...wanted, ...SLIDE_BLOCK_ORDER.filter((k) => !wanted.includes(k))];
  return all.filter((k) => hasSlideBlock(s, k));
}

/** Sätter blockens ordning — och tar bort fältet när ordningen är standard. */
export function withSlideOrder(s: SlideSpec, order: SlideBlockKey[]): SlideSpec {
  const next: SlideSpec = { ...s };
  const present = order.filter((k) => hasSlideBlock(s, k));
  const standard = SLIDE_BLOCK_ORDER.filter((k) => hasSlideBlock(s, k));
  if (present.join() === standard.join()) delete next.order;
  else next.order = present;
  return next;
}

/** Flyttar ett block till platsen före eller efter ett annat block på samma bild. */
export function moveSlideBlock(s: SlideSpec, key: SlideBlockKey, target: SlideBlockKey, place: 'before' | 'after'): SlideSpec {
  const order = slideBlocks(s);
  if (key === target || !order.includes(key) || !order.includes(target)) return s;
  const rest = order.filter((k) => k !== key);
  const at = rest.indexOf(target) + (place === 'after' ? 1 : 0);
  rest.splice(at, 0, key);
  if (rest.join() === order.join()) return s;
  return withSlideOrder(s, rest);
}

/**
 * Flyttar en post till platsen FÖRE `before` (index i den ursprungliga listan,
 * 0…längd). Släpp på den egna platsen lämnar listan orörd (samma referens).
 */
export function reorderList<T>(list: T[], from: number, before: number): T[] {
  if (from < 0 || from >= list.length || before < 0 || before > list.length) return list;
  if (before === from || before === from + 1) return list;
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(before > from ? before - 1 : before, 0, it);
  return next;
}

export type SlideMove =
  | { type: 'bullet'; index: number }
  | { type: 'kpi'; index: number }
  | { type: 'block'; key: SlideBlockKey };

export interface SlideMoveResult {
  slides: SlideSpec[];
  /** Skäl på svenska när flytten inte går — bilderna är då orörda. */
  error?: string;
}

function dropKey(s: SlideSpec, key: SlideBlockKey): SlideSpec {
  const next: SlideSpec = { ...s };
  delete next[key];
  if (next.order) {
    const order = next.order.filter((k) => k !== key);
    if (order.length) next.order = order;
    else delete next.order;
  }
  return next;
}

/**
 * Flyttar en punkt, ett nyckeltal eller ett helt block från en bild till en
 * annan. Punkter och nyckeltal läggs sist i målbildens lista; ett block som
 * målbilden redan har slås ihop (punkter, nyckeltal) eller nekas (insikt,
 * citat, diagram, tabell — en bild har ett av varje). Avsnittsbilder visar
 * bara rubrik och punkter och tar därför inte emot annat.
 */
export function moveToSlide(slides: SlideSpec[], from: number, to: number, move: SlideMove): SlideMoveResult {
  const src = slides[from];
  const dst = slides[to];
  if (!src || !dst || from === to) return { slides };
  const fail = (error: string): SlideMoveResult => ({ slides, error });
  const dstIsSection = slideVariant(dst) === 'section';
  let nextSrc: SlideSpec = src;
  let nextDst: SlideSpec = dst;

  const addBullets = (items: string[]): string | null => {
    const have = dst.bullets ?? [];
    if (have.length + items.length > MAX_SLIDE_BULLETS) return 'Bilden har redan så många punkter den kan ha.';
    nextDst = { ...nextDst, bullets: [...have, ...items] };
    return null;
  };
  const addKpis = (items: KpiSpec[]): string | null => {
    if (dstIsSection) return 'En avsnittsbild visar bara rubrik och punkter — välj en annan bild.';
    const have = dst.kpis ?? [];
    if (have.length + items.length > MAX_SLIDE_KPIS) return `En bild kan ha högst ${MAX_SLIDE_KPIS} nyckeltal.`;
    nextDst = { ...nextDst, kpis: [...have, ...items] };
    return null;
  };

  if (move.type === 'bullet') {
    const list = src.bullets ?? [];
    if (move.index < 0 || move.index >= list.length) return { slides };
    const err = addBullets([list[move.index]]);
    if (err) return fail(err);
    const rest = list.filter((_, i) => i !== move.index);
    nextSrc = rest.length ? { ...src, bullets: rest } : dropKey(src, 'bullets');
  } else if (move.type === 'kpi') {
    const list = src.kpis ?? [];
    if (move.index < 0 || move.index >= list.length) return { slides };
    const err = addKpis([list[move.index]]);
    if (err) return fail(err);
    const rest = list.filter((_, i) => i !== move.index);
    nextSrc = rest.length ? { ...src, kpis: rest } : dropKey(src, 'kpis');
  } else {
    const key = move.key;
    if (!hasSlideBlock(src, key)) return { slides };
    if (key === 'bullets') {
      const err = addBullets(src.bullets ?? []);
      if (err) return fail(err);
    } else if (key === 'kpis') {
      const err = addKpis(src.kpis ?? []);
      if (err) return fail(err);
    } else {
      if (dstIsSection) return fail('En avsnittsbild visar bara rubrik och punkter — välj en annan bild.');
      if (hasSlideBlock(dst, key)) return fail(`Bilden har redan ${SLIDE_BLOCK_HAS[key]} — ta bort det först eller välj en annan bild.`);
      nextDst = { ...nextDst, [key]: src[key] };
    }
    nextSrc = dropKey(src, key);
  }
  return { slides: slides.map((s, i) => (i === from ? nextSrc : i === to ? nextDst : s)) };
}

const SLIDE_BLOCK_HAS: Record<SlideBlockKey, string> = {
  kpis: 'nyckeltal',
  bullets: 'punkter',
  callout: 'en insikt',
  quote: 'ett citat',
  chart: 'ett diagram',
  table: 'en tabell'
};

/** Flyttar en post i en lista (index utanför listan lämnar den orörd). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it);
  return next;
}

/** Tolkar det användaren skrev i en cell: tal blir tal ("1 240,5" → 1240.5), resten text. */
export function parseCellInput(raw: string, previous?: string | number): string | number {
  const text = raw.replace(/ /g, ' ').trim();
  if (typeof previous === 'number' || /^[-+−]?\d[\d\s]*([.,]\d+)?$/.test(text)) {
    const n = Number(text.replace(/\s/g, '').replace('−', '-').replace(',', '.'));
    if (text !== '' && Number.isFinite(n)) return n;
  }
  return text;
}

/** Ett tal ur ett inmatningsfält (diagramdata) — ogiltigt blir 0. */
export function parseNumberInput(raw: string): number {
  const n = Number(String(raw).replace(/\s/g, '').replace('−', '-').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function columnSum(rows: Array<Array<string | number>>, ci: number): number {
  return rows.reduce((sum, r) => sum + (typeof r[ci] === 'number' ? (r[ci] as number) : 0), 0);
}

/**
 * Byter bladets rader och håller summaraden i takt: en summa som VAR lika med
 * kolumnens summa räknas om; ett annat tal (medel, eget värde) eller text
 * lämnas orörd — vi gissar aldrig vad ett tal i summaraden betyder.
 */
export function withRows(sheet: SheetSpec, rows: Array<Array<string | number>>): SheetSpec {
  if (!sheet.totals?.length) return { ...sheet, rows };
  const totals = sheet.totals.map((t, ci) => {
    if (typeof t !== 'number') return t;
    const before = columnSum(sheet.rows, ci);
    if (Math.abs(before - t) > 1e-6 * Math.max(1, Math.abs(t))) return t;
    return Math.round(columnSum(rows, ci) * 1e6) / 1e6;
  });
  return { ...sheet, rows, totals };
}
