/**
 * Chattassistentens namn (CLAUDE.md § 73).
 *
 * Varje person kan döpa sin chatt ("Saga", "Atlas" …). Namnet visas i
 * chattens startvy, i skrivrutan och används av modellen när den presenterar
 * sig. Det lagras på användarposten (`users.chat_assistant_name`) och ger
 * ingen behörighet — det är ren presentation.
 *
 * Ren modul (ingen IO): delas av klienten, route-handlern och chattmotorn så
 * att samma tvätt gäller överallt.
 */

/** Namnet när personen inte valt något eget. */
export const DEFAULT_CHAT_ASSISTANT_NAME = 'Saga';

/** Högst så här många tecken (fältet i PocketBase rymmer 40). */
export const CHAT_ASSISTANT_NAME_MAX = 32;

// Styrtecken och tecken som bryter text i prompten eller i UI:t.
const CONTROL_RE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]', 'g');
// Personnummer/samordningsnummer — ett namn ska aldrig bära ett.
const PNR_RE = /\b\d{6,8}[-+]?\d{4}\b/;
// Bara bokstäver (alla språk), siffror, mellanslag och enstaka skiljetecken.
const ALLOWED_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'’\-]*$/u;

export type ChatAssistantNameResult =
  | { ok: true; name: string }
  | { ok: false; error: string };

/**
 * Tvättar ett namn som användaren skrivit. Tom sträng = återgå till
 * standardnamnet (`name: ''`).
 */
export function validateChatAssistantName(raw: unknown): ChatAssistantNameResult {
  if (raw === null || raw === undefined) return { ok: true, name: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'Namnet måste vara text.' };
  const name = raw.replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: true, name: '' };
  if (name.length > CHAT_ASSISTANT_NAME_MAX) {
    return { ok: false, error: `Namnet får vara högst ${CHAT_ASSISTANT_NAME_MAX} tecken.` };
  }
  if (PNR_RE.test(name)) return { ok: false, error: 'Namnet får inte innehålla ett personnummer.' };
  if (!ALLOWED_RE.test(name)) {
    return {
      ok: false,
      error: 'Använd bokstäver, siffror, mellanslag, bindestreck eller punkt.'
    };
  }
  return { ok: true, name };
}

/** Namnet som visas och används — standardnamnet när inget giltigt finns. */
export function chatAssistantName(stored: unknown): string {
  const res = validateChatAssistantName(stored);
  return res.ok && res.name ? res.name : DEFAULT_CHAT_ASSISTANT_NAME;
}

/**
 * Raden i chattens systemprompt. Namnet är tvättat och kan inte bära
 * instruktioner (bara bokstäver, siffror och några skiljetecken).
 */
export function chatAssistantIdentityLine(stored: unknown): string {
  const name = chatAssistantName(stored);
  return (
    `Du heter ${name}. Användaren har själv valt namnet. Presentera dig som ${name} ` +
    `när det passar, men upprepa inte namnet i varje svar.`
  );
}
