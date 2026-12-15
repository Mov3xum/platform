/**
 * Snabbsökningen överst på Startups (`/startups`): hitta ett bolag på namn,
 * fas eller status och öppna bolagskortet. Ren logik — ingen IO, ingen React.
 */

export interface StartupFinderRow {
  id: string;
  name: string;
  /** Fasens etikett, t.ex. "INCUBATION". */
  phase?: string;
  /** Statusens etikett, t.ex. "Aktiv". */
  status?: string;
}

/** Gemener utan diakritik, så "angels" hittar "Ängels" och "ostra" "Östra". */
export function foldSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Sökorden i en fråga (blanksteg skiljer; högst åtta ord). */
export function finderWords(query: string): string[] {
  return foldSearchText(query).split(/\s+/).filter(Boolean).slice(0, 8);
}

/**
 * Rangordning för en träff — lägre är bättre:
 * 0 = namnet börjar med frågan, 1 = ett ord i namnet börjar med första
 * sökordet, 2 = träff någon annanstans i namnet, 3 = träff bara på fas/status.
 */
function rank(row: StartupFinderRow, words: string[], query: string): number | null {
  const name = foldSearchText(row.name);
  const rest = foldSearchText(`${row.phase ?? ''} ${row.status ?? ''}`);
  const haystack = `${name} ${rest}`;
  if (!words.every((w) => haystack.includes(w))) return null;
  if (name.startsWith(query)) return 0;
  const allInName = words.every((w) => name.includes(w));
  if (!allInName) return 3;
  const nameWords = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return nameWords.some((nw) => nw.startsWith(words[0])) ? 1 : 2;
}

/**
 * Bolagen som matchar frågan, bäst träff först och därefter i namnordning.
 * Varje sökord måste finnas i namn, fas eller status. Tom fråga ger en tom
 * lista (sidan visar då hela tabellen som vanligt).
 */
export function searchStartups<T extends StartupFinderRow>(rows: T[], query: string): T[] {
  const words = finderWords(query);
  if (words.length === 0) return [];
  const folded = words.join(' ');
  const hits: { row: T; rank: number }[] = [];
  for (const row of rows) {
    const r = rank(row, words, folded);
    if (r !== null) hits.push({ row, rank: r });
  }
  hits.sort((a, b) => a.rank - b.rank || a.row.name.localeCompare(b.row.name, 'sv'));
  return hits.map((h) => h.row);
}

/** Nästa markerade rad vid pil upp/ned; stannar i listans ändar. */
export function moveFinderIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, current + delta));
}
