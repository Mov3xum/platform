/**
 * Svarets text ur Mistrals `content`-fält. Ren och IO-fri (enhetstestad).
 *
 * Mistrals nyare modeller (Small 4, Large 4) kan resonera och lämnar då
 * `content` som en lista av delar (`thinking` + `text`) i stället för en
 * sträng. Bara textdelarna är svaret — resonemanget visas aldrig.
 */
export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (typeof part === 'string') out += part;
    else if (part && typeof part === 'object') {
      const p = part as { type?: unknown; text?: unknown };
      if ((p.type === undefined || p.type === 'text') && typeof p.text === 'string') out += p.text;
    }
  }
  return out;
}

/**
 * Resonemanget ur samma fält: delar av typen `thinking`, vars innehåll är en
 * sträng eller en lista av textdelar. Används bara för den flyktiga
 * statusraden i chatten medan svaret tas fram — sparas aldrig och matas
 * aldrig tillbaka till modellen.
 */
export function contentToThinking(content: unknown): string {
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const p = part as { type?: unknown; thinking?: unknown };
    if (p.type !== 'thinking') continue;
    if (typeof p.thinking === 'string') out += p.thinking;
    else if (Array.isArray(p.thinking)) {
      for (const t of p.thinking) {
        if (typeof t === 'string') out += t;
        else if (t && typeof t === 'object' && typeof (t as { text?: unknown }).text === 'string') {
          out += (t as { text: string }).text;
        }
      }
    }
  }
  return out;
}
