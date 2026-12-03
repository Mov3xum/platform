// Skrivhjälp för Kommunikationsportalens agenter (CLAUDE.md § 62.7) — ren,
// klient-säker modul (ingen IO, inga systempromptar).
//
// Varje agent bär en `CommPromptGuide`: vad frågan bör innehålla och några
// färdiga exempel. Portalen visar den på agentens kort, chatten visar den
// ovanför skrivrutan när agenten är vald. Den förifyllda frågan är en mall med
// [hakparenteser] som användaren byter mot sitt eget innehåll.

export interface CommPromptPart {
  /** Kort etikett, t.ex. "Målgrupp". */
  label: string;
  /** Vad användaren ska skriva, t.ex. "vem ska läsa eller lyssna". */
  hint: string;
}

export interface CommPromptGuide {
  /** Det frågan bör innehålla, i den ordning det är naturligt att skriva. */
  include: CommPromptPart[];
  /** Färdiga frågor att utgå från. Läggs i rutan, skickas aldrig automatiskt. */
  examples: string[];
}

/**
 * Den allmänna formeln — gäller alla mallar. Visas som instruktion i portalen.
 */
export const PROMPT_FORMULA: CommPromptPart[] = [
  { label: 'Vad', hint: 'vad du vill ha och i vilket format — presentation, brev, inlägg, pressmeddelande' },
  { label: 'För vem', hint: 'vem som ska läsa eller lyssna, och vad de redan vet' },
  { label: 'Varför', hint: 'vad mottagaren ska veta, känna eller göra efteråt' },
  { label: 'Underlag', hint: 'fakta, siffror, datum och namn — klistra in text, bifoga en fil eller säg var uppgifterna finns' },
  { label: 'Ramar', hint: 'längd, ton, språk och sådant som inte får vara med' }
];

/** En platshållare i en frågemall: [ämne], [målgrupp] … (inte en markdown-länk). */
const PLACEHOLDER_RE = /\[[^[\]\n]{1,80}\](?!\()/g;

export interface TextRange {
  start: number;
  end: number;
}

/** Alla platshållare i texten, i ordning. */
export function findPlaceholders(text: string): TextRange[] {
  const out: TextRange[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length });
  }
  return out;
}

/**
 * Nästa platshållare från en position (markörens slut). `null` när ingen
 * finns kvar — då ska Tab bete sig som vanligt.
 */
export function nextPlaceholder(text: string, from = 0): TextRange | null {
  return findPlaceholders(text).find((r) => r.start >= from) ?? null;
}

/** Föregående platshållare före en position (markörens början). */
export function previousPlaceholder(text: string, before: number): TextRange | null {
  const all = findPlaceholders(text).filter((r) => r.end <= before);
  return all.length > 0 ? all[all.length - 1] : null;
}

/** Hur många platshållare som står kvar oifyllda. */
export function countPlaceholders(text: string): number {
  return findPlaceholders(text).length;
}
