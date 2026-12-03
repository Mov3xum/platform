// Skrivhjälp för Kommunikationsportalens agenter (CLAUDE.md § 62.7) — ren,
// klient-säker modul (ingen IO, inga systempromptar).
//
// Modellen är "uppgiftsprompten i fyra delar": (1) uppgift och mål,
// (2) kontext, (3) ramar och kriterier, (4) intervju — be agenten ställa
// frågor, en i taget, innan den börjar. Portalen visar de fyra delarna som
// instruktion, varje agent bär sin egen hjälp per del, och den förifyllda
// frågan i chattrutan är en mall i samma fyra delar med [hakparenteser] som
// användaren byter mot sitt eget innehåll.

export type PromptPartKey = 'task' | 'context' | 'frame' | 'interview';

export interface PromptPart {
  key: PromptPartKey;
  /** Delens namn, t.ex. "Uppgift och mål". */
  label: string;
  /** Vad delen ska innehålla — den allmänna instruktionen. */
  hint: string;
}

/** De fyra delarna — gäller alla mallar. Visas som instruktion i portalen. */
export const PROMPT_FORMULA: PromptPart[] = [
  {
    key: 'task',
    label: 'Uppgift och mål',
    hint: 'Vad ska göras och varför? Fokusera på vad, låt agenten avgöra hur.'
  },
  {
    key: 'context',
    label: 'Kontext',
    hint: 'Vad behöver agenten veta? Ge relevant underlag, inte allt som är bra att ha.'
  },
  {
    key: 'frame',
    label: 'Ramar och kriterier',
    hint: 'Omfattning, format, ton och vad som ska undvikas.'
  },
  {
    key: 'interview',
    label: 'Intervju',
    hint: 'Be agenten ställa frågor till dig, en i taget, innan den börjar.'
  }
];

/** Meningen som ber agenten intervjua användaren (del 4). */
export const INTERVIEW_REQUEST = 'Ställ frågor till mig, en i taget, innan du börjar.';

/** Radetiketterna i frågemallen (del 1–4). */
export const TEMPLATE_LABELS = {
  task: 'Uppgift och mål',
  context: 'Kontext',
  frame: 'Ramar',
  interview: 'Intervju'
} as const;

/**
 * En agents skrivhjälp: vad varje del bör innehålla för JUST den mallen, och
 * färdiga exempel. Del 4 (intervju) är densamma för alla.
 */
export interface CommPromptGuide {
  task: string;
  context: string;
  frame: string;
  /** Färdiga frågor att utgå från. Läggs i rutan, skickas aldrig automatiskt. */
  examples: string[];
}

/**
 * Bygger frågemallen i fyra delar. `tail` läggs sist (t.ex. platsen där en
 * text klistras in).
 */
export function promptTemplate(task: string, context: string, frame: string, tail?: string): string {
  const lines = [
    `${TEMPLATE_LABELS.task}: ${task}`,
    `${TEMPLATE_LABELS.context}: ${context}`,
    `${TEMPLATE_LABELS.frame}: ${frame}`,
    `${TEMPLATE_LABELS.interview}: ${INTERVIEW_REQUEST}`
  ];
  return tail ? `${lines.join('\n')}\n\n${tail}` : lines.join('\n');
}

/** Ber texten redan agenten att ställa frågor? */
export function hasInterviewRequest(text: string): boolean {
  return /frågor till mig/i.test(text);
}

/** Lägger till intervjuraden sist om den saknas (del 4). */
export function withInterviewRequest(text: string): string {
  if (hasInterviewRequest(text)) return text;
  const base = text.replace(/\s+$/, '');
  return base ? `${base}\n${INTERVIEW_REQUEST}` : INTERVIEW_REQUEST;
}

/** En platshållare i en frågemall: [ämne], [målgrupp] … (inte en markdown-länk). */
const PLACEHOLDER_RE = /\[[^[\]\n]{1,200}\](?!\()/g;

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
