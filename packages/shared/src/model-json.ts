/**
 * Tolerant tolkning av ett JSON-objekt ur ett modellsvar. Ren modul utan IO —
 * enhetstestad i model-json.test.ts.
 *
 * Ett svar kan vara (1) ett komplett objekt, ev. med kodstaket eller text
 * runt om, eller (2) AVKLIPPT mitt i — modellen nådde sitt tak för antal
 * tokens (`finish_reason: length`). Ett avklippt svar går inte att läsa med
 * JSON.parse, men det som hann skrivas är ofta nästan hela analysen.
 * `parseModelJson` stänger då öppna strängar, listor och objekt och säger
 * `complete: false`, så anroparen kan välja att försöka igen och ha det
 * räddade svaret som reserv.
 */

export interface ParsedModelJson {
  /** Det tolkade objektet. */
  value: Record<string, unknown>;
  /** false = svaret var avklippt och har lagats; fält i slutet kan saknas. */
  complete: boolean;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function tryParse(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Stänger ett avklippt JSON-objekt. Går igenom texten tecken för tecken,
 * minns senaste läget där ett värde just avslutats och klipper dit, och
 * lägger sedan till de parenteser som saknas. Returnerar null när inget
 * användbart finns.
 */
export function repairTruncatedJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  const src = text.slice(start);

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  /** Läge (exklusivt index) + stack där texten senast var giltig att stänga. */
  let safeEnd = -1;
  let safeStack: string[] = [];
  /** Är den sträng som pågår ett VÄRDE (inte en nyckel)? */
  let stringIsValue = false;
  /** Senaste betydelsebärande tecknet utanför strängar. */
  let prev = '';

  const markSafe = (end: number) => {
    safeEnd = end;
    safeStack = stack.slice();
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        inString = false;
        if (stringIsValue) markSafe(i + 1);
        prev = '"';
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      const top = stack[stack.length - 1];
      stringIsValue = top === '[' || prev === ':';
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch);
      prev = ch;
      // Ett nyss öppnat objekt/lista är giltigt att stänga direkt.
      markSafe(i + 1);
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      prev = ch;
      markSafe(i + 1);
      if (stack.length === 0) break;
      continue;
    }
    if (ch === ',' || ch === ':') {
      prev = ch;
      continue;
    }
    if (/\s/.test(ch)) continue;
    // Tal, true, false, null: läs hela ordet.
    let j = i;
    while (j < src.length && /[-+.0-9A-Za-z]/.test(src[j])) j++;
    const word = src.slice(i, j);
    const top = stack[stack.length - 1];
    const isValuePos = top === '[' || prev === ':';
    // Ett ord som når textens slut kan vara avklippt ("tru", "12") — lita inte på det.
    if (isValuePos && j < src.length && (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(word) || word === 'true' || word === 'false' || word === 'null')) {
      prev = 'v';
      markSafe(j);
    }
    i = Math.max(i, j - 1);
  }

  if (safeEnd <= 0) return null;
  let out = src.slice(0, safeEnd);
  for (let k = safeStack.length - 1; k >= 0; k--) out += safeStack[k] === '{' ? '}' : ']';
  return tryParse(out);
}

/** Tolkar ett modellsvar till ett objekt. null = inget objekt gick att läsa. */
export function parseModelJson(text: string): ParsedModelJson | null {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('{');
  if (start === -1) return null;
  const end = trimmed.lastIndexOf('}');
  if (end > start) {
    const whole = tryParse(trimmed.slice(start, end + 1));
    if (whole) return { value: whole, complete: true };
  }
  const repaired = repairTruncatedJson(trimmed);
  if (repaired && Object.keys(repaired).length > 0) return { value: repaired, complete: false };
  return null;
}
