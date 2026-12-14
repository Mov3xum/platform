/**
 * AI-förslag på maskningar (CLAUDE.md § 71.7) — ren, enhetstestad logik som
 * delas av editorn (klient) och servern.
 *
 * Ett förslag är en ruta på en sida, precis som en maskning, men den målas
 * ALDRIG över i den maskade filen. Bara en maskning gör det, och en maskning
 * skapas först när en människa godkänner förslaget.
 *
 * Flödet: webbläsaren läser sidans text som RADER med läge, servern skickar
 * raderna (personnummer överskrivna) till modellen, modellen pekar ut rad +
 * ordagrant citat, servern kontrollerar att citatet står på raden och svarar
 * med teckenintervall, webbläsaren räknar om intervallet till en ruta.
 */
import {
  DEFAULT_REDACTION_BASIS,
  REDACTION_MIN_SIZE,
  cleanRedactionText,
  isRedactionBasis,
  type RedactionBasis,
  type RedactionMask
} from './tender-redaction';

// ─── Kategorier ───────────────────────────────────────────────────────────

export const REDACTION_SUGGESTION_CATEGORIES = [
  'personuppgift',
  'pris',
  'affarshemlighet',
  'referens',
  'sakerhet',
  'annat'
] as const;
export type RedactionSuggestionCategory = (typeof REDACTION_SUGGESTION_CATEGORIES)[number];

export const REDACTION_SUGGESTION_CATEGORY_LABELS: Record<RedactionSuggestionCategory, string> = {
  personuppgift: 'Personuppgift',
  pris: 'Pris och kalkyl',
  affarshemlighet: 'Affärshemlighet',
  referens: 'Kund eller referens',
  sakerhet: 'Säkerhet',
  annat: 'Annat'
};

/** Vad modellen ska leta efter per kategori — står i prompten och i hjälptexten. */
export const REDACTION_SUGGESTION_CATEGORY_HINTS: Record<RedactionSuggestionCategory, string> = {
  personuppgift: 'Namn på enskilda personer, kontaktuppgifter, cv-uppgifter, personnummer',
  pris: 'Priser, timpriser, rabatter, kalkyler, marginaler, påslag',
  affarshemlighet: 'Arbetsmetoder, tekniska lösningar, affärsplaner, bemanning, uppgifter om bolagets ekonomi som inte är offentliga',
  referens: 'Namngivna kunder, referensuppdrag och referenspersoner',
  sakerhet: 'Säkerhetsåtgärder, inloggnings- och skyddsuppgifter',
  annat: 'Annat som kan vara känsligt'
};

/** Lagrummet som föreslås för en kategori. Människan kan alltid ändra det. */
export const REDACTION_SUGGESTION_DEFAULT_BASIS: Record<RedactionSuggestionCategory, RedactionBasis> = {
  personuppgift: 'osl_21_7',
  pris: 'osl_31_16',
  affarshemlighet: 'osl_31_16',
  referens: 'osl_31_16',
  sakerhet: 'osl_18_8',
  annat: 'other'
};

export function isRedactionSuggestionCategory(value: unknown): value is RedactionSuggestionCategory {
  return typeof value === 'string' && (REDACTION_SUGGESTION_CATEGORIES as readonly string[]).includes(value);
}

// ─── Gränser ──────────────────────────────────────────────────────────────

/** Sparade förslag per ärende (väntande + avvisade). */
export const REDACTION_MAX_SUGGESTIONS = 3000;
/** Tecken text per anrop till modellen. */
// Mindre omgångar ger snabbare svar och tätare besked om läget (incident 2026-12-14).
export const REDACTION_AI_MAX_CHARS = 6000;
export const REDACTION_AI_MAX_LINES = 240;
// Servern tar emot den äldre, större omgången också: en flik som laddades före
// en deploy skickar 9 000 tecken och ska inte få fel.
export const REDACTION_AI_ACCEPT_CHARS = 9000;
export const REDACTION_AI_ACCEPT_LINES = 320;
export const REDACTION_AI_MAX_LINE_CHARS = 500;
export const REDACTION_AI_REASON_MAX = 120;

// ─── Sparade förslag ──────────────────────────────────────────────────────

export type RedactionSuggestionStatus = 'pending' | 'dismissed';

export interface RedactionSuggestion {
  id: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  basis: RedactionBasis;
  category: RedactionSuggestionCategory;
  /** Kort skäl från modellen eller plattformen, t.ex. "Timpris". */
  reason: string;
  status: RedactionSuggestionStatus;
  /** `pattern` = hittat av plattformens egen mönsterregel (personnummer), inte av AI. */
  source: 'ai' | 'pattern';
  /**
   * Uppgiften står inte rakt ut: texten röjer något indirekt (en kund som går
   * att känna igen, ett pris som går att räkna fram). Skälet säger vad.
   */
  indirect?: boolean;
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Tvingar in godtycklig indata i giltiga förslag (samma regler för läget som
 * för maskningar). Det som inte går att tolka släpps och räknas.
 */
export function normalizeRedactionSuggestions(
  input: unknown,
  pageCount: number
): { suggestions: RedactionSuggestion[]; dropped: number } {
  if (!Array.isArray(input)) return { suggestions: [], dropped: 0 };
  const suggestions: RedactionSuggestion[] = [];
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
    if (x1 - x0 < REDACTION_MIN_SIZE || y1 - y0 < REDACTION_MIN_SIZE || suggestions.length >= REDACTION_MAX_SUGGESTIONS) {
      dropped++;
      continue;
    }
    let id = typeof raw.id === 'string' ? raw.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) : '';
    if (!id) id = `s${i + 1}`;
    while (seen.has(id)) id = `${id}x`.slice(0, 30);
    seen.add(id);
    const category = isRedactionSuggestionCategory(raw.category) ? raw.category : 'annat';
    suggestions.push({
      id,
      page,
      x: round6(x0),
      y: round6(y0),
      w: round6(x1 - x0),
      h: round6(y1 - y0),
      basis: isRedactionBasis(raw.basis) ? raw.basis : REDACTION_SUGGESTION_DEFAULT_BASIS[category],
      category,
      reason: cleanRedactionText(raw.reason, REDACTION_AI_REASON_MAX),
      status: raw.status === 'dismissed' ? 'dismissed' : 'pending',
      source: raw.source === 'pattern' ? 'pattern' : 'ai',
      ...(raw.indirect === true && raw.source !== 'pattern' ? { indirect: true } : {})
    });
  }
  suggestions.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return { suggestions, dropped };
}

type Box = { page: number; x: number; y: number; w: number; h: number };

/** Ligger rutans mittpunkt inuti någon av de andra rutorna på samma sida? */
export function redactionBoxCovered(box: Box, others: readonly Box[]): boolean {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return others.some((o) => o.page === box.page && cx >= o.x && cx <= o.x + o.w && cy >= o.y && cy <= o.y + o.h);
}

/**
 * Lägger nya förslag till de sparade. Ett nytt förslag släpps när ytan redan
 * är maskad, redan föreslagen eller redan avvisad — en ny körning ska inte
 * komma tillbaka med det människan redan tagit ställning till.
 */
export function mergeRedactionSuggestions(
  existing: readonly RedactionSuggestion[],
  incoming: readonly RedactionSuggestion[],
  masks: readonly RedactionMask[]
): { suggestions: RedactionSuggestion[]; added: number; skipped: number } {
  const out = [...existing];
  let added = 0;
  let skipped = 0;
  for (const s of incoming) {
    if (out.length >= REDACTION_MAX_SUGGESTIONS || redactionBoxCovered(s, masks) || redactionBoxCovered(s, out)) {
      skipped++;
      continue;
    }
    out.push(s);
    added++;
  }
  out.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return { suggestions: out, added, skipped };
}

/** Maskningen som skapas när ett förslag godkänns. */
export function maskFromSuggestion(s: RedactionSuggestion, id: string, basis?: RedactionBasis): RedactionMask {
  return {
    id,
    page: s.page,
    x: s.x,
    y: s.y,
    w: s.w,
    h: s.h,
    basis: basis ?? s.basis ?? DEFAULT_REDACTION_BASIS,
    origin: s.source === 'pattern' ? 'pattern' : 'ai'
  };
}

export interface RedactionSuggestionSummary {
  pending: number;
  dismissed: number;
  byCategory: { category: RedactionSuggestionCategory; label: string; pending: number }[];
}

export function summarizeRedactionSuggestions(list: readonly RedactionSuggestion[]): RedactionSuggestionSummary {
  const per = new Map<RedactionSuggestionCategory, number>();
  let pending = 0;
  let dismissed = 0;
  for (const s of list) {
    if (s.status === 'dismissed') {
      dismissed++;
      continue;
    }
    pending++;
    per.set(s.category, (per.get(s.category) ?? 0) + 1);
  }
  return {
    pending,
    dismissed,
    byCategory: REDACTION_SUGGESTION_CATEGORIES.filter((c) => per.has(c)).map((c) => ({
      category: c,
      label: REDACTION_SUGGESTION_CATEGORY_LABELS[c],
      pending: per.get(c)!
    }))
  };
}

// ─── Sidans text som rader ────────────────────────────────────────────────

/** Ett textstycke ur sidan, med läge som andelar av sidan (vågrät text). */
export interface RedactionTextItem {
  str: string;
  x: number;
  /** Överkant. */
  y: number;
  w: number;
  h: number;
}

interface LineSegment {
  /** Teckenintervall i radens text. */
  start: number;
  end: number;
  x: number;
  w: number;
}

export interface RedactionTextLine {
  /** Löpnummer inom anropet — det modellen pekar på. */
  id: number;
  page: number;
  text: string;
  y: number;
  h: number;
  segs: LineSegment[];
}

/**
 * Sätter ihop sidans textstycken till rader: stycken som överlappar i höjdled
 * hör till samma rad och läggs i läsordning från vänster. `firstId` är
 * löpnumret för sidans första rad.
 */
export function buildRedactionLines(items: readonly RedactionTextItem[], page: number, firstId: number): RedactionTextLine[] {
  const usable = items
    .filter((it) => it.str.trim().length > 0 && it.w > 0 && it.h > 0)
    .map((it) => ({ ...it, cy: it.y + it.h / 2 }))
    .sort((a, b) => a.cy - b.cy || a.x - b.x);
  const groups: (typeof usable)[] = [];
  for (const it of usable) {
    const last = groups[groups.length - 1];
    if (last) {
      const ref = last[0];
      const overlap = Math.min(ref.y + ref.h, it.y + it.h) - Math.max(ref.y, it.y);
      if (overlap > Math.min(ref.h, it.h) * 0.5) {
        last.push(it);
        continue;
      }
    }
    groups.push([it]);
  }
  const lines: RedactionTextLine[] = [];
  for (const group of groups) {
    group.sort((a, b) => a.x - b.x);
    let text = '';
    const segs: LineSegment[] = [];
    let top = Infinity;
    let bottom = -Infinity;
    let prevRight = -Infinity;
    for (const it of group) {
      const charWidth = it.w / it.str.length;
      if (text && !/\s$/.test(text) && !/^\s/.test(it.str) && it.x - prevRight > charWidth * 0.2) text += ' ';
      const start = text.length;
      text += it.str;
      segs.push({ start, end: text.length, x: it.x, w: it.w });
      top = Math.min(top, it.y);
      bottom = Math.max(bottom, it.y + it.h);
      prevRight = it.x + it.w;
    }
    if (text.length > REDACTION_AI_MAX_LINE_CHARS) text = text.slice(0, REDACTION_AI_MAX_LINE_CHARS);
    lines.push({ id: firstId + lines.length, page, text, y: top, h: bottom - top, segs });
  }
  return lines;
}

/**
 * Rutan för ett teckenintervall på en rad. Läget inom ett textstycke räknas
 * ur styckets bredd (tecknen antas lika breda), så rutan tas till med ett
 * teckens marginal åt varje håll och lite i höjdled.
 */
export function redactionRectForRange(
  line: RedactionTextLine,
  start: number,
  end: number
): { x: number; y: number; w: number; h: number } | null {
  let left = Infinity;
  let right = -Infinity;
  let pad = 0;
  for (const seg of line.segs) {
    const a = Math.max(start, seg.start);
    const b = Math.min(end, seg.end);
    if (b <= a) continue;
    const len = seg.end - seg.start;
    const cw = seg.w / len;
    left = Math.min(left, seg.x + cw * (a - seg.start));
    right = Math.max(right, seg.x + cw * (b - seg.start));
    pad = Math.max(pad, cw);
  }
  if (!Number.isFinite(left) || right <= left) return null;
  const x0 = clamp01(left - pad);
  const x1 = clamp01(right + pad);
  const y0 = clamp01(line.y - line.h * 0.12);
  const y1 = clamp01(line.y + line.h * 1.18);
  if (x1 - x0 < REDACTION_MIN_SIZE || y1 - y0 < REDACTION_MIN_SIZE) return null;
  return { x: round6(x0), y: round6(y0), w: round6(x1 - x0), h: round6(y1 - y0) };
}

/** Delar raderna i omgångar som ryms i ett anrop. */
export function chunkRedactionLines<T extends { text: string }>(lines: readonly T[]): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  for (const line of lines) {
    const size = line.text.length + 8;
    if (current.length > 0 && (chars + size > REDACTION_AI_MAX_CHARS || current.length >= REDACTION_AI_MAX_LINES)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(line);
    chars += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

// ─── Det som skickas till modellen ────────────────────────────────────────

/** En rad så som den skickas från webbläsaren till servern. */
export interface RedactionAiLine {
  id: number;
  page: number;
  text: string;
}

const PERSONNUMMER = /(?<!\d)(?:19|20)?\d{6}[-+]?\d{4}(?!\d)/g;

function luhnOk(ten: string): boolean {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    let d = Number(ten[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Sifferföljder med personnumrets form (giltig månad och dag). Hittas av
 * plattformen själv — de skickas aldrig till modellen (`scrubPersonnummer`)
 * och blir egna förslag. `checksum` säger om kontrollsiffran stämmer; utan
 * den kan det lika gärna vara ett telefonnummer.
 */
export function findPersonnummer(text: string): { start: number; end: number; checksum: boolean }[] {
  const out: { start: number; end: number; checksum: boolean }[] = [];
  for (const m of text.matchAll(PERSONNUMMER)) {
    const digits = m[0].replace(/\D/g, '');
    const ten = digits.length === 12 ? digits.slice(2) : digits;
    const month = Number(ten.slice(2, 4));
    const day = Number(ten.slice(4, 6));
    // Månad 01–12, dag 01–31 (samordningsnummer: dag + 60).
    if (month < 1 || month > 12) continue;
    if (!((day >= 1 && day <= 31) || (day >= 61 && day <= 91))) continue;
    out.push({ start: m.index!, end: m.index! + m[0].length, checksum: luhnOk(ten) });
  }
  return out;
}

/** Skriver över personnummer med X, tecken för tecken, så att lägena i texten består. */
export function scrubPersonnummer(text: string): string {
  let out = text;
  for (const r of findPersonnummer(text)) {
    out = out.slice(0, r.start) + out.slice(r.start, r.end).replace(/\d/g, 'X') + out.slice(r.end);
  }
  return out;
}

/** Tar emot raderna från webbläsaren. `null` = anropet är ogiltigt eller för stort. */
export function parseRedactionAiLines(input: unknown, pageCount: number): RedactionAiLine[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > REDACTION_AI_ACCEPT_LINES) return null;
  const lines: RedactionAiLine[] = [];
  const seen = new Set<number>();
  let chars = 0;
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const id = Number(r.id);
    const page = Number(r.page);
    if (!Number.isInteger(id) || id < 0 || id > 10_000_000 || seen.has(id)) return null;
    if (!Number.isInteger(page) || page < 1 || page > pageCount) return null;
    if (typeof r.text !== 'string' || r.text.length > REDACTION_AI_MAX_LINE_CHARS) return null;
    // Styrtecken bort, längden oförändrad (lägena i raden ska bestå).
    const text = r.text.replace(/[\u0000-\u001f\u007f]/g, ' ');
    if (!text.trim()) continue;
    seen.add(id);
    chars += text.length + 8;
    lines.push({ id, page, text });
  }
  // Marginal över klientens omgångsstorlek: en omgång får inte avvisas för en rads skull.
  if (chars > REDACTION_AI_ACCEPT_CHARS + REDACTION_AI_MAX_LINE_CHARS + 8) return null;
  return lines;
}

// ─── Modellens svar ───────────────────────────────────────────────────────

/** Ett kontrollerat förslag: rad + teckenintervall som webbläsaren räknar om till en ruta. */
export interface RedactionAiFinding {
  line: number;
  start: number;
  end: number;
  category: RedactionSuggestionCategory;
  basis: RedactionBasis;
  reason: string;
  source: 'ai' | 'pattern';
  /** Modellen bedömer att texten röjer något indirekt (§ 71.11). */
  indirect?: boolean;
}

/** Text → jämförbar form (gemener, blanksteg ihopslagna) med karta tillbaka till originalets lägen. */
function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      folded += ' ';
      map.push(i);
      lastSpace = true;
    } else {
      // Ett tecken in, ett tecken ut — kartan ska stämma även för t.ex. "ß".
      const lower = ch.toLowerCase();
      folded += lower.length === 1 ? lower : ch;
      map.push(i);
      lastSpace = false;
    }
  }
  return { folded, map };
}

/** Alla förekomster av citatet i raden, som intervall i radens text. */
export function findQuoteInLine(lineText: string, quote: string): { start: number; end: number }[] {
  const { folded, map } = foldWithMap(lineText);
  const needle = foldWithMap(quote).folded.trim();
  if (needle.length < 2) return [];
  const out: { start: number; end: number }[] = [];
  let from = 0;
  for (;;) {
    const idx = folded.indexOf(needle, from);
    if (idx === -1) break;
    from = idx + needle.length;
    out.push({ start: map[idx], end: map[idx + needle.length - 1] + 1 });
  }
  return out;
}

/**
 * Kontrollerar modellens svar mot raderna som skickades. Ett förslag behålls
 * bara om raden fanns med och citatet står ORDAGRANT på den — det modellen
 * hittat på kan inte bli en ruta. Tomt citat = hela raden.
 */
export function validateRedactionAiFindings(
  raw: unknown,
  lines: readonly RedactionAiLine[]
): { findings: RedactionAiFinding[]; rejected: number } {
  const list =
    raw && typeof raw === 'object' && Array.isArray((raw as { suggestions?: unknown }).suggestions)
      ? ((raw as { suggestions: unknown[] }).suggestions as unknown[])
      : [];
  const byId = new Map(lines.map((l) => [l.id, l]));
  const findings: RedactionAiFinding[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const item of list.slice(0, 600)) {
    if (!item || typeof item !== 'object') {
      rejected++;
      continue;
    }
    const r = item as Record<string, unknown>;
    const line = byId.get(Number(r.line));
    if (!line) {
      rejected++;
      continue;
    }
    const quote = typeof r.quote === 'string' ? r.quote : '';
    const ranges = quote.trim() ? findQuoteInLine(line.text, quote) : [{ start: 0, end: line.text.length }];
    if (ranges.length === 0) {
      rejected++;
      continue;
    }
    const category = isRedactionSuggestionCategory(r.category) ? r.category : 'annat';
    const basis = isRedactionBasis(r.basis) ? r.basis : REDACTION_SUGGESTION_DEFAULT_BASIS[category];
    const reason = cleanRedactionText(r.reason, REDACTION_AI_REASON_MAX);
    const indirect = r.indirect === true;
    for (const range of ranges) {
      const key = `${line.id}:${range.start}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        line: line.id,
        start: range.start,
        end: range.end,
        category,
        basis,
        reason,
        source: 'ai',
        ...(indirect ? { indirect: true } : {})
      });
    }
  }
  return { findings, rejected };
}

/** Personnummer i raderna, som förslag från plattformens egen regel. */
export function personnummerFindings(lines: readonly RedactionAiLine[]): RedactionAiFinding[] {
  const out: RedactionAiFinding[] = [];
  for (const line of lines) {
    for (const range of findPersonnummer(line.text)) {
      out.push({
        line: line.id,
        start: range.start,
        end: range.end,
        category: 'personuppgift',
        basis: REDACTION_SUGGESTION_DEFAULT_BASIS.personuppgift,
        reason: range.checksum ? 'Personnummer' : 'Sifferföljd som liknar ett personnummer',
        source: 'pattern'
      });
    }
  }
  return out;
}

/** Tar bort AI-förslag som ligger inuti ett mönsterförslag på samma rad (samma uppgift två gånger). */
export function dedupeRedactionFindings(findings: readonly RedactionAiFinding[]): RedactionAiFinding[] {
  const patterns = findings.filter((f) => f.source === 'pattern');
  return findings.filter(
    (f) => f.source === 'pattern' || !patterns.some((p) => p.line === f.line && f.start >= p.start && f.end <= p.end)
  );
}

/** Sant när miljövariabeln stänger av AI-förslagen ("0", "off", "false"). */
export function redactionAiDisabledByEnv(raw: string | null | undefined): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '0' || v === 'off' || v === 'false';
}
