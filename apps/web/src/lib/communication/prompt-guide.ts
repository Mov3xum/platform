// Skrivhjälp för Kommunikationsportalens agenter (CLAUDE.md § 62.7) — ren,
// klient-säker modul (ingen IO, inga systempromptar).
//
// Modellen är "uppgiftsprompten i fyra delar": (1) uppgift och mål,
// (2) kontext, (3) ramar och kriterier, (4) intervju — be agenten ställa
// frågor, en i taget, innan den börjar. Portalen visar de fyra delarna som
// instruktion, och varje agent bär sin egen hjälp per del — den visas i
// chattrutan när användaren fäller ut "Skrivtips".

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

/**
 * En agents skrivhjälp: vad varje del bör innehålla för JUST den mallen.
 * Del 4 (intervju) är densamma för alla.
 */
export interface CommPromptGuide {
  task: string;
  context: string;
  frame: string;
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
