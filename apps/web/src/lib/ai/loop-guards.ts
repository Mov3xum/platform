/**
 * Rena skydd för agent-loopen (`agent-runtime.ts`) — ingen IO, enhetstestade i
 * loop-guards.test.ts.
 *
 * - Avklippta verktygsanrop: när modellens svar når taket för antal tokens
 *   (eller strömmen bryts) blir verktygsanropets argument en halv JSON-sträng.
 *   Det anropet får aldrig köras, och modellen ska få veta VARFÖR — annars
 *   försöker den samma sak igen.
 * - Avklippta verktygsresultat: ett resultat som kapas ska säga det, så att
 *   modellen inte tar en halv lista för hela svaret.
 * - Resonemangsnivå för chatten (se reasoning-effort.ts): utan parametern
 *   resonerar Mistral Large 4 på högsta nivå i VARJE steg av loopen.
 */

import type { ReasoningEffort } from './reasoning-effort';
import { parseReasoningEffort } from './reasoning-effort';

/** Tak för svaret per modellanrop i chatten (text ELLER verktygsargument). */
export const CHAT_MAX_OUTPUT_TOKENS = 16_000;

export interface BrokenToolCall {
  ok: false;
  error: string;
}

/**
 * null när argumenten är giltig JSON (eller tomma). Annars ett verktygsfel som
 * förklarar vad som hände och vad modellen ska göra i stället. Argumenten
 * ekas aldrig tillbaka (de kan vara tusentals tecken).
 */
export function brokenToolCall(
  toolName: string,
  rawArguments: string | undefined | null,
  finishReason: string
): BrokenToolCall | null {
  const raw = (rawArguments ?? '').trim();
  if (!raw) return null;
  try {
    JSON.parse(raw);
    return null;
  } catch {
    /* faller igenom */
  }
  if (finishReason === 'length') {
    return {
      ok: false,
      error:
        `Anropet till ${toolName} klipptes av: argumenten blev längre än vad som ryms i ett svar ` +
        `(${raw.length} tecken hann skrivas), så INGENTING kördes. Gör om anropet KORTARE: ` +
        'kortare texter och färre poster per anrop. Ett långt dokument skapas i delar — först ' +
        'de första bilderna/avsnitten med generate_document, sedan resten med edit_document ' +
        '(operationen append). Upprepa inte samma långa anrop.'
    };
  }
  return {
    ok: false,
    error:
      `Argumenten till ${toolName} var inte giltig JSON, så INGENTING kördes. ` +
      'Gör om anropet med ett komplett JSON-objekt enligt verktygets schema.'
  };
}

/** Kapar ett verktygsresultat och säger att det är kapat. */
export function capToolResult(json: string, maxChars: number): string {
  if (json.length <= maxChars) return json;
  return (
    json.slice(0, maxChars) +
    `\n[AVKLIPPT: resultatet var ${json.length} tecken, bara de första ${maxChars} visas. ` +
    'Det du ser är INTE hela svaret — begränsa med filter, fields eller limit, eller hämta nästa sida.]'
  );
}

/** Rad som läggs sist i ett textsvar som nådde taket för antal tokens. */
export const TRUNCATED_ANSWER_NOTE =
  '\n\n_Svaret blev för långt och klipptes av här. Skriv "fortsätt" så tar jag vid där det slutade._';

export type ChatComplexity = 'low' | 'medium' | 'high';

/**
 * Resonemangsnivå för en chatt-tur. Enkla och medelsvåra frågor: låg (snabbt —
 * loopen gör upp till tolv modellanrop per tur). Analys, rapporter och
 * dokument: medel. `MOVEXUM_CHAT_REASONING_EFFORT` (low | medium | high)
 * överstyr; `default` stänger av parametern (modellens egen standard).
 */
export function chatReasoningEffort(
  complexity: ChatComplexity,
  env: Record<string, string | undefined> = {}
): ReasoningEffort | undefined {
  const raw = (env.MOVEXUM_CHAT_REASONING_EFFORT ?? '').trim().toLowerCase();
  if (raw === 'default') return undefined;
  const forced = parseReasoningEffort(raw);
  if (forced) return forced;
  return complexity === 'high' ? 'medium' : 'low';
}

/** Ska nästa modell i kedjan provas efter det här felet? (429 och 5xx.) */
export function shouldTryNextModel(status: number): boolean {
  return status === 429 || status >= 500;
}
