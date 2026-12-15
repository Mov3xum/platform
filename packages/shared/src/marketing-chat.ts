/**
 * Marknadsverktyget i chatten (CLAUDE.md § 65) — ren logik som delas av
 * chattverktygen, panelen bredvid chatten och testerna:
 *
 * - operationer på en kampanjs innehållsblock (`applyEmailBlockOps`), så att
 *   chatten ändrar ETT block i taget i stället för att skriva om hela mejlet
 *   (en uppladdad bild eller en svarsknapp får aldrig tappas av misstag),
 * - kampanjen som modellen läser den (`emailBlocksForModel`),
 * - sammanfattning av mottagarurvalet utan namn eller adresser,
 * - enkätfrågor där frågans id — nyckeln svaren lagras under — bevaras,
 * - vilka poster som kan öppnas i panelen (`chatWorkItemFromHref`).
 *
 * Ingen IO, ingen PII. Enhetstestad i marketing-chat.test.ts.
 */
import {
  EMAIL_BLOCK_TYPES,
  EMAIL_MAX_BLOCKS,
  normalizeEmailBlocks,
  type EmailAudience,
  type EmailBlock,
  type EmailBlockType,
  type EmailEventGroup
} from './email-campaigns';
import type { SurveyQuestion } from './survey';

// ── Blockoperationer ────────────────────────────────────────────────────────

export const EMAIL_BLOCK_OPS = ['replace', 'insert', 'append', 'remove', 'move', 'replace_all'] as const;
export type EmailBlockOpKind = (typeof EMAIL_BLOCK_OPS)[number];

export const MAX_EMAIL_BLOCK_OPS = 40;

export type EmailBlockOpsResult =
  | { ok: true; blocks: EmailBlock[]; changes: string[] }
  | { ok: false; error: string };

const BLOCK_TYPE_SET: ReadonlySet<string> = new Set(EMAIL_BLOCK_TYPES);

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function position(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * Ett block från modellen → ett normaliserat block, eller ett fel som säger
 * vad som är fel. `previous` är blocket som ersätts: id:t behålls, och en bild
 * vars adress inte anges behåller sin uppladdade bild.
 */
function toBlock(raw: unknown, previous: EmailBlock | null, where: string): { ok: true; block: EmailBlock } | { ok: false; error: string } {
  const r = rec(raw);
  if (!r) return { ok: false, error: `${where}: block saknas.` };
  const type = typeof r.type === 'string' ? r.type : '';
  if (!BLOCK_TYPE_SET.has(type)) {
    return { ok: false, error: `${where}: okänd blocktyp "${type}". Giltiga: ${EMAIL_BLOCK_TYPES.join(', ')}.` };
  }
  const draft: Record<string, unknown> = { ...r };
  if (previous && previous.type === type) {
    draft.id = previous.id;
    if (previous.type === 'image') {
      if (typeof r.url !== 'string' || !r.url.trim()) draft.url = previous.url;
      if (typeof r.alt !== 'string') draft.alt = previous.alt;
      if (typeof r.href !== 'string') draft.href = previous.href;
    }
  } else {
    delete draft.id;
  }
  const [block] = normalizeEmailBlocks([draft]);
  if (!block) return { ok: false, error: `${where}: blocket kunde inte tolkas.` };
  if (block.type === 'button') {
    if (typeof r.url === 'string' && r.url.trim() && !block.url) {
      return { ok: false, error: `${where}: knappens länk är ogiltig — ange en https-adress eller en platshållare som {{utvärdering.länk}}.` };
    }
    if (!block.label) return { ok: false, error: `${where}: knappen saknar text (label).` };
  }
  if ((block.type === 'heading' || block.type === 'paragraph') && !block.text) {
    return { ok: false, error: `${where}: ${block.type === 'heading' ? 'rubriken' : 'texten'} är tom.` };
  }
  if (block.type === 'image' && typeof r.url === 'string' && r.url.trim() && !block.url) {
    return { ok: false, error: `${where}: bildens adress är ogiltig. Bilder laddas upp av en människa i panelen.` };
  }
  return { ok: true, block };
}

const TYPE_NOUN: Record<EmailBlockType, string> = {
  heading: 'rubrik',
  paragraph: 'text',
  button: 'knapp',
  image: 'bild',
  divider: 'linje',
  spacer: 'luft',
  event_details: 'eventuppgifter',
  rsvp: 'svarsknappar',
  ticket: 'biljett',
  signature: 'signatur'
};

/**
 * Tillämpar modellens operationer på blocklistan. Positioner är 1-baserade och
 * gäller listan som den ser ut NÄR operationen körs. Första felet avbryter
 * allt — inget halvt resultat sparas.
 */
export function applyEmailBlockOps(current: readonly EmailBlock[], rawOps: unknown): EmailBlockOpsResult {
  if (!Array.isArray(rawOps) || rawOps.length === 0) return { ok: false, error: 'Inga operationer angavs.' };
  if (rawOps.length > MAX_EMAIL_BLOCK_OPS) return { ok: false, error: `Högst ${MAX_EMAIL_BLOCK_OPS} operationer per anrop.` };
  let blocks: EmailBlock[] = [...current];
  const changes: string[] = [];

  for (let i = 0; i < rawOps.length; i += 1) {
    const op = rec(rawOps[i]);
    const where = `Operation ${i + 1}`;
    if (!op) return { ok: false, error: `${where}: ogiltig operation.` };
    const kind = typeof op.op === 'string' ? op.op : '';
    switch (kind) {
      case 'replace': {
        const pos = position(op.position);
        if (!pos || pos > blocks.length) return { ok: false, error: `${where}: block ${String(op.position)} finns inte (mejlet har ${blocks.length} block).` };
        const next = toBlock(op.block, blocks[pos - 1]!, where);
        if (!next.ok) return next;
        blocks = blocks.map((b, idx) => (idx === pos - 1 ? next.block : b));
        changes.push(`block ${pos} (${TYPE_NOUN[next.block.type]}) ändrades`);
        break;
      }
      case 'insert':
      case 'append': {
        if (blocks.length >= EMAIL_MAX_BLOCKS) return { ok: false, error: `${where}: ett mejl får ha högst ${EMAIL_MAX_BLOCKS} block.` };
        const next = toBlock(op.block, null, where);
        if (!next.ok) return next;
        let at = blocks.length;
        if (kind === 'insert') {
          const pos = position(op.position);
          if (!pos || pos > blocks.length + 1) {
            return { ok: false, error: `${where}: position ${String(op.position)} är utanför mejlet (1–${blocks.length + 1}).` };
          }
          at = pos - 1;
        }
        blocks = [...blocks.slice(0, at), next.block, ...blocks.slice(at)];
        changes.push(`${TYPE_NOUN[next.block.type]} lades till som block ${at + 1}`);
        break;
      }
      case 'remove': {
        const pos = position(op.position);
        if (!pos || pos > blocks.length) return { ok: false, error: `${where}: block ${String(op.position)} finns inte (mejlet har ${blocks.length} block).` };
        const gone = blocks[pos - 1]!;
        blocks = blocks.filter((_, idx) => idx !== pos - 1);
        changes.push(`block ${pos} (${TYPE_NOUN[gone.type]}) togs bort`);
        break;
      }
      case 'move': {
        const from = position(op.position);
        const to = position(op.to);
        if (!from || from > blocks.length) return { ok: false, error: `${where}: block ${String(op.position)} finns inte.` };
        if (!to || to > blocks.length) return { ok: false, error: `${where}: målpositionen ${String(op.to)} finns inte (1–${blocks.length}).` };
        if (from !== to) {
          const next = [...blocks];
          const [it] = next.splice(from - 1, 1);
          next.splice(to - 1, 0, it!);
          blocks = next;
          changes.push(`block ${from} flyttades till plats ${to}`);
        }
        break;
      }
      case 'replace_all': {
        if (!Array.isArray(op.blocks) || op.blocks.length === 0) return { ok: false, error: `${where}: blocks saknas.` };
        if (op.blocks.length > EMAIL_MAX_BLOCKS) return { ok: false, error: `${where}: högst ${EMAIL_MAX_BLOCKS} block.` };
        // En bild som redan är uppladdad följer med till första bildblocket
        // utan adress — modellen kan inte ladda upp bilder.
        const images = blocks.filter((b): b is Extract<EmailBlock, { type: 'image' }> => b.type === 'image' && Boolean(b.url));
        const out: EmailBlock[] = [];
        for (let j = 0; j < op.blocks.length; j += 1) {
          const item = rec(op.blocks[j]);
          const prev = item?.type === 'image' && (typeof item.url !== 'string' || !item.url.trim()) ? images.shift() ?? null : null;
          const next = toBlock(op.blocks[j], prev, `${where}, block ${j + 1}`);
          if (!next.ok) return next;
          out.push(next.block);
        }
        // Säkra unika id:n (normaliseringen gör det per lista).
        blocks = normalizeEmailBlocks(out);
        changes.push(`innehållet ersattes (${blocks.length} block)`);
        break;
      }
      default:
        return { ok: false, error: `${where}: okänd operation "${kind}". Giltiga: ${EMAIL_BLOCK_OPS.join(', ')}.` };
    }
  }
  return { ok: true, blocks, changes };
}

/** Blocken som modellen läser dem: numrerade, utan interna id:n. */
export function emailBlocksForModel(blocks: readonly EmailBlock[]): Array<Record<string, unknown>> {
  return blocks.map((b, i) => {
    const { id: _id, ...rest } = b as EmailBlock & { id: string };
    void _id;
    const out: Record<string, unknown> = { position: i + 1, ...rest };
    if (b.type === 'image') {
      out.url = b.url ? '(uppladdad bild — behålls om url utelämnas)' : '';
      out.has_image = Boolean(b.url);
    }
    return out;
  });
}

// ── Mottagarurval ───────────────────────────────────────────────────────────

export interface EmailAudienceSummary {
  contacts: number;
  users: number;
  startups: number;
  event_group: EmailEventGroup | null;
  total_selected: number;
}

/** Antal valda mottagare per sort — aldrig namn eller adresser. */
export function summarizeEmailAudience(a: EmailAudience): EmailAudienceSummary {
  let contacts = 0;
  let users = 0;
  let startups = 0;
  for (const k of a.keys) {
    if (k.startsWith('c:')) contacts += 1;
    else if (k.startsWith('u:')) users += 1;
    else if (k.startsWith('s:')) startups += 1;
  }
  return { contacts, users, startups, event_group: a.event_group, total_selected: a.keys.length };
}

const RECORD_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/** Rensar en lista post-id:n från modellen (dubbletter och skräp släpps). */
export function cleanRecordIds(raw: unknown, max = 500): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const id = v.trim().replace(/^[cus]:/, '');
    if (!RECORD_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

// ── Enkätfrågor ─────────────────────────────────────────────────────────────

/**
 * Förbereder modellens frågelista för `normalizeSurveyQuestions`: en fråga
 * behåller sitt id (svaren lagras under det) när modellen skickar det, eller
 * när frågetexten är oförändrad. Ett id som inte finns i enkäten släpps, så
 * en ny fråga aldrig råkar ta över en gammal frågas svar.
 */
export function mergeSurveyQuestions(existing: readonly SurveyQuestion[], incoming: unknown): unknown[] {
  if (!Array.isArray(incoming)) return [];
  const byId = new Map(existing.map((q) => [q.id, q]));
  const byPrompt = new Map(existing.map((q) => [q.prompt.trim().toLowerCase(), q]));
  const taken = new Set<string>();
  return incoming.map((item) => {
    const r = rec(item);
    if (!r) return item;
    const out: Record<string, unknown> = { ...r };
    let id = typeof r.id === 'string' && byId.has(r.id) ? r.id : '';
    if (!id && typeof r.prompt === 'string') {
      const match = byPrompt.get(r.prompt.trim().toLowerCase());
      if (match && match.type === r.type) id = match.id;
    }
    if (id && !taken.has(id)) {
      taken.add(id);
      out.id = id;
    } else {
      delete out.id;
    }
    return out;
  });
}

/** Frågorna som modellen läser dem: numrerade, med id för att kunna bevaras. */
export function surveyQuestionsForModel(questions: readonly SurveyQuestion[]): Array<Record<string, unknown>> {
  return questions.map((q, i) => ({ position: i + 1, ...q }));
}

// ── Poster som kan öppnas i panelen bredvid chatten ─────────────────────────

export const CHAT_WORK_ITEM_KINDS = ['campaign', 'survey'] as const;
export type ChatWorkItemKind = (typeof CHAT_WORK_ITEM_KINDS)[number];

export interface ChatWorkItem {
  kind: ChatWorkItemKind;
  id: string;
}

export const CHAT_WORK_ITEM_LABEL: Record<ChatWorkItemKind, string> = {
  campaign: 'Utskick',
  survey: 'Enkät'
};

const WORK_ITEM_ROUTES: Array<{ kind: ChatWorkItemKind; re: RegExp; reserved: readonly string[] }> = [
  { kind: 'campaign', re: /^\/inflode\/kampanjer\/([a-zA-Z0-9_-]{1,64})\/?(?:[?#].*)?$/, reserved: ['ny'] },
  { kind: 'survey', re: /^\/inflode\/utvardering\/([a-zA-Z0-9_-]{1,64})\/?(?:[?#].*)?$/, reserved: ['new', 'ny', 'personal', 'mallar'] }
];

export function isChatWorkItemKind(v: unknown): v is ChatWorkItemKind {
  return typeof v === 'string' && (CHAT_WORK_ITEM_KINDS as readonly string[]).includes(v);
}

/** En intern länk från ett kvitto → posten som kan visas i panelen, annars null. */
export function chatWorkItemFromHref(href: unknown): ChatWorkItem | null {
  if (typeof href !== 'string') return null;
  for (const route of WORK_ITEM_ROUTES) {
    const m = route.re.exec(href);
    if (m && !route.reserved.includes(m[1]!)) return { kind: route.kind, id: m[1]! };
  }
  return null;
}

export function chatWorkItemHref(item: ChatWorkItem): string {
  return item.kind === 'campaign' ? `/inflode/kampanjer/${encodeURIComponent(item.id)}` : `/inflode/utvardering/${encodeURIComponent(item.id)}`;
}

/** Tolkar klientens "öppet i panelen" (aldrig mer än sort + id i rätt format). */
export function parseChatWorkItem(raw: unknown): ChatWorkItem | null {
  const r = rec(raw);
  if (!r || !isChatWorkItemKind(r.kind) || typeof r.id !== 'string' || !RECORD_ID.test(r.id)) return null;
  return { kind: r.kind, id: r.id };
}

/** Raden i systemprompten om vad användaren har öppet bredvid chatten. */
export function chatWorkItemBlock(item: ChatWorkItem | null): string {
  if (!item) return '';
  if (item.kind === 'campaign') {
    return (
      `ÖPPET BREDVID CHATTEN: ett utskick (campaign_id=${item.id}). "Mejlet", "inbjudan", "utskicket" eller ` +
      '"den" syftar på det. Läs det med read_campaign och ändra med edit_campaign — skapa inte ett nytt.'
    );
  }
  return (
    `ÖPPET BREDVID CHATTEN: en enkät (survey_id=${item.id}). "Enkäten", "utvärderingen" eller "den" syftar på den. ` +
    'Läs den med read_survey och ändra med update_survey — skapa inte en ny.'
  );
}
