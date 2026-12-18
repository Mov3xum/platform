/**
 * Nyhetsbrevsinkorgen — underlag till nyhetsbrevet (CLAUDE.md § 74).
 *
 * En rad i `content_items` är ett TIPS eller en VALD post: något personalen,
 * ett bolag eller en extern (partner/alumn på den publika tipssidan) skickat
 * in, eller något kommunikatören plockat ur plattformens FÖRSLAG (kommande
 * event, bolagsnytt som teamet publicerat). Förslagen kopieras aldrig i
 * förväg — en rad skapas först när de väljs (`source_ref` håller spåret).
 *
 * Flödet: `new` (i inkorgen) → `picked` (valt till nästa nummer) → `used`
 * (numret skickat; sätts av kampanjmotorn, aldrig för hand) · `dismissed`
 * (avfärdat, kan tas tillbaka). Chatten LÄSER posterna (`read_content_items`)
 * och skriver utkastet; människan väljer mottagare och skickar.
 *
 * Ren, IO-fri, enhetstestad (`content-items.test.ts`). Ingen AI här →
 * riskklass n/a (utkastet i chatten är redan klassat, § 10.1).
 */

import { normalizeWebsite } from './compass-contact';

// ─── Vokabulär ──────────────────────────────────────────────────────────────

export const CONTENT_ITEM_KINDS = ['tips', 'watch', 'event', 'bolagsnytt', 'manual'] as const;
export type ContentItemKind = (typeof CONTENT_ITEM_KINDS)[number];

export const CONTENT_ITEM_KIND_LABELS: Record<ContentItemKind, string> = {
  tips: 'Tips',
  watch: 'Omvärld',
  event: 'Event',
  bolagsnytt: 'Bolagsnytt',
  manual: 'Egen notis'
};

/** Var posten kom ifrån — styr vad som visas och vem som fick notisen. */
export const CONTENT_ITEM_SOURCES = ['staff', 'startup', 'public', 'platform'] as const;
export type ContentItemSource = (typeof CONTENT_ITEM_SOURCES)[number];

export const CONTENT_ITEM_SOURCE_LABELS: Record<ContentItemSource, string> = {
  staff: 'Från en kollega',
  startup: 'Från ett bolag',
  public: 'Från tipssidan',
  platform: 'Ur plattformen'
};

export const CONTENT_ITEM_STATUSES = ['new', 'picked', 'used', 'dismissed'] as const;
export type ContentItemStatus = (typeof CONTENT_ITEM_STATUSES)[number];

export const CONTENT_ITEM_STATUS_LABELS: Record<ContentItemStatus, string> = {
  new: 'Nytt',
  picked: 'Valt till nästa nummer',
  used: 'Använt',
  dismissed: 'Avfärdat'
};

/** Statusar en människa får sätta — `used` sätts bara av kampanjmotorn. */
export const CONTENT_ITEM_HUMAN_STATUSES: readonly ContentItemStatus[] = ['new', 'picked', 'dismissed'];

export function isContentItemKind(v: unknown): v is ContentItemKind {
  return typeof v === 'string' && (CONTENT_ITEM_KINDS as readonly string[]).includes(v);
}
export function isContentItemStatus(v: unknown): v is ContentItemStatus {
  return typeof v === 'string' && (CONTENT_ITEM_STATUSES as readonly string[]).includes(v);
}
export function isContentItemSource(v: unknown): v is ContentItemSource {
  return typeof v === 'string' && (CONTENT_ITEM_SOURCES as readonly string[]).includes(v);
}

// ─── Gränser ────────────────────────────────────────────────────────────────

export const CONTENT_TITLE_MAX = 160;
export const CONTENT_TEXT_MAX = 3000;
export const CONTENT_URL_MAX = 500;
export const CONTENT_SUBMITTER_NAME_MAX = 120;
export const CONTENT_SUBMITTER_EMAIL_MAX = 200;
/** Så många poster ett nummer får bära (och chatten får läsa i ett svar). */
export const CONTENT_ITEMS_PER_ISSUE_MAX = 40;
/** Hur länge ett använt nummer visas under "Skickat". */
export const CONTENT_USED_WINDOW_DAYS = 90;
/** Kommande event visas som förslag så här många dagar framåt. */
export const CONTENT_SUGGEST_EVENT_DAYS = 30;

// ─── Tvätt och validering ───────────────────────────────────────────────────

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const PERSONNUMMER_RE = /\d{6,8}[-+]?\d{4}/g;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** En rad text: styrtecken bort, personnummer maskade, kapad. */
export function cleanContentLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(CONTROL_RE, '').replace(PERSONNUMMER_RE, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Flerradig text: radbrytningar behålls, annars som `cleanContentLine`. */
export function cleanContentText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_RE, '')
    .replace(PERSONNUMMER_RE, '[REDACTED]')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** Bara http(s) med en värd med punkt; annars tom sträng (aldrig ett fel som stoppar tipset). */
export function cleanContentUrl(v: unknown): string {
  const n = normalizeWebsite(v);
  if (!n) return '';
  return n.length > CONTENT_URL_MAX ? '' : n;
}

export interface ContentTipInput {
  title: string;
  text: string;
  url: string;
  submitter_name: string;
  submitter_email: string;
}

export type ContentTipValidation = { ok: true; value: ContentTipInput } | { ok: false; error: string };

/**
 * Ett tips från ett formulär (internt, bolag eller publikt). Rubrik ELLER text
 * krävs; saknas rubriken görs den av textens första rad. Namn och e-post är
 * frivilliga och bara meningsfulla på den publika sidan (återkoppling) —
 * interna tips bär `submitted_by` i stället.
 */
export function validateContentTipInput(input: Record<string, unknown> | null | undefined, opts: { allowSubmitter?: boolean } = {}): ContentTipValidation {
  const raw = input ?? {};
  let title = cleanContentLine(raw.title, CONTENT_TITLE_MAX);
  const text = cleanContentText(raw.text, CONTENT_TEXT_MAX);
  const url = cleanContentUrl(raw.url);
  if (!title && !text) return { ok: false, error: 'Skriv en rubrik eller några rader om tipset.' };
  if (!title) title = text.split('\n')[0]!.slice(0, CONTENT_TITLE_MAX);
  if (typeof raw.url === 'string' && raw.url.trim() && !url) {
    return { ok: false, error: 'Länken måste vara en webbadress som börjar med http:// eller https://.' };
  }
  let submitter_name = '';
  let submitter_email = '';
  if (opts.allowSubmitter) {
    submitter_name = cleanContentLine(raw.submitter_name, CONTENT_SUBMITTER_NAME_MAX);
    const email = cleanContentLine(raw.submitter_email, CONTENT_SUBMITTER_EMAIL_MAX).toLowerCase();
    if (email && !EMAIL_RE.test(email)) return { ok: false, error: 'E-postadressen ser inte rätt ut.' };
    submitter_email = email;
  }
  return { ok: true, value: { title, text, url, submitter_name, submitter_email } };
}

/** Får en människa flytta posten från `from` till `to`? */
export function canTransitionContentItem(from: ContentItemStatus, to: ContentItemStatus): boolean {
  if (!CONTENT_ITEM_HUMAN_STATUSES.includes(to)) return false;
  if (from === to) return false;
  // Ett använt tips hör till ett skickat nummer — det tas inte tillbaka.
  if (from === 'used') return false;
  return true;
}

// ─── Poster och förslag ─────────────────────────────────────────────────────

export interface ContentItem {
  id: string;
  kind: ContentItemKind;
  source: ContentItemSource;
  status: ContentItemStatus;
  title: string;
  text: string;
  url: string;
  /** Spår till det förslaget kom ur: `event:<id>`, `activity:<id>`, `watch:<id>`. */
  source_ref: string;
  startup: string | null;
  startup_name?: string | null;
  submitted_by: string | null;
  submitted_by_name?: string | null;
  submitter_name: string;
  /** Visas bara för personalen i inkorgen — når aldrig chatten (§ 9.3). */
  submitter_email: string;
  campaign: string | null;
  picked_at: string | null;
  used_at: string | null;
  created: string;
}

/** Ett förslag ur plattformen — ingen rad förrän det väljs. */
export interface ContentSuggestion {
  /** = `source_ref` på raden som skapas när förslaget väljs. */
  key: string;
  kind: ContentItemKind;
  title: string;
  text: string;
  /** Intern sökväg (`/inflode/events/<id>`) — görs absolut först när numret skrivs. */
  path: string;
  date: string;
  startup?: string | null;
  startup_name?: string | null;
}

export function contentSuggestionKey(kind: 'event' | 'activity' | 'watch', id: string): string {
  return `${kind}:${id}`;
}

export function parseContentSourceRef(ref: unknown): { kind: 'event' | 'activity' | 'watch'; id: string } | null {
  if (typeof ref !== 'string') return null;
  const m = /^(event|activity|watch):([a-zA-Z0-9_-]{1,64})$/.exec(ref.trim());
  return m ? { kind: m[1] as 'event' | 'activity' | 'watch', id: m[2]! } : null;
}

export interface SuggestionEventInput {
  id: string;
  name: string;
  starts_at: string;
  location?: string | null;
  description?: string | null;
  status?: string | null;
}

export interface SuggestionNewsInput {
  id: string;
  title: string;
  created: string;
  startup?: string | null;
  startup_name?: string | null;
}

const EVENT_TEXT_MAX = 400;

/**
 * Förslagen i inkorgen: kommande event (inte inställda) och bolagsnytt som
 * teamet publicerat. Det som redan plockats (en rad med samma `source_ref`,
 * oavsett status) visas inte igen.
 */
export function buildContentSuggestions(input: {
  events: readonly SuggestionEventInput[];
  news: readonly SuggestionNewsInput[];
  existing: readonly Pick<ContentItem, 'source_ref'>[];
  now: Date;
  eventDays?: number;
}): ContentSuggestion[] {
  const taken = new Set(input.existing.map((e) => e.source_ref).filter(Boolean));
  const horizon = input.now.getTime() + (input.eventDays ?? CONTENT_SUGGEST_EVENT_DAYS) * 86_400_000;
  const out: ContentSuggestion[] = [];
  for (const ev of input.events) {
    if (ev.status === 'cancelled') continue;
    const t = Date.parse(ev.starts_at.replace(' ', 'T'));
    if (!Number.isFinite(t) || t < input.now.getTime() || t > horizon) continue;
    const key = contentSuggestionKey('event', ev.id);
    if (taken.has(key)) continue;
    const bits = [ev.location ? `Plats: ${ev.location}` : null, ev.description ? cleanContentText(ev.description, EVENT_TEXT_MAX) : null].filter(Boolean);
    out.push({ key, kind: 'event', title: cleanContentLine(ev.name, CONTENT_TITLE_MAX) || 'Event', text: bits.join('\n'), path: `/inflode/events/${ev.id}`, date: ev.starts_at });
  }
  for (const n of input.news) {
    const key = contentSuggestionKey('activity', n.id);
    if (taken.has(key)) continue;
    out.push({
      key,
      kind: 'bolagsnytt',
      title: cleanContentLine(n.title, CONTENT_TITLE_MAX) || 'Bolagsnytt',
      text: n.startup_name ? `Om ${n.startup_name}.` : '',
      path: n.startup ? `/startups/${n.startup}` : '/aktivitet',
      date: n.created,
      startup: n.startup ?? null,
      startup_name: n.startup_name ?? null
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Nyast först (inkorgen); valda poster i den ordning de valdes. */
export function sortContentItems(items: readonly ContentItem[]): ContentItem[] {
  return [...items].sort((a, b) => b.created.localeCompare(a.created));
}

export interface ContentInboxGroups {
  fresh: ContentItem[];
  picked: ContentItem[];
  used: ContentItem[];
  dismissed: ContentItem[];
}

export function groupContentInbox(items: readonly ContentItem[], now: Date, usedWindowDays = CONTENT_USED_WINDOW_DAYS): ContentInboxGroups {
  const cutoff = now.getTime() - usedWindowDays * 86_400_000;
  const g: ContentInboxGroups = { fresh: [], picked: [], used: [], dismissed: [] };
  for (const it of sortContentItems(items)) {
    if (it.status === 'new') g.fresh.push(it);
    else if (it.status === 'picked') g.picked.push(it);
    else if (it.status === 'dismissed') g.dismissed.push(it);
    else if (it.status === 'used') {
      const t = Date.parse((it.used_at ?? it.created).replace(' ', 'T'));
      if (!Number.isFinite(t) || t >= cutoff) g.used.push(it);
    }
  }
  g.picked.sort((a, b) => (a.picked_at ?? a.created).localeCompare(b.picked_at ?? b.created));
  return g;
}

export function summarizeContentInbox(items: readonly ContentItem[]): { fresh: number; picked: number } {
  let fresh = 0;
  let picked = 0;
  for (const it of items) {
    if (it.status === 'new') fresh += 1;
    else if (it.status === 'picked') picked += 1;
  }
  return { fresh, picked };
}

/** Rubrik för en ny rad som skapas ur ett förslag (samma fält som ett tips). */
export function contentItemFromSuggestion(s: ContentSuggestion): Pick<ContentItem, 'kind' | 'title' | 'text' | 'url' | 'source_ref' | 'startup'> {
  return { kind: s.kind, title: s.title, text: s.text, url: '', source_ref: s.key, startup: s.startup ?? null };
}

// ─── Till chatten ───────────────────────────────────────────────────────────

/** Posten som modellen läser den — aldrig e-post (§ 9.3), aldrig interna id:n utöver postens eget. */
export function contentItemForModel(it: ContentItem): Record<string, unknown> {
  return {
    content_item_id: it.id,
    kind: it.kind,
    kind_label: CONTENT_ITEM_KIND_LABELS[it.kind],
    status: it.status,
    title: it.title,
    ...(it.text ? { text: it.text } : {}),
    ...(it.url ? { url: it.url } : {}),
    ...(it.startup_name ? { startup: it.startup_name } : {}),
    source: CONTENT_ITEM_SOURCE_LABELS[it.source],
    ...(it.submitter_name ? { submitted_by: it.submitter_name } : it.submitted_by_name ? { submitted_by: it.submitted_by_name } : {}),
    created: it.created
  };
}

/** Texten som "Skapa nästa nummer" fyller i chattrutan med. */
export function newsletterChatPrompt(picked: number): string {
  const n = picked === 1 ? 'den valda posten' : `de ${picked} valda posterna`;
  return (
    `Skriv nästa nyhetsbrev av ${n} i nyhetsbrevsinkorgen (läs dem med read_content_items status=picked). ` +
    'Gör en notis per post med rubrik, 2–3 meningar och länk när den finns, i Movexums ton. ' +
    'Skapa sedan utkastet med create_campaign (template=newsletter) och koppla posterna med content_item_ids. Jag väljer mottagare och skickar själv.'
  );
}
