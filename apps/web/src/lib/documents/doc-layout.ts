import type {
  CalloutSpec,
  ChartSpec,
  DocumentSpec,
  KpiSpec,
  QuoteSpec,
  SectionSpec,
  SheetSpec,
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
