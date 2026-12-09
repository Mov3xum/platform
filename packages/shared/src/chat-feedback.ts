// Tumme upp / tumme ned på svar i chatten (/chatt) — CLAUDE.md § 9.10.
//
// REN modul (ingen IO): vokabulär, validering och sammanställning. Delas av
// route-handlern, chattens klient och AI-analysen.
//
// Tråden (`chat_threads`) är strikt ägaren-bara. Feedbacken ligger därför i en
// egen kollektion (`chat_feedback`, migration 1700000234) som bär tummen, en
// frivillig kommentar, modellen som svarade och vald agent — aldrig frågan
// eller svaret. Ledningen kan då se hur chatten fungerar utan att läsa någons
// samtal.

export const CHAT_FEEDBACK_RATINGS = ['up', 'down'] as const;
export type ChatFeedbackRating = (typeof CHAT_FEEDBACK_RATINGS)[number];

/** Längsta kommentar (MÅSTE spegla `reason.max` i migrationen). */
export const CHAT_FEEDBACK_REASON_MAX = 1000;

/** Det klienten håller per svar. */
export interface ChatFeedbackState {
  rating: ChatFeedbackRating;
  reason?: string;
}

/** En rad i `chat_feedback`. */
export interface ChatFeedback {
  id: string;
  tenant: string;
  user: string;
  thread: string;
  /** Svarets tidsstämpel (`ToolRunMessage.at`) — nyckeln inom tråden. */
  message_at: string;
  rating: ChatFeedbackRating;
  reason?: string;
  model?: string;
  agent?: string;
  created: string;
  updated: string;
}

export function isChatFeedbackRating(value: unknown): value is ChatFeedbackRating {
  return value === 'up' || value === 'down';
}

// Svarets nyckel är dess ISO-tidsstämpel, satt av servern när turen sparas.
const MESSAGE_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** `true` när värdet har formen av en meddelandenyckel (ISO-tidsstämpel). */
export function isChatMessageKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && MESSAGE_AT_RE.test(value);
}

const PERSONNUMMER_RE = /\b\d{6,8}[-+]?\d{4}\b/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Kommentaren som sparas: styrtecken bort, personnummer maskade (samma regex
 * som CRM-importen § 15.6), trimmad och kapad.
 */
export function cleanChatFeedbackReason(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_RE, '')
    .replace(PERSONNUMMER_RE, '[REDACTED]')
    .trim()
    .slice(0, CHAT_FEEDBACK_REASON_MAX);
}

/**
 * Svaret som ska betygsättas: ett assistentmeddelande i tråden med exakt den
 * tidsstämpeln. Användarens egna meddelanden kan aldrig betygsättas.
 */
export function findRatableMessage<T extends { role: string; at?: string }>(
  messages: readonly T[] | undefined | null,
  messageAt: string
): T | null {
  if (!Array.isArray(messages)) return null;
  for (const m of messages) {
    if (m && m.role === 'assistant' && m.at === messageAt) return m;
  }
  return null;
}

/** Rader → uppslag per svar (det klienten visar när en tråd öppnas). */
export function chatFeedbackByMessage(
  rows: ReadonlyArray<Pick<ChatFeedback, 'message_at' | 'rating' | 'reason'>>
): Record<string, ChatFeedbackState> {
  const out: Record<string, ChatFeedbackState> = {};
  for (const row of rows) {
    if (!isChatMessageKey(row.message_at) || !isChatFeedbackRating(row.rating)) continue;
    out[row.message_at] = { rating: row.rating, reason: row.reason || undefined };
  }
  return out;
}

export interface ChatFeedbackGroup {
  key: string;
  up: number;
  down: number;
  total: number;
  /** Andel tumme ned, 0–1. */
  downRate: number;
}

export interface ChatFeedbackSummary {
  total: number;
  up: number;
  down: number;
  downRate: number;
  /** Per modell som svarade ('' = okänd). Flest tumme ned först. */
  byModel: ChatFeedbackGroup[];
  /** Per vald agent ('' = chatten utan agent). Flest tumme ned först. */
  byAgent: ChatFeedbackGroup[];
}

function groupBy(
  rows: ReadonlyArray<Pick<ChatFeedback, 'rating' | 'model' | 'agent'>>,
  keyOf: (row: Pick<ChatFeedback, 'rating' | 'model' | 'agent'>) => string
): ChatFeedbackGroup[] {
  const map = new Map<string, { up: number; down: number }>();
  for (const row of rows) {
    const key = keyOf(row);
    const entry = map.get(key) || { up: 0, down: 0 };
    if (row.rating === 'down') entry.down += 1;
    else entry.up += 1;
    map.set(key, entry);
  }
  return Array.from(map.entries())
    .map(([key, m]) => {
      const total = m.up + m.down;
      return { key, up: m.up, down: m.down, total, downRate: total > 0 ? m.down / total : 0 };
    })
    .sort((a, b) => b.down - a.down || b.total - a.total || a.key.localeCompare(b.key));
}

/** Sammanställning för AI-analysen. Rader med okänt betyg räknas inte. */
export function summarizeChatFeedback(
  rows: ReadonlyArray<Pick<ChatFeedback, 'rating' | 'model' | 'agent'>>
): ChatFeedbackSummary {
  const valid = rows.filter((r) => isChatFeedbackRating(r.rating));
  const down = valid.filter((r) => r.rating === 'down').length;
  const total = valid.length;
  return {
    total,
    up: total - down,
    down,
    downRate: total > 0 ? down / total : 0,
    byModel: groupBy(valid, (r) => r.model || ''),
    byAgent: groupBy(valid, (r) => r.agent || '')
  };
}
