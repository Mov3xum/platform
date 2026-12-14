// Maskningsassistenten, anbudsgivarens sekretessbegäran och handläggarens
// instruktioner till AI:n (CLAUDE.md § 71.8–71.9, § 71.11).
// Ren modul: gränser, tolkning av det klienten skickar och det som sparas på
// ärendet. Ingen IO. Enhetstestad.

import { cleanRedactionText } from './tender-redaction';
import { scrubPersonnummer } from './redaction-suggestions';

/* ── Handläggarens instruktioner till AI:n (§ 71.11) ───────────────────── */

/** Instruktioner per ärende. Följer med varje omgång AI-förslag och varje fråga till assistenten. */
export const REDACTION_INSTRUCTIONS_MAX_CHARS = 4_000;

/**
 * Tvättar instruktionerna: styrtecken bort, radbrytningar kvar, personnummer
 * överskrivna, kapat vid taket. Samma funktion när texten sparas, läses och
 * skickas — klienten är aldrig gränsen.
 */
export function cleanRedactionInstructions(value: unknown): { text: string; truncated: boolean } {
  const raw = typeof value === 'string' ? value : '';
  const tidy = scrubPersonnummer(raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return tidy.length > REDACTION_INSTRUCTIONS_MAX_CHARS
    ? { text: tidy.slice(0, REDACTION_INSTRUCTIONS_MAX_CHARS), truncated: true }
    : { text: tidy, truncated: false };
}

/**
 * Färdiga rader att utgå från. Flera av dem gäller uppgifter som inte står
 * rakt ut i texten — det är där en instruktion gör störst skillnad.
 */
export const REDACTION_INSTRUCTION_EXAMPLES: ReadonlyArray<{ label: string; text: string }> = [
  {
    label: 'Priser per enhet',
    text: 'Föreslå alla timpriser, priser per enhet, rabatter och påslag. Totalt anbudspris ska inte föreslås.'
  },
  {
    label: 'Det som går att räkna fram',
    text: 'Föreslå även tal som gör att ett pris eller en marginal går att räkna fram, till exempel en summa tillsammans med antal timmar.'
  },
  {
    label: 'Offererade personer',
    text: 'Föreslå namn, cv-uppgifter och kontaktuppgifter för offererade konsulter, och beskrivningar som gör att en person går att känna igen utan att namnet står med.'
  },
  {
    label: 'Kunder som går att känna igen',
    text: 'Föreslå kunder och referensuppdrag även när kunden inte nämns vid namn men går att känna igen på bransch, ort, årtal eller uppdragets storlek.'
  },
  {
    label: 'Samarbetspartner',
    text: 'Föreslå uppgifter som visar vilka underleverantörer, system eller samarbetspartner anbudsgivaren använder, även när det bara framgår indirekt.'
  },
  {
    label: 'Föreslå inte',
    text: 'Föreslå inte uppgifter som redan är offentliga, till exempel företagens adresser och organisationsnummer.'
  }
];

/** Lägger en exempelrad sist i instruktionerna, en gång. */
export function withInstructionExample(current: string, example: string): string {
  const base = current.replace(/\s+$/, '');
  if (base.includes(example)) return current;
  return base ? `${base}\n${example}` : example;
}

/* ── Anbudsgivarens sekretessbegäran ──────────────────────────────────── */

export const REDACTION_MAX_CLAIMS = 5;
/** Text som sparas per underlag. Längre text kapas och märks. */
export const REDACTION_CLAIM_MAX_CHARS = 40_000;
export const REDACTION_CLAIM_MAX_BYTES = 15 * 1024 * 1024;
/** Så mycket av begäran följer med varje omgång AI-förslag. */
export const REDACTION_CLAIM_SUGGEST_CHARS = 5_000;
/** Så mycket följer med en fråga till assistenten. */
export const REDACTION_CLAIM_ASSISTANT_CHARS = 24_000;

export const REDACTION_CLAIM_EXTENSIONS = ['pdf', 'docx', 'txt', 'md'] as const;
export const REDACTION_CLAIM_ACCEPT = '.pdf,.docx,.txt,.md';

export interface RedactionClaim {
  id: string;
  /** Filnamn eller "Inklistrad text". */
  name: string;
  chars: number;
  /** Texten kapades vid taket. */
  truncated: boolean;
  /** Personnummer är överskrivna innan texten sparas. */
  text: string;
  added_at: string;
  added_by: string;
}

/** Det som skickas till webbläsaren: aldrig hela texten, bara en början. */
export interface RedactionClaimView {
  id: string;
  name: string;
  chars: number;
  truncated: boolean;
  preview: string;
  addedAt: string;
}

const CLAIM_ID_RE = /^[a-z0-9]{6,24}$/;

export function cleanClaimText(value: unknown): { text: string; truncated: boolean } {
  const raw = typeof value === 'string' ? value : '';
  // Styrtecken bort, radbrytningar kvar (begäran läses som löptext).
  const tidy = scrubPersonnummer(raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return tidy.length > REDACTION_CLAIM_MAX_CHARS
    ? { text: tidy.slice(0, REDACTION_CLAIM_MAX_CHARS), truncated: true }
    : { text: tidy, truncated: false };
}

/** Tvingar det som står i ärendet in i formen. Okända eller tomma poster släpps. */
export function normalizeRedactionClaims(value: unknown): RedactionClaim[] {
  if (!Array.isArray(value)) return [];
  const out: RedactionClaim[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' && CLAIM_ID_RE.test(r.id) ? r.id : '';
    if (!id || seen.has(id)) continue;
    const { text, truncated } = cleanClaimText(r.text);
    if (!text) continue;
    seen.add(id);
    out.push({
      id,
      name: cleanRedactionText(r.name, 160) || 'Underlag',
      chars: text.length,
      truncated: truncated || r.truncated === true,
      text,
      added_at: typeof r.added_at === 'string' ? r.added_at.slice(0, 40) : '',
      added_by: typeof r.added_by === 'string' ? r.added_by.slice(0, 40) : ''
    });
    if (out.length >= REDACTION_MAX_CLAIMS) break;
  }
  return out;
}

export function redactionClaimView(c: RedactionClaim): RedactionClaimView {
  return {
    id: c.id,
    name: c.name,
    chars: c.chars,
    truncated: c.truncated,
    preview: c.text.slice(0, 320).replace(/\s+/g, ' ').trim(),
    addedAt: c.added_at
  };
}

/** Begäran som ett textblock till en modell, kapat vid `max` tecken. Tomt när inget finns. */
export function redactionClaimsText(claims: readonly RedactionClaim[], max: number): string {
  if (claims.length === 0 || max <= 0) return '';
  const parts: string[] = [];
  let left = max;
  for (const c of claims) {
    if (left <= 0) break;
    const body = c.text.slice(0, left);
    parts.push(`[${c.name}]\n${body}${body.length < c.text.length ? '\n[… kapat]' : ''}`);
    left -= body.length;
  }
  return parts.join('\n\n');
}

export function isClaimFilename(name: string): boolean {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return (REDACTION_CLAIM_EXTENSIONS as readonly string[]).includes(ext);
}

/* ── Assistenten ──────────────────────────────────────────────────────── */

export const ASSISTANT_MAX_MESSAGES = 24;
export const ASSISTANT_MAX_MESSAGE_CHARS = 4_000;
/** Text per sida som tas emot. */
export const ASSISTANT_MAX_PAGE_CHARS = 14_000;
/** Text från handlingen som tas emot per fråga, alla sidor. */
export const ASSISTANT_MAX_DOC_CHARS = 600_000;
/** Markerad text (en vald ruta eller ett förslag) som följer med frågan. */
export const ASSISTANT_MAX_SELECTION_CHARS = 1_500;

export interface AssistantMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Samtalet som klienten skickar. Sista meddelandet måste vara användarens.
 * Äldre meddelanden utöver taket släpps (de senaste behålls). Ogiltigt ⇒ null.
 */
export function parseAssistantMessages(value: unknown): AssistantMessage[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: AssistantMessage[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const r = item as Record<string, unknown>;
    if (r.role !== 'user' && r.role !== 'assistant') return null;
    const content = typeof r.content === 'string' ? scrubPersonnummer(r.content).trim().slice(0, ASSISTANT_MAX_MESSAGE_CHARS) : '';
    if (!content) continue;
    out.push({ role: r.role, content });
  }
  if (out.length === 0 || out[out.length - 1].role !== 'user') return null;
  return out.slice(-ASSISTANT_MAX_MESSAGES);
}

export interface AssistantPage {
  page: number;
  text: string;
}

/**
 * Handlingens text som klienten läst ur PDF:en, sida för sida. Personnummer
 * skrivs över. Sidor utanför handlingen, dubbletter och tomma sidor släpps;
 * för mycket text ⇒ null (klienten ska då skicka färre sidor).
 */
export function parseAssistantPages(value: unknown, pageCount: number): AssistantPage[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const out: AssistantPage[] = [];
  const seen = new Set<number>();
  let total = 0;
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const r = item as Record<string, unknown>;
    const page = Number(r.page);
    if (!Number.isInteger(page) || page < 1 || page > pageCount || seen.has(page)) continue;
    const text =
      typeof r.text === 'string'
        ? scrubPersonnummer(r.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')).slice(0, ASSISTANT_MAX_PAGE_CHARS)
        : '';
    if (!text.trim()) continue;
    total += text.length;
    if (total > ASSISTANT_MAX_DOC_CHARS) return null;
    seen.add(page);
    out.push({ page, text });
  }
  return out.sort((a, b) => a.page - b.page);
}

export function cleanAssistantSelection(value: unknown): string {
  return typeof value === 'string'
    ? scrubPersonnummer(value.replace(/\s+/g, ' ')).trim().slice(0, ASSISTANT_MAX_SELECTION_CHARS)
    : '';
}

/** Sökning i handlingens text: varje ord måste finnas på sidan. Ger sida + utdrag. */
export function searchAssistantPages(
  pages: readonly AssistantPage[],
  query: string,
  limit = 8
): Array<{ page: number; snippet: string }> {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 8);
  if (words.length === 0) return [];
  const hits: Array<{ page: number; snippet: string }> = [];
  for (const p of pages) {
    const lower = p.text.toLowerCase();
    if (!words.every((w) => lower.includes(w))) continue;
    const at = lower.indexOf(words[0]);
    const from = Math.max(0, at - 120);
    hits.push({ page: p.page, snippet: p.text.slice(from, from + 420).replace(/\s+/g, ' ').trim() });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Ett lagrum som svaret bygger på, med lagtexten ordagrant. */
export interface AssistantSource {
  label: string;
  heading: string;
  text: string;
  /** "Lydelse som träder i kraft …" när det finns en. */
  note: string;
}

export interface AssistantAnswer {
  answer: string;
  /** Paragraferna assistenten läste eller hänvisar till — ur plattformens lagtext, inte ur modellen. */
  sources: AssistantSource[];
  /** Hänvisningar i svaret till paragrafer som INTE finns i lagen. */
  missing: string[];
  /** Hänvisningar till författningar utanför underlaget (kan inte prövas). */
  outside: string[];
  /** Lagtextens version, t.ex. "OSL t.o.m. SFS 2026:2141". */
  lawVersion: string;
}
