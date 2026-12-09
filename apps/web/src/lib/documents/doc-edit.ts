import type { DocumentSpec, DocumentKind, SlideSpec, SectionSpec, SheetSpec } from './types';
import { validateDocumentSpec } from './validate';
import { SheetCalc } from '../sheets/calc';
import { MODEL_SHEET_ROW_CAP as SHEET_ROW_CAP, applySheetOp, isSheetOp, sheetForModel } from './sheet-edit';
import { PHOTO_NONE, parsePhotoChoice } from './doc-layout';

// Dokument i chatten (§ 64): ett genererat dokument sparas inte bara som fil
// utan också som sin STRUKTUR (specen renderaren byggde filen av). Då kan det
// visas och redigeras direkt i chatten, och varje ändring — användarens egen
// eller chattens — bygger om filen ur samma validerade struktur.
//
// Ren modul (ingen IO): delas av servern (lagring, chattverktyg) och
// dokumentpanelen i webbläsaren. Enhetstestad i doc-edit.test.ts.

export const STORED_DOCUMENT_VERSION = 1;

/** Vem som gjorde en version: användaren själv i panelen, eller chatten. */
export type DocumentEditor = 'user' | 'agent';

/** Det som sparas med filen: specen (aldrig bilddata) + vilka foton som användes. */
export interface StoredDocument {
  v: 1;
  spec: DocumentSpec;
  /** Foton ur bildbanken (comm_resources) i den ordning renderaren använde dem. */
  photo_ids?: string[];
  /** Vem som gjorde den här versionen och när (visas i versionslistan). */
  by?: DocumentEditor;
  at?: string;
}

/** En tidigare version av dokumentet (för "Återställ"). */
export interface DocumentVersion {
  rev: number;
  at: string;
  by: DocumentEditor;
  doc: StoredDocument;
}

/** Versionslistan som visas i panelen — aldrig själva innehållet. */
export interface DocumentVersionInfo {
  rev: number;
  at: string;
  by: DocumentEditor;
  title: string;
}

export const MAX_DOCUMENT_VERSIONS = 10;
export const MAX_DOCUMENT_HISTORY_BYTES = 1_500_000;

const RECORD_ID = /^[a-z0-9]{15}$/;

/** Bilddata hör aldrig hemma i den sparade strukturen — bara fotonas id:n. */
export function toStoredDocument(
  spec: DocumentSpec,
  photoIds: string[] = [],
  stamp: { by?: DocumentEditor; at?: string } = {}
): StoredDocument {
  const { photos: _photos, logos: _logos, photoBank: _bank, ...rest } = spec;
  void _photos;
  void _logos;
  void _bank;
  const ids = photoIds.filter((id) => RECORD_ID.test(id)).slice(0, 8);
  return {
    v: STORED_DOCUMENT_VERSION,
    spec: rest as DocumentSpec,
    ...(ids.length ? { photo_ids: ids } : {}),
    ...(stamp.by ? { by: stamp.by } : {}),
    ...(stamp.at ? { at: stamp.at } : {})
  };
}

/**
 * Läser en sparad struktur. Allt går genom samma validator som vid skapandet,
 * så en skadad eller manipulerad post aldrig når renderaren. null = saknas.
 */
export function parseStoredDocument(raw: unknown): StoredDocument | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const v = validateDocumentSpec(o.spec);
  if (!v.ok) return null;
  const ids = Array.isArray(o.photo_ids)
    ? o.photo_ids.filter((x): x is string => typeof x === 'string' && RECORD_ID.test(x)).slice(0, 8)
    : [];
  return {
    v: STORED_DOCUMENT_VERSION,
    spec: v.spec,
    ...(ids.length ? { photo_ids: ids } : {}),
    ...(o.by === 'agent' || o.by === 'user' ? { by: o.by } : {}),
    ...(typeof o.at === 'string' && o.at ? { at: o.at.slice(0, 40) } : {})
  };
}

export function parseDocumentHistory(raw: unknown): DocumentVersion[] {
  if (!Array.isArray(raw)) return [];
  const out: DocumentVersion[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const doc = parseStoredDocument(e.doc);
    const rev = Number(e.rev);
    if (!doc || !Number.isInteger(rev) || rev < 1) continue;
    out.push({
      rev,
      at: typeof e.at === 'string' ? e.at.slice(0, 40) : '',
      by: e.by === 'agent' ? 'agent' : 'user',
      doc
    });
  }
  return out.sort((a, b) => a.rev - b.rev);
}

/**
 * Lägger en version sist i historiken. Äldsta versionerna släpps när antalet
 * eller den sammanlagda storleken passerar taket — den nyaste behålls alltid.
 */
export function pushDocumentHistory(
  history: DocumentVersion[],
  entry: DocumentVersion,
  caps: { maxVersions?: number; maxBytes?: number } = {}
): DocumentVersion[] {
  const maxVersions = caps.maxVersions ?? MAX_DOCUMENT_VERSIONS;
  const maxBytes = caps.maxBytes ?? MAX_DOCUMENT_HISTORY_BYTES;
  let next = [...history.filter((h) => h.rev !== entry.rev), entry].sort((a, b) => a.rev - b.rev);
  if (next.length > maxVersions) next = next.slice(next.length - maxVersions);
  while (next.length > 1 && JSON.stringify(next).length > maxBytes) next = next.slice(1);
  return next;
}

export const EDIT_SESSION_MS = 10 * 60 * 1000;

/** Två sparningar hör till samma arbetspass om de ligger inom tio minuter. */
export function isSameEditSession(previousAt: string | undefined, nowIso: string): boolean {
  const a = Date.parse(previousAt ?? '');
  const b = Date.parse(nowIso);
  return Number.isFinite(a) && Number.isFinite(b) && b - a >= 0 && b - a < EDIT_SESSION_MS;
}

export function versionInfo(v: DocumentVersion): DocumentVersionInfo {
  return { rev: v.rev, at: v.at, by: v.by, title: v.doc.spec.title };
}

// ── Dokumentets läge, som dokumentpanelen får det ─────────────────────────

export interface DocumentPhotoRef {
  id: string;
  /** Miniatyr via Kommunikationsportalens tenant-scopade proxy (§ 62). */
  url: string;
}

/** Logotypen som panelen visar — samma bild som filen bär (§ 66). */
export interface DocumentLogoRef {
  url: string;
  width: number;
  height: number;
}

export interface DocumentLogoRefs {
  /** Logotypen för ljus yta. null = ingen bild finns. */
  light: DocumentLogoRef | null;
  /** Logotypen för mörk yta. */
  dark: DocumentLogoRef | null;
  /** Den uppladdade symbolen för mörk yta — mönstret på budskapsbilden (§ 68). Saknas = inget mönster. */
  symbolDark?: DocumentLogoRef | null;
}

export interface DocumentState {
  file: {
    id: string;
    filename: string;
    doc_kind: string;
    mime: string;
    size_bytes: number;
    updated: string;
    /** Tråden dokumentet skapades i (tomt = utanför en tråd). */
    chat_thread: string;
  };
  /** false = skapat innan strukturen sparades; kan bara laddas ned. */
  editable: boolean;
  doc: StoredDocument | null;
  rev: number;
  versions: DocumentVersionInfo[];
  photos: DocumentPhotoRef[];
  logos: DocumentLogoRefs;
}

// ── Dokumentets delar ─────────────────────────────────────────────────────

export type DocumentItem = SlideSpec | SectionSpec | SheetSpec;

const ITEM_KEY: Record<DocumentKind, 'slides' | 'sheets' | 'sections'> = {
  pptx: 'slides',
  xlsx: 'sheets',
  docx: 'sections',
  pdf: 'sections'
};

export function itemsKey(kind: DocumentKind): 'slides' | 'sheets' | 'sections' {
  return ITEM_KEY[kind];
}

export function documentItems(spec: DocumentSpec): DocumentItem[] {
  return ((spec as unknown as Record<string, unknown>)[ITEM_KEY[spec.kind]] as DocumentItem[] | undefined) ?? [];
}

/** "bild" / "blad" / "avsnitt" — för texter till människa och modell. */
export function itemNoun(kind: DocumentKind, plural = false): string {
  if (kind === 'pptx') return plural ? 'bilder' : 'bild';
  if (kind === 'xlsx') return 'blad';
  return 'avsnitt';
}

export const DOCUMENT_KIND_LABEL: Record<DocumentKind, string> = {
  pptx: 'Presentation',
  xlsx: 'Kalkylblad',
  docx: 'Word-dokument',
  pdf: 'PDF'
};

// ── Ändringar från chatten ────────────────────────────────────────────────
// Chatten ändrar ett befintligt dokument med en lista operationer i stället
// för att skriva om hela dokumentet: billigare, och innehåll som inte nämns
// kan inte tappas på vägen. Resultatet går ALLTID genom validateDocumentSpec.

export const MAX_DOCUMENT_OPS = 40;

const META_KEYS = ['title', 'subtitle', 'eyebrow', 'accent', 'theme', 'letter'] as const;
/** Fotovalen på dokumentet: omslaget (presentation, Word, PDF) och avslutningsbilden (presentation). */
const PHOTO_META_KEYS = ['cover_photo', 'closing_photo'] as const;

export type ApplyOpsResult =
  | { ok: true; spec: DocumentSpec; summary: string[] }
  | { ok: false; error: string };

function pos(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
}

function itemOf(op: Record<string, unknown>): unknown {
  return op.item ?? op.slide ?? op.section ?? op.sheet;
}

/**
 * Tillämpar operationer på ett dokument. `position` är 1-baserad plats i
 * dokumentets lista (bilder / avsnitt / blad). Första felet avbryter — inget
 * tillämpas halvvägs. Sammanfattningen är PII-fri (bara vad som gjordes).
 */
export function applyDocumentOps(current: DocumentSpec, rawOps: unknown): ApplyOpsResult {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, error: 'operations saknas — ange minst en ändring.' };
  }
  if (rawOps.length > MAX_DOCUMENT_OPS) {
    return { ok: false, error: `För många ändringar på en gång (max ${MAX_DOCUMENT_OPS}).` };
  }
  const key = ITEM_KEY[current.kind];
  const noun = itemNoun(current.kind);
  const draft = { ...(current as unknown as Record<string, unknown>) };
  let items: unknown[] = [...documentItems(current)];
  const summary: string[] = [];

  for (let i = 0; i < rawOps.length; i++) {
    const op = (rawOps[i] && typeof rawOps[i] === 'object' ? rawOps[i] : {}) as Record<string, unknown>;
    const name = String(op.op ?? '');
    const where = `Ändring ${i + 1} (${name || 'okänd'})`;
    const inRange = (p: number | null): p is number => p !== null && p >= 1 && p <= items.length;

    // Kalkylblad (§ 70.5): ändringar på cellnivå.
    if (isSheetOp(name)) {
      if (current.kind !== 'xlsx') return { ok: false, error: `${where}: gäller bara kalkylblad.` };
      const res = applySheetOp(items, op);
      if (!res.ok) return { ok: false, error: `${where}: ${res.error}` };
      items = res.sheets;
      summary.push(res.summary);
      continue;
    }
    if (name === 'set_meta') {
      let touched = 0;
      for (const k of META_KEYS) {
        if (op[k] === undefined) continue;
        // Tom sträng eller null tar bort ett valfritt fält (inte titeln).
        if ((op[k] === null || op[k] === '') && k !== 'title') delete draft[k];
        else draft[k] = op[k];
        touched += 1;
      }
      // Fotona på omslag och avslut. Tomt/null betyder här "ta bort bilden"
      // (`none`), inte "plattformen väljer" — annars står bilden kvar.
      for (const k of PHOTO_META_KEYS) {
        if (op[k] === undefined) continue;
        const place = k === 'cover_photo' ? 'omslaget' : 'avslutningsbilden';
        if (current.kind === 'xlsx') return { ok: false, error: `${where}: ett kalkylblad har inga foton.` };
        if (k === 'closing_photo' && current.kind !== 'pptx') {
          return { ok: false, error: `${where}: closing_photo finns bara i presentationer. I Word och PDF är omslagets foto (cover_photo) dokumentets enda foto.` };
        }
        if (k === 'cover_photo' && draft.letter) {
          return { ok: false, error: `${where}: ett brev har inget omslag och därför inget foto.` };
        }
        const choice = parsePhotoChoice(op[k]);
        if (!choice.ok) {
          return {
            ok: false,
            error: `${where}: ${k} måste vara "none" (ingen bild), "auto" (plattformen väljer) eller id för ett foto i bildbanken (15 tecken).`
          };
        }
        if (choice.value === undefined) delete draft[k];
        else draft[k] = choice.value;
        summary.push(
          choice.value === PHOTO_NONE
            ? `tog bort fotot på ${place}`
            : choice.value
              ? `bytte foto på ${place}`
              : `lät plattformen välja foto på ${place}`
        );
        touched += 1;
      }
      if (!touched) {
        return { ok: false, error: `${where}: ange minst ett av ${[...META_KEYS, ...PHOTO_META_KEYS].join(', ')}.` };
      }
      if (META_KEYS.some((k) => op[k] !== undefined)) summary.push('ändrade dokumentets uppgifter');
      continue;
    }
    if (name === 'replace_all') {
      if (!Array.isArray(op.items) || op.items.length === 0) {
        return { ok: false, error: `${where}: items krävs (hela den nya listan).` };
      }
      items = [...op.items];
      summary.push(`ersatte alla ${itemNoun(current.kind, true)}`);
      continue;
    }
    if (name === 'replace' || name === 'insert' || name === 'append') {
      const item = itemOf(op);
      if (!item || typeof item !== 'object') {
        return { ok: false, error: `${where}: item saknas (${noun}ens innehåll).` };
      }
      if (name === 'append') {
        items.push(item);
        summary.push(`la till ${noun} sist`);
        continue;
      }
      const p = pos(op.position);
      if (name === 'replace') {
        if (!inRange(p)) return { ok: false, error: `${where}: position ${op.position} finns inte (1–${items.length}).` };
        items[p - 1] = item;
        summary.push(`ersatte ${noun} ${p}`);
      } else {
        if (p === null || p < 1 || p > items.length + 1) {
          return { ok: false, error: `${where}: position måste vara 1–${items.length + 1}.` };
        }
        items.splice(p - 1, 0, item);
        summary.push(`la till ${noun} på plats ${p}`);
      }
      continue;
    }
    if (name === 'remove') {
      const p = pos(op.position);
      if (!inRange(p)) return { ok: false, error: `${where}: position ${op.position} finns inte (1–${items.length}).` };
      if (items.length === 1) return { ok: false, error: `${where}: dokumentet måste ha minst ${noun === 'bild' ? 'en bild' : `ett ${noun}`}.` };
      items.splice(p - 1, 1);
      summary.push(`tog bort ${noun} ${p}`);
      continue;
    }
    if (name === 'move') {
      const from = pos(op.from);
      const to = pos(op.to);
      if (!inRange(from) || !inRange(to)) {
        return { ok: false, error: `${where}: from och to måste vara 1–${items.length}.` };
      }
      const [moved] = items.splice(from - 1, 1);
      items.splice(to - 1, 0, moved);
      summary.push(`flyttade ${noun} ${from} till plats ${to}`);
      continue;
    }
    return {
      ok: false,
      error:
        `${where}: okänd operation. Giltiga: set_meta, replace, insert, append, remove, move, replace_all` +
        (current.kind === 'xlsx' ? ', set_cells, fill, format_cells, insert_rows, append_rows, delete_rows, insert_columns, delete_columns, sort_rows, rename_sheet.' : '.')
    };
  }

  draft[key] = items;
  // Formatet byts aldrig av en ändring — en presentation förblir en presentation.
  draft.kind = current.kind;
  const v = validateDocumentSpec(draft);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, spec: v.spec, summary };
}

// ── Dokumentet som chatten läser det ──────────────────────────────────────

export const MODEL_SHEET_ROW_CAP = SHEET_ROW_CAP;
export const MODEL_DOCUMENT_CHAR_CAP = 60_000;

export interface DocumentForModel {
  kind: DocumentKind;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  accent?: string;
  theme?: string;
  letter?: unknown;
  /**
   * Fotot på omslaget: `auto` (plattformen har valt ett ur bildbanken),
   * `none` (ingen bild) eller fotots id. Saknas för kalkylblad och brev.
   */
  cover_photo?: string;
  /** Presentation: fotot på avslutningsbilden (samma värden). */
  closing_photo?: string;
  /** Antal poster totalt (även när bara en del visas). */
  total: number;
  items: Array<Record<string, unknown>>;
  note?: string;
}

function forModelItem(kind: DocumentKind, item: DocumentItem, position: number): Record<string, unknown> {
  const base: Record<string, unknown> = { position };
  // Omslaget är bild 1 i en presentation, så listans första post visas som bild 2.
  if (kind === 'pptx') base.shown_as = `bild ${position + 1}`;
  return { ...base, ...(item as unknown as Record<string, unknown>) };
}

function headline(kind: DocumentKind, item: DocumentItem, position: number): Record<string, unknown> {
  const o = item as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { position };
  if (kind === 'pptx') out.shown_as = `bild ${position + 1}`;
  if (o.layout) out.layout = o.layout;
  if (o.heading) out.heading = o.heading;
  if (o.name) out.name = o.name;
  if (Array.isArray(o.rows)) out.rows_total = o.rows.length;
  return out;
}

/**
 * Dokumentet i den form chatten får läsa: varje post numrerad med `position`
 * (den som operationerna pekar på). Stora dokument kortas — blad visas med
 * högst MODEL_SHEET_ROW_CAP rader, och passerar helheten teckentaket ges bara
 * rubrikerna (modellen ber då om enskilda positioner).
 */
export function documentForModel(spec: DocumentSpec, positions?: number[], opts: { rowStart?: number } = {}): DocumentForModel {
  const all = documentItems(spec);
  const wanted = positions && positions.length ? new Set(positions) : null;
  const meta = {
    kind: spec.kind,
    title: spec.title,
    ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
    ...(spec.eyebrow ? { eyebrow: spec.eyebrow } : {}),
    ...(spec.accent ? { accent: spec.accent } : {}),
    ...(spec.theme ? { theme: spec.theme } : {}),
    ...(spec.letter ? { letter: spec.letter } : {}),
    // Fotona syns inte i texten — utan de här raderna vet modellen inte att
    // omslaget bär en bild som går att ta bort eller byta.
    ...(spec.kind !== 'xlsx' && !spec.letter ? { cover_photo: spec.cover_photo ?? 'auto' } : {}),
    ...(spec.kind === 'pptx' ? { closing_photo: spec.closing_photo ?? 'auto' } : {}),
    total: all.length
  };
  // Ett kalkylblad läses med formlerna som text och det de ger bredvid (§ 70.5).
  const calc = spec.kind === 'xlsx' ? new SheetCalc(spec.sheets ?? []) : null;
  const full = all
    .map((item, i) => ({ item, position: i + 1 }))
    .filter((x) => !wanted || wanted.has(x.position))
    .map((x) => (calc ? sheetForModel(calc, x.position - 1, x.position, opts.rowStart) : forModelItem(spec.kind, x.item, x.position)));
  const out: DocumentForModel = {
    ...meta,
    items: full,
    ...(calc
      ? {
          note:
            'Rad 1 är rubrikraden (columns[].label); rows[0] är rad `first_row`. Formler står som text ("=SUM(B2:B10)") och det de ger ' +
            'står i formula_results. Ändra enskilda celler med set_cells — ersätt inte hela bladet.'
        }
      : {})
  };
  if (JSON.stringify(out).length <= MODEL_DOCUMENT_CHAR_CAP) return out;
  return {
    ...meta,
    items: all.map((item, i) => headline(spec.kind, item, i + 1)),
    note: 'Dokumentet är för stort för att visas helt. Det här är rubrikerna — anropa read_document igen med `positions` för de delar du ska ändra.'
  };
}

/** Blad som chatten bara sett en del av får inte skrivas över av den. */
export function sheetTooLargeForAgent(sheet: SheetSpec | undefined): boolean {
  return !!sheet && sheet.rows.length > MODEL_SHEET_ROW_CAP;
}

// ── Dokumenten i en chatt, som chatten får veta om dem ────────────────────

export interface ChatDocumentRef {
  user_file_id: string;
  filename: string;
  doc_kind: string;
  editable?: boolean;
}

export const MAX_CHAT_DOCUMENTS_IN_PROMPT = 8;

/**
 * Redigerbara dokument i tråden, senast nämnda sist, utan dubbletter (ett
 * dokument som ändrats flera gånger förekommer på flera svar).
 */
export function collectChatDocuments(
  messages: Array<{ generated_files?: ChatDocumentRef[] }>
): ChatDocumentRef[] {
  const byId = new Map<string, ChatDocumentRef>();
  for (const m of messages) {
    for (const f of m.generated_files ?? []) {
      if (!f || !f.editable || !RECORD_ID.test(String(f.user_file_id))) continue;
      byId.delete(f.user_file_id);
      byId.set(f.user_file_id, f);
    }
  }
  return Array.from(byId.values()).slice(-MAX_CHAT_DOCUMENTS_IN_PROMPT);
}

/**
 * Systempromptens block om dokumenten i chatten. Tomt när inga finns.
 * `openId` (dokumentet i panelen) godtas bara om det hör till tråden.
 * Filnamnen är systemets egna (slug + datum) — ingen fri text från modellen.
 */
export function chatDocumentsBlock(docs: ChatDocumentRef[], openId?: string): string {
  if (!docs.length) return '';
  const open = openId && docs.some((d) => d.user_file_id === openId) ? openId : '';
  const lines = docs.map((d) => {
    const name = String(d.filename).replace(/[^\w.\- ]/g, '').slice(0, 120);
    const kind = String(d.doc_kind).replace(/[^a-z]/g, '');
    return `- ${name} (${kind}) user_file_id=${d.user_file_id}${d.user_file_id === open ? ' — ÖPPET: användaren tittar på det här dokumentet just nu' : ''}`;
  });
  return (
    'DOKUMENT I CHATTEN (skapade i det här samtalet; ändras med read_document + edit_document, byter format med export_document):\n' +
    lines.join('\n') +
    '\nSäger användaren "den", "presentationen", "dokumentet" eller "bild 3" utan att peka ut vilket, ' +
    `menas ${open ? 'det öppna dokumentet' : 'det senaste i listan'}.`
  );
}
