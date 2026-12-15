/**
 * Hjälptexten under en fråga i Startupkompassen, uppdelad i rader.
 *
 * En hjälptext består ofta av flera delfrågor ("Vilket problem löser ni? Vem
 * har problemet? Hur löser de det i dag?"). På en rad blir de svåra att läsa,
 * så de visas en per rad:
 *
 *   1. Har texten egna radbrytningar gäller de — inget annat delas.
 *   2. Annars, om texten innehåller minst två frågor, bryts raden efter varje
 *      frågetecken som följs av en ny mening.
 *   3. Annars är texten en rad.
 *
 * Ren funktion — delas av formulär, quiz och chattens avslutssteg.
 */

/** Ny mening efter ett frågetecken: blanksteg och sedan versal, siffra eller citattecken. */
const AFTER_QUESTION_RE = /(?<=\?)\s+(?=["'”»(]?[\p{Lu}\p{N}])/u;

export function helpTextLines(text: string | null | undefined): string[] {
  const raw = (text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return [];

  if (raw.includes('\n')) {
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  const questionMarks = raw.match(/\?/g)?.length ?? 0;
  if (questionMarks < 2) return [raw];

  return raw
    .split(AFTER_QUESTION_RE)
    .map((part) => part.trim())
    .filter(Boolean);
}
