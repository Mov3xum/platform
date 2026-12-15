/**
 * Maskning av anbud och andra upphandlingshandlingar (CLAUDE.md § 71) — ren,
 * enhetstestad domänlogik som delas av editorn (klient), route-handlers och
 * serverns bildbehandling.
 *
 * En maskning är en rektangel på en sida, uttryckt som ANDELAR av sidans
 * bredd och höjd (0–1). Samma rektangel räknas om till pixlar av servern,
 * alltid utåt (aldrig en pixel för lite) och med en säkerhetsmarginal.
 */
import type { Role } from './index';

/** Lagrum som en maskning kan hänföras till. Förslag — juristen bekräftar. */
export const REDACTION_BASES = ['osl_31_16', 'osl_19_3', 'osl_21_7', 'osl_18_8', 'other'] as const;
export type RedactionBasis = (typeof REDACTION_BASES)[number];

export const REDACTION_BASIS_LABELS: Record<RedactionBasis, string> = {
  osl_31_16: '31 kap. 16 § OSL',
  osl_19_3: '19 kap. 3 § OSL',
  osl_21_7: '21 kap. 7 § OSL',
  osl_18_8: '18 kap. 8 § OSL',
  other: 'Annan grund'
};

export const REDACTION_BASIS_HINTS: Record<RedactionBasis, string> = {
  osl_31_16: 'Anbudsgivarens affärs- eller driftförhållanden',
  osl_19_3: 'Det allmännas ekonomiska intresse i upphandlingen',
  osl_21_7: 'Personuppgifter som kan behandlas i strid med dataskyddsreglerna',
  osl_18_8: 'Säkerhets- eller bevakningsåtgärd',
  other: 'Anges i beslutet'
};

export const DEFAULT_REDACTION_BASIS: RedactionBasis = 'osl_31_16';

export const REDACTION_STATUSES = ['draft', 'processing', 'done'] as const;
export type RedactionStatus = (typeof REDACTION_STATUSES)[number];

export const REDACTION_STATUS_LABELS: Record<RedactionStatus, string> = {
  draft: 'Pågår',
  processing: 'Maskad fil skapas',
  done: 'Maskad fil klar'
};

/** Upplösning på den maskade filens sidbilder (punkter per tum). */
export const REDACTION_DPI_OPTIONS = [110, 150, 200] as const;
export type RedactionDpi = (typeof REDACTION_DPI_OPTIONS)[number];
export const DEFAULT_REDACTION_DPI: RedactionDpi = 150;

export const REDACTION_DPI_LABELS: Record<RedactionDpi, string> = {
  110: 'Liten fil (110 dpi)',
  150: 'Standard (150 dpi)',
  200: 'Hög skärpa (200 dpi)'
};

/** Gränser — samma i klient, route och schema (migration 1700000235). */
export const REDACTION_MAX_ORIGINAL_BYTES = 30 * 1024 * 1024;
export const REDACTION_MAX_PAGES = 400;
export const REDACTION_MAX_MASKS = 4000;
export const REDACTION_MAX_PAGE_PIXELS = 9_000_000;
export const REDACTION_MAX_PAGE_EDGE = 5000;
export const REDACTION_MAX_PAGE_PNG_BYTES = 28 * 1024 * 1024;
export const REDACTION_MAX_OUTPUT_BYTES = 250 * 1024 * 1024;
/** Minsta sida på en maskning, som andel av sidan (mindre = feldrag). */
export const REDACTION_MIN_SIZE = 0.003;
/** Pixlar som varje maskning växer med åt alla håll när den målas. */
export const REDACTION_PIXEL_PAD = 2;

export const REDACTION_CREATE_ROLES: Role[] = ['admin', 'incubator_lead', 'coach'];
export const REDACTION_LEAD_ROLES: Role[] = ['admin', 'incubator_lead'];

export interface RedactionMask {
  id: string;
  /** Sidnummer, 1 = första sidan. */
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  basis: RedactionBasis;
  /**
   * Varifrån rutan kom: ett AI-förslag eller plattformens mönsterregel som en
   * människa godkänt (§ 71.7). Saknas = ritad eller sökt fram för hand.
   * Påverkar inte hur rutan maskas.
   */
  origin?: 'ai' | 'pattern';
}

export interface PixelRect {
  x0: number;
  y0: number;
  /** Exklusiv högerkant. */
  x1: number;
  /** Exklusiv nederkant. */
  y1: number;
}

export function isRedactionBasis(value: unknown): value is RedactionBasis {
  return typeof value === 'string' && (REDACTION_BASES as readonly string[]).includes(value);
}

export function isRedactionDpi(value: unknown): value is RedactionDpi {
  return typeof value === 'number' && (REDACTION_DPI_OPTIONS as readonly number[]).includes(value);
}

export function normalizeRedactionStatus(value: unknown): RedactionStatus {
  return typeof value === 'string' && (REDACTION_STATUSES as readonly string[]).includes(value)
    ? (value as RedactionStatus)
    : 'draft';
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function cleanMaskId(value: unknown, fallback: string): string {
  const s = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) : '';
  return s || fallback;
}

/**
 * Tvingar in godtycklig indata i giltiga maskningar. Det som inte går att
 * tolka släpps och räknas i `dropped` — anroparen avgör om det är ett fel.
 * En maskning som sticker utanför sidan klipps mot sidans kant.
 */
export function normalizeRedactionMasks(
  input: unknown,
  pageCount: number
): { masks: RedactionMask[]; dropped: number } {
  if (!Array.isArray(input)) return { masks: [], dropped: 0 };
  const masks: RedactionMask[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (let i = 0; i < input.length; i++) {
    const raw = input[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') {
      dropped++;
      continue;
    }
    const page = Number(raw.page);
    const x = Number(raw.x);
    const y = Number(raw.y);
    const w = Number(raw.w);
    const h = Number(raw.h);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > pageCount ||
      ![x, y, w, h].every((n) => Number.isFinite(n)) ||
      w <= 0 ||
      h <= 0
    ) {
      dropped++;
      continue;
    }
    const x0 = clamp01(x);
    const y0 = clamp01(y);
    const x1 = clamp01(x + w);
    const y1 = clamp01(y + h);
    if (x1 - x0 < REDACTION_MIN_SIZE || y1 - y0 < REDACTION_MIN_SIZE) {
      dropped++;
      continue;
    }
    if (masks.length >= REDACTION_MAX_MASKS) {
      dropped++;
      continue;
    }
    let id = cleanMaskId(raw.id, `m${i + 1}`);
    while (seen.has(id)) id = `${id}x`.slice(0, 30);
    seen.add(id);
    masks.push({
      id,
      page,
      x: round6(x0),
      y: round6(y0),
      w: round6(x1 - x0),
      h: round6(y1 - y0),
      basis: isRedactionBasis(raw.basis) ? raw.basis : DEFAULT_REDACTION_BASIS,
      ...(raw.origin === 'ai' || raw.origin === 'pattern' ? { origin: raw.origin } : {})
    });
  }
  masks.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return { masks, dropped };
}

/**
 * Maskningens yta i pixlar. Avrundas alltid UTÅT (golv på start, tak på slut)
 * och växer med `pad` pixlar åt alla håll, så kantutjämnade tecken som precis
 * tangerar rutan också täcks. Klipps mot bildens kanter.
 */
export function redactionPixelRect(
  mask: Pick<RedactionMask, 'x' | 'y' | 'w' | 'h'>,
  width: number,
  height: number,
  pad: number = REDACTION_PIXEL_PAD
): PixelRect {
  const x0 = Math.max(0, Math.floor(mask.x * width) - pad);
  const y0 = Math.max(0, Math.floor(mask.y * height) - pad);
  const x1 = Math.min(width, Math.ceil((mask.x + mask.w) * width) + pad);
  const y1 = Math.min(height, Math.ceil((mask.y + mask.h) * height) + pad);
  return { x0, y0, x1: Math.max(x1, x0), y1: Math.max(y1, y0) };
}

export function masksForPage(masks: readonly RedactionMask[], page: number): RedactionMask[] {
  return masks.filter((m) => m.page === page);
}

export interface RedactionSummary {
  total: number;
  pages: number;
  byBasis: { basis: RedactionBasis; label: string; count: number; pages: number[] }[];
}

/** Sammanställning per lagrum — underlag för beslutet om utlämnande. */
export function summarizeRedactionMasks(masks: readonly RedactionMask[]): RedactionSummary {
  const pages = new Set<number>();
  const per = new Map<RedactionBasis, { count: number; pages: Set<number> }>();
  for (const m of masks) {
    pages.add(m.page);
    const row = per.get(m.basis) ?? { count: 0, pages: new Set<number>() };
    row.count++;
    row.pages.add(m.page);
    per.set(m.basis, row);
  }
  return {
    total: masks.length,
    pages: pages.size,
    byBasis: REDACTION_BASES.filter((b) => per.has(b)).map((b) => ({
      basis: b,
      label: REDACTION_BASIS_LABELS[b],
      count: per.get(b)!.count,
      pages: [...per.get(b)!.pages].sort((a, c) => a - c)
    }))
  };
}

/** "1–3, 7, 9–10" av en sorterad sidlista. */
export function formatPageRanges(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start: number | null = null;
  let prev: number | null = null;
  for (const p of sorted) {
    if (start === null || prev === null) {
      start = p;
    } else if (p !== prev + 1) {
      parts.push(start === prev ? `${start}` : `${start}–${prev}`);
      start = p;
    }
    prev = p;
  }
  if (start !== null && prev !== null) parts.push(start === prev ? `${start}` : `${start}–${prev}`);
  return parts.join(', ');
}

/** Skalan en sida renderas i för vald upplösning, sänkt så att pixeltaken hålls. */
export function redactionRenderScale(pageWidthPt: number, pageHeightPt: number, dpi: number): number {
  let scale = dpi / 72;
  const w = pageWidthPt * scale;
  const h = pageHeightPt * scale;
  const edge = Math.max(w, h);
  if (edge > REDACTION_MAX_PAGE_EDGE) scale *= REDACTION_MAX_PAGE_EDGE / edge;
  const pixels = pageWidthPt * scale * (pageHeightPt * scale);
  if (pixels > REDACTION_MAX_PAGE_PIXELS) scale *= Math.sqrt(REDACTION_MAX_PAGE_PIXELS / pixels) * 0.995;
  return scale;
}

/** Rensar ett visningsnamn: en rad, utan styrtecken, kapat. */
export function cleanRedactionText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\b\d{6,8}[-+]?\d{4}\b/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Filnamnet på den maskade filen: "<original> (maskad).pdf". */
export function maskedFilename(originalName: string): string {
  const base = (originalName || 'handling')
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 120);
  return `${base || 'handling'} (maskad).pdf`;
}

export interface RedactionViewer {
  id: string;
  tenant: string;
  roles: readonly Role[];
}

export interface RedactionAccessRecord {
  tenant: string;
  created_by?: string | null;
  shared_with?: readonly string[] | null;
}

function hasAnyRole(roles: readonly Role[], wanted: readonly Role[]): boolean {
  return roles.some((r) => wanted.includes(r));
}

/** Får skapa ett maskningsärende. */
export function canCreateRedaction(roles: readonly Role[]): boolean {
  return hasAnyRole(roles, REDACTION_CREATE_ROLES);
}

/**
 * Får se och arbeta i ärendet: ledningen, den som lade upp handlingen och de
 * kollegor som uttryckligen fått åtkomst. Speglar kollektionens list/view-
 * regel — anbud omfattas av sekretess och ska inte synas för hela personalen.
 */
export function canAccessRedaction(viewer: RedactionViewer, record: RedactionAccessRecord): boolean {
  if (!viewer.id || !viewer.tenant || viewer.tenant !== record.tenant) return false;
  if (hasAnyRole(viewer.roles, REDACTION_LEAD_ROLES)) return true;
  if (!hasAnyRole(viewer.roles, REDACTION_CREATE_ROLES)) return false;
  if (record.created_by && record.created_by === viewer.id) return true;
  return Array.isArray(record.shared_with) && record.shared_with.includes(viewer.id);
}

/** Får dela ärendet med kollegor eller ta bort det: ledningen eller den som lade upp det. */
export function canManageRedaction(viewer: RedactionViewer, record: RedactionAccessRecord): boolean {
  if (!canAccessRedaction(viewer, record)) return false;
  return hasAnyRole(viewer.roles, REDACTION_LEAD_ROLES) || record.created_by === viewer.id;
}

/** Kontrollrapporten som sparas med den maskade filen. */
export interface RedactionReport {
  pages: number;
  masks: number;
  maskedPages: number;
  /** Maskerade ytor som kontrollerats pixel för pixel i den färdiga filen. */
  pixelCheckedMasks: number;
  /** Tecken text som gick att läsa ut ur den färdiga filen (ska vara 0). */
  textChars: number;
  annotations: number;
  attachments: number;
  hasJavascript: boolean;
  hasOutline: boolean;
  hasForms: boolean;
  hasXmpMetadata: boolean;
  /** Varje sida består av exakt en bild och inget annat. */
  imagesOnly: boolean;
  /**
   * PDF-revisioner i den färdiga filen. Ska vara 1: fler betyder att filen
   * sparats som tillägg och att tidigare innehåll kan ligga kvar. 0 = rapporten
   * skapades innan revisionerna kontrollerades (§ 71.12).
   */
  revisions: number;
  dpi: number;
  outputBytes: number;
  originalSha256: string;
  outputSha256: string;
  checkedAt: string;
  ok: boolean;
}

export function normalizeRedactionReport(value: unknown): RedactionReport | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  const num = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k] as number) ? (r[k] as number) : 0);
  const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '');
  if (!str('outputSha256')) return null;
  return {
    pages: num('pages'),
    masks: num('masks'),
    maskedPages: num('maskedPages'),
    pixelCheckedMasks: num('pixelCheckedMasks'),
    textChars: num('textChars'),
    annotations: num('annotations'),
    attachments: num('attachments'),
    hasJavascript: r.hasJavascript === true,
    hasOutline: r.hasOutline === true,
    hasForms: r.hasForms === true,
    hasXmpMetadata: r.hasXmpMetadata === true,
    imagesOnly: r.imagesOnly === true,
    revisions: num('revisions'),
    dpi: num('dpi'),
    outputBytes: num('outputBytes'),
    originalSha256: str('originalSha256'),
    outputSha256: str('outputSha256'),
    checkedAt: str('checkedAt'),
    ok: r.ok === true
  };
}

/**
 * Antal avslutningar (`%%EOF`) i en PDF:s byte — i praktiken antalet
 * revisioner. Används när en nedladdad fil jämförs med den som skapades här
 * (§ 71.12): en fil som öppnats och sparats i ett annat program har ofta två.
 * Serverns kontroll av den maskade filen är strängare (pdf-structure.ts).
 */
export function countPdfEndMarkers(bytes: Uint8Array): number {
  // "%%EOF"
  let count = 0;
  for (let i = 0; i + 4 < bytes.length; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x25 && bytes[i + 2] === 0x45 && bytes[i + 3] === 0x4f && bytes[i + 4] === 0x46) {
      count++;
      i += 4;
    }
  }
  return count;
}

// ─── Sökvägar ─────────────────────────────────────────────────────────────

/** Listan: upphandlingens maskningar, eller den fristående sidan med alla ärenden. */
export function redactionListHref(procurementId?: string | null): string {
  return procurementId ? `/upphandlingar/${procurementId}/maskning` : '/upphandlingar/maskning';
}

/** Ett ärende — under sin upphandling när det har en, annars fristående. */
export function redactionCaseHref(procurementId: string | null | undefined, id: string): string {
  return `${redactionListHref(procurementId)}/${id}`;
}

// ─── Gallring ─────────────────────────────────────────────────────────────

/**
 * Ett ärende (original, maskningar, maskad fil) tas bort automatiskt så här
 * många dagar efter senaste ändring, om det inte markerats "Behåll".
 * GDPR art. 5.1 e: originalen kan innehålla personuppgifter och
 * affärshemligheter och ska inte ligga kvar längre än arbetet kräver.
 */
export const REDACTION_RETENTION_DAYS = 365;
export const REDACTION_RETENTION_MIN_DAYS = 30;

/**
 * Tolkar miljövariabeln MOVEXUM_RETENTION_REDACTIONS_DAYS. Tomt eller ogiltigt
 * ⇒ standard; "0" eller "off" ⇒ `null` (gallringen avstängd); under golvet ⇒
 * golvet (ett felskrivet värde får aldrig radera pågående arbete).
 */
export function resolveRedactionRetentionDays(raw: string | null | undefined): number | null {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '0' || value === 'off') return null;
  if (!/^\d{1,5}$/.test(value)) return REDACTION_RETENTION_DAYS;
  const n = Number(value);
  if (n < REDACTION_RETENTION_MIN_DAYS) return REDACTION_RETENTION_MIN_DAYS;
  return Math.min(n, 3650);
}

function parsePbDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value.includes('T') ? value : value.replace(' ', 'T'));
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Datumet (ÅÅÅÅ-MM-DD) då ärendet tas bort automatiskt. `null` = tas inte
 * bort: markerat "Behåll", gallringen avstängd eller datum saknas.
 */
export function redactionExpiryDate(
  row: { updated?: string | null; created?: string | null; keep?: boolean | null },
  days: number | null
): string | null {
  if (row.keep === true || days === null) return null;
  const base = parsePbDate(row.updated) ?? parsePbDate(row.created);
  if (base === null) return null;
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

/** Har ärendet passerat sin gallringstid? */
export function isRedactionExpired(
  row: { updated?: string | null; created?: string | null; keep?: boolean | null },
  days: number | null,
  nowMs: number
): boolean {
  if (row.keep === true || days === null) return false;
  const base = parsePbDate(row.updated) ?? parsePbDate(row.created);
  return base !== null && base + days * 86_400_000 < nowMs;
}

// ─── Utlämnande ───────────────────────────────────────────────────────────

/**
 * Lagrummen som maskningarna stöder sig på, som text till diariets
 * utlämnandelogg: "31 kap. 16 § OSL, 19 kap. 3 § OSL". "Annan grund" tas inte
 * med — den skriver människan själv.
 */
export function redactionBasisText(masks: readonly RedactionMask[]): string {
  const used = new Set(masks.map((m) => m.basis));
  return REDACTION_BASES.filter((b) => b !== 'other' && used.has(b))
    .map((b) => REDACTION_BASIS_LABELS[b])
    .join(', ');
}
