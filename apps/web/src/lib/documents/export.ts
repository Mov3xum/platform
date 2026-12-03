import type { DocumentKind, DocumentSpec, SectionSpec, SlideBlockKey, SlideSpec } from './types';
import { SLIDE_BLOCK_ORDER, hasSlideBlock, isAgendaSlide, slideBlocks, slideVariant } from './doc-layout';

// Export av ett dokument i ett annat format än det skapades i (§ 66). Ren
// modul — ingen IO — enhetstestad i export.test.ts.
//
//   Presentation → PowerPoint (originalet), PDF (bild för bild) eller Word
//                  (samma innehåll som löpande dokument).
//   Rapport/brev → PDF eller Word (samma struktur, båda renderarna).
//   Kalkylblad   → bara Excel.
//
// Exporten ändrar aldrig dokumentet: den byggs ur den sparade strukturen
// varje gång, så filen följer alltid senaste versionen.

export type ExportFormat = DocumentKind;

export const EXPORT_FORMATS: readonly ExportFormat[] = ['pptx', 'pdf', 'docx', 'xlsx'];

export const EXPORT_FORMAT_LABEL: Record<ExportFormat, string> = {
  pptx: 'PowerPoint (.pptx)',
  pdf: 'PDF (.pdf)',
  docx: 'Word (.docx)',
  xlsx: 'Excel (.xlsx)'
};

/** Kort namn för löpande text: "som PDF". */
export const EXPORT_FORMAT_NAME: Record<ExportFormat, string> = {
  pptx: 'PowerPoint',
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel'
};

export function isExportFormat(v: unknown): v is ExportFormat {
  return typeof v === 'string' && (EXPORT_FORMATS as readonly string[]).includes(v);
}

/** Formaten ett dokument kan laddas ned i — det egna formatet först. */
export function exportFormatsFor(kind: DocumentKind): ExportFormat[] {
  switch (kind) {
    case 'pptx':
      return ['pptx', 'pdf', 'docx'];
    case 'docx':
      return ['docx', 'pdf'];
    case 'pdf':
      return ['pdf', 'docx'];
    default:
      return ['xlsx'];
  }
}

/** Ett block ur en bild som en egen del av ett avsnitt. */
function blockOf(s: SlideSpec, key: SlideBlockKey): SectionSpec {
  switch (key) {
    case 'bullets':
      return { bullets: s.bullets };
    case 'kpis':
      return { kpis: s.kpis };
    case 'callout':
      return { callout: s.callout };
    case 'quote':
      return { quote: s.quote };
    case 'chart':
      return { chart: s.chart };
    default:
      return { table: s.table };
  }
}

/**
 * Presentationens bilder som avsnitt i ett löpande dokument. Sektionsbilder
 * blir huvudrubriker, innehållsbilder rubriker under dem (huvudrubriker när
 * presentationen saknar sektioner), underrubriken blir ingress. Talarmanuset
 * följer INTE med — det hör till den som presenterar, inte till läsaren.
 *
 * En bild där blocken dragits i en egen ordning (§ 64.6) delas upp så att
 * ordningen behålls; annars blir bilden ett avsnitt.
 */
export function slidesToSections(spec: Pick<DocumentSpec, 'slides'>): SectionSpec[] {
  const slides = spec.slides ?? [];
  const hasSections = slides.some((s) => slideVariant(s) === 'section' && !isAgendaSlide(s));
  const out: SectionSpec[] = [];
  for (const s of slides) {
    const variant = slideVariant(s);
    const divider = variant === 'section' && !isAgendaSlide(s);
    const head: SectionSpec = {};
    if (s.heading?.trim()) {
      head.heading = s.heading.trim();
      head.level = divider || !hasSections ? 1 : 2;
    }
    if (s.subheading?.trim()) head.paragraphs = [s.subheading.trim()];

    const order = slideBlocks(s);
    const standard = SLIDE_BLOCK_ORDER.filter((k) => hasSlideBlock(s, k));
    if (order.join() === standard.join()) {
      const section: SectionSpec = { ...head };
      for (const key of order) Object.assign(section, blockOf(s, key));
      if (Object.keys(section).length) out.push(section);
      continue;
    }
    if (Object.keys(head).length) out.push(head);
    for (const key of order) out.push(blockOf(s, key));
  }
  return out;
}

export type ExportPlan =
  /** Samma format som dokumentet sparats i — den lagrade filen lämnas ut. */
  | { mode: 'stored' }
  /** Presentationen ritad bild för bild som PDF (samma layout som PowerPoint-filen). */
  | { mode: 'deck-pdf'; spec: DocumentSpec }
  /** Rapport- eller brevlayouten i det andra formatet. */
  | { mode: 'document'; spec: DocumentSpec };

/**
 * Hur ett dokument exporteras till `format`. null = formatet går inte för
 * den här sortens dokument. Foton och logotyper sätts av servern efteråt.
 */
export function planExport(spec: DocumentSpec, format: ExportFormat): ExportPlan | null {
  if (!exportFormatsFor(spec.kind).includes(format)) return null;
  if (format === spec.kind) return { mode: 'stored' };
  if (spec.kind === 'pptx') {
    if (format === 'pdf') return { mode: 'deck-pdf', spec };
    const { slides: _slides, theme: _theme, ...rest } = spec;
    void _slides;
    void _theme;
    return { mode: 'document', spec: { ...rest, kind: 'docx', sections: slidesToSections(spec) } };
  }
  return { mode: 'document', spec: { ...spec, kind: format } };
}
