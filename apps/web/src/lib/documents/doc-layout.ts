import type {
  CalloutSpec,
  ChartSpec,
  DocumentPhoto,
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
export type SlideVariant = 'section' | 'quote' | 'split' | 'chart-split' | 'stack' | TemplateLayout;

// ── Mallar med fast uppställning (§ 68) ───────────────────────────────────
// En vanlig innehållsbild ställs upp efter sitt innehåll. De här mallarna har
// en bestämd uppställning och visar bara de block som står i TEMPLATE_BLOCKS —
// validatorn tar bort övriga, så det som sparas är det som syns.

export type TemplateLayout = 'company' | 'photo' | 'statement' | 'timeline';
export const TEMPLATE_LAYOUTS: readonly TemplateLayout[] = ['company', 'photo', 'statement', 'timeline'];

export function isTemplateLayout(v: unknown): v is TemplateLayout {
  return typeof v === 'string' && (TEMPLATE_LAYOUTS as readonly string[]).includes(v);
}

const TEMPLATE_BLOCKS: Record<TemplateLayout, readonly SlideBlockKey[]> = {
  company: ['kpis', 'bullets'],
  photo: ['bullets', 'callout'],
  statement: [],
  timeline: ['bullets']
};

/** Högst så många fakta och punkter ryms på bolagsbilden, och steg på tidslinjen. */
export const COMPANY_MAX_FACTS = 6;
export const COMPANY_MAX_BULLETS = 4;
export const PHOTO_MAX_BULLETS = 6;
export const TIMELINE_MAX_STEPS = 6;

/** Får blocket finnas på bilden? Avsnittsbilder och mallarna visar bara vissa block. */
export function slideAccepts(s: SlideSpec, key: SlideBlockKey): boolean {
  if (isTemplateLayout(s.layout)) return TEMPLATE_BLOCKS[s.layout].includes(key);
  if (s.layout === 'section' || s.layout === 'title') return key === 'bullets';
  return true;
}

/** Flest punkter bilden visar. */
export function slideBulletCap(s: SlideSpec): number {
  if (s.layout === 'company') return COMPANY_MAX_BULLETS;
  if (s.layout === 'photo') return PHOTO_MAX_BULLETS;
  if (s.layout === 'timeline') return TIMELINE_MAX_STEPS;
  return MAX_SLIDE_BULLETS;
}

export function slideKpiCap(s: SlideSpec): number {
  return s.layout === 'company' ? COMPANY_MAX_FACTS : MAX_SLIDE_KPIS;
}

/** Ett steg på tidslinjen skrivs "Rubrik: beskrivning" — delas vid första kolon följt av mellanslag. */
export function splitStep(text: string): { title: string; body: string } {
  const t = String(text ?? '');
  const at = t.indexOf(': ');
  if (at > 0 && at <= 60) return { title: t.slice(0, at).trim(), body: t.slice(at + 2).trim() };
  return { title: t.trim(), body: '' };
}

export function joinStep(title: string, body: string): string {
  const t = title.trim();
  const b = body.trim();
  return b ? `${t}: ${b}` : t;
}

/** En logotyp räknas som symbol när den är ungefär kvadratisk — en ordbild är liggande. */
export function isSymbolLogo(width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false;
  const a = width / height;
  return a >= 0.6 && a <= 1.6;
}

/**
 * Var symbolen ligger som mönster på budskapsbilden (tum, bild 13,333 × 7,5):
 * stor, till höger, delvis utanför kanten.
 */
export function statementPatternBox(aspect: number): { x: number; y: number; w: number; h: number } {
  const a = aspect > 0 && Number.isFinite(aspect) ? Math.min(1.6, Math.max(0.6, aspect)) : 1;
  const h = 7.6;
  const w = h * a;
  return { x: 13.333 - w * 0.78, y: (7.5 - h) / 2 + 0.6, w, h };
}

/** Rubrikstorlek (pt) på budskapsbilden. */
export function statementPt(text: string): number {
  return text.length > 90 ? 38 : text.length > 40 ? 48 : 60;
}

// ── Foton per bild (§ 68) ─────────────────────────────────────────────────

const PHOTO_ID = /^[a-z0-9]{15}$/;
export const PHOTO_NONE = 'none';
/** Flest uttryckligt valda foton i ett dokument (varje foto bäddas in i filen). */
export const MAX_EXPLICIT_PHOTOS = 12;

/** Ett sparat fotoval: bildbankens id, `none`, eller undefined (plattformen väljer). */
export function normalizePhotoRef(raw: unknown): string | undefined {
  if (raw === PHOTO_NONE) return PHOTO_NONE;
  return typeof raw === 'string' && PHOTO_ID.test(raw) ? raw : undefined;
}

/**
 * Fotot på en plats: ett id (uttryckligt valt), ett löpnummer (plattformens
 * foton i tur och ordning) eller null (ingen bild).
 */
export type PhotoSlot = string | number | null;

/** Tar bilden ett foto — och får plattformen välja ett om inget är valt? */
export function slidePhotoMode(s: SlideSpec): 'auto' | 'explicit' | 'never' {
  const v = slideVariant(s);
  if (v === 'section' || v === 'quote' || v === 'company' || v === 'photo') return 'auto';
  return v === 'statement' ? 'explicit' : 'never';
}

/**
 * Fotot per bild i visningsordning: omslag, bilderna, avslut. Renderaren och
 * dokumentpanelen läser samma plan, så panelen visar samma foto som filen.
 */
export function photoPlan(spec: Pick<DocumentSpec, 'slides' | 'cover_photo' | 'closing_photo'>): PhotoSlot[] {
  let n = 0;
  const slot = (ref: string | undefined, mode: 'auto' | 'explicit' | 'never'): PhotoSlot => {
    if (mode === 'never' || ref === PHOTO_NONE) return null;
    if (ref && PHOTO_ID.test(ref)) return ref;
    return mode === 'auto' ? n++ : null;
  };
  const out: PhotoSlot[] = [slot(spec.cover_photo, 'auto')];
  for (const s of spec.slides ?? []) out.push(slot(s.photo, slidePhotoMode(s)));
  out.push(slot(spec.closing_photo, 'auto'));
  return out;
}

/** Alla uttryckligt valda foton i dokumentet (varje id en gång, högst MAX_EXPLICIT_PHOTOS). */
export function explicitPhotoIds(spec: Pick<DocumentSpec, 'slides' | 'cover_photo' | 'closing_photo'>): string[] {
  const out: string[] = [];
  for (const slot of photoPlan(spec)) {
    if (typeof slot === 'string' && !out.includes(slot)) out.push(slot);
  }
  return out.slice(0, MAX_EXPLICIT_PHOTOS);
}

/**
 * Omslagets foto i en rapport (Word/PDF): ett id (uttryckligt valt), 0
 * (plattformens foto) eller null (ingen bild — bortvald, eller ett brev som
 * saknar omslag). Renderarna, dokumentpanelen och lagringen läser samma regel.
 */
export function paperCoverSlot(spec: Pick<DocumentSpec, 'cover_photo' | 'letter'>): PhotoSlot {
  if (spec.letter || spec.cover_photo === PHOTO_NONE) return null;
  return spec.cover_photo && PHOTO_ID.test(spec.cover_photo) ? spec.cover_photo : 0;
}

/**
 * Fotot renderaren ritar på rapportens omslag. Ett valt foto som inte kunde
 * läsas ger ingen bild — aldrig ett annat foto än det som valts.
 */
export function paperCoverPhoto(
  spec: Pick<DocumentSpec, 'cover_photo' | 'letter' | 'photos' | 'photoBank'>
): DocumentPhoto | null {
  const slot = paperCoverSlot(spec);
  if (slot === null) return null;
  if (typeof slot === 'string') return spec.photoBank?.[slot] ?? null;
  return spec.photos?.[0] ?? null;
}

/** Tolkningen av ett fotoval som chatten skickar (`cover_photo` / `closing_photo` i set_meta). */
export type PhotoChoice = { ok: true; value: string | undefined } | { ok: false };

/**
 * `none` (eller tomt/null — "ta bort") = ingen bild, `auto` = plattformen
 * väljer, annars ett id ur bildbanken. Allt annat avvisas: en ogiltig
 * referens får aldrig tyst tolkas som "plattformen väljer", för då står
 * bilden kvar fast chatten bad om något annat.
 */
export function parsePhotoChoice(raw: unknown): PhotoChoice {
  if (raw === null || raw === false) return { ok: true, value: PHOTO_NONE };
  if (typeof raw !== 'string') return { ok: false };
  const v = raw.trim();
  const low = v.toLowerCase();
  if (low === '' || low === PHOTO_NONE || low === 'ingen') return { ok: true, value: PHOTO_NONE };
  if (low === 'auto') return { ok: true, value: undefined };
  return PHOTO_ID.test(v) ? { ok: true, value: v } : { ok: false };
}

export function isAgendaSlide(s: SlideSpec): boolean {
  return !!s.bullets?.length || /^(agenda|innehåll|dagordning)\b/i.test(s.heading || '');
}

export function slideVariant(s: SlideSpec): SlideVariant {
  if (s.layout === 'section' || s.layout === 'title') return 'section';
  if (isTemplateLayout(s.layout)) return s.layout;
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

export type NewSlideKind =
  | 'content'
  | 'section'
  | 'kpi'
  | 'chart'
  | 'table'
  | 'quote'
  | 'company'
  | 'photo'
  | 'statement'
  | 'timeline'
  | 'agenda'
  | 'results';

export const NEW_SLIDE_LABEL: Record<NewSlideKind, string> = {
  content: 'Rubrik och punkter',
  company: 'Bolag',
  photo: 'Bild och text',
  statement: 'Budskap',
  timeline: 'Tidslinje',
  section: 'Avsnittsbild',
  agenda: 'Agenda',
  kpi: 'Nyckeltal',
  results: 'Resultat',
  chart: 'Diagram',
  table: 'Tabell',
  quote: 'Citat'
};

/** En rad om vad mallen är till för — visas i mallväljaren. */
export const NEW_SLIDE_HINT: Record<NewSlideKind, string> = {
  content: 'Rubrik till vänster, numrerade punkter till höger',
  company: 'Presentera ett bolag: bild, fakta och kort om bolaget',
  photo: 'Ett foto bredvid rubrik och punkter',
  statement: 'En mening som ska fastna, på färgad yta',
  timeline: 'Steg eller milstolpar i ordning',
  section: 'Delar upp presentationen, med foto',
  agenda: 'Dagens punkter på en fotobild',
  kpi: 'Stora siffror på rad',
  results: 'Nyckeltal, diagram och en insikt',
  chart: 'Ett diagram i full bredd',
  table: 'En tabell',
  quote: 'Ett citat på en fotobild'
};

export function newSlide(kind: NewSlideKind): SlideSpec {
  switch (kind) {
    case 'company':
      return {
        layout: 'company',
        heading: 'Bolagets namn',
        subheading: 'En mening om vad bolaget gör och för vem.',
        kpis: [
          { label: 'Grundat', value: 'År' },
          { label: 'Bransch', value: 'Bransch' },
          { label: 'Fas', value: 'Fas' }
        ],
        bullets: ['Problemet bolaget löser', 'Lösningen', 'Nästa steg']
      };
    case 'photo':
      return { layout: 'photo', heading: 'Ny rubrik', bullets: ['Skriv en punkt'] };
    case 'statement':
      return { layout: 'statement', heading: 'Skriv budskapet här.' };
    case 'timeline':
      return {
        layout: 'timeline',
        heading: 'Tidslinje',
        bullets: ['Steg 1: Beskriv steget', 'Steg 2: Beskriv steget', 'Steg 3: Beskriv steget']
      };
    case 'agenda':
      return { layout: 'section', heading: 'Agenda', bullets: ['Första punkten', 'Andra punkten', 'Tredje punkten'] };
    case 'results':
      return {
        layout: 'content',
        heading: 'Resultat',
        kpis: NEW_KPIS.map((k) => ({ ...k })),
        chart: structuredClone(NEW_CHART),
        callout: { ...NEW_CALLOUT }
      };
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
  const refuse = (key: SlideBlockKey): string | null => {
    if (slideAccepts(dst, key)) return null;
    if (slideVariant(dst) === 'section') return 'En avsnittsbild visar bara rubrik och punkter — välj en annan bild.';
    return `Den här sortens bild visar inte ${SLIDE_BLOCK_HAS[key]} — välj en annan bild.`;
  };
  let nextSrc: SlideSpec = src;
  let nextDst: SlideSpec = dst;

  const addBullets = (items: string[]): string | null => {
    const no = refuse('bullets');
    if (no) return no;
    const have = dst.bullets ?? [];
    if (have.length + items.length > slideBulletCap(dst)) return 'Bilden har redan så många punkter den kan ha.';
    nextDst = { ...nextDst, bullets: [...have, ...items] };
    return null;
  };
  const addKpis = (items: KpiSpec[]): string | null => {
    const no = refuse('kpis');
    if (no) return no;
    const have = dst.kpis ?? [];
    if (have.length + items.length > slideKpiCap(dst)) return `Bilden kan ha högst ${slideKpiCap(dst)} nyckeltal.`;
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
      const no = refuse(key);
      if (no) return fail(no);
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
