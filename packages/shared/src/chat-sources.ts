/**
 * Källor i chatten — ren och IO-fri (enhetstestad i chat-sources.test.ts).
 *
 * Webbsökningen (`web_search`, CLAUDE.md § 9.8) är alltid tillgänglig i
 * chatten. För att användaren ska se VAR en uppgift kommer ifrån får varje
 * källa ett nummer som gäller i hela tråden: modellen sätter numret i
 * hakparentes efter uppgiften ("… 1,2 miljoner företag [3]"), chatten gör
 * numret till en länk och listar källorna under svaret.
 *
 * Numret är stabilt per tråd: källa [3] är samma källa i varje tur. Det gör
 * att underlaget från en tidigare turs sökning (chat-memory.ts) kan citeras i
 * en följdfråga utan en ny sökning.
 *
 * Modulen innehåller bara publik metadata (titel + URL) — ingen ny dataväg.
 */

// En webbkälla som chattens `web_search`-verktyg (Mistral Web Search, EU)
// hämtade under en tur. Persisteras på assistant-meddelandet så att källorna
// visas under svaret även när tråden öppnas igen (EU AI Act art. 13 —
// transparens om underlag). Innehåller bara publik metadata (titel + URL).
export interface WebSearchSourceRef {
  title: string;
  url: string;
  /** Leverantörens källetikett (t.ex. domän) — valfri. */
  source?: string;
  /**
   * Källans nummer i tråden (1, 2, 3 …) — det som står i hakparentes i
   * svaret. Saknas på meddelanden sparade före numreringen; de visas då i
   * listans ordning.
   */
  n?: number;
}

/** Högsta källnummer som tolkas som en källhänvisning i ett svar. */
export const MAX_SOURCE_NUMBER = 999;
/** Tak för antal källor som följer med mellan turerna i en tråd. */
export const MAX_THREAD_SOURCES = 400;

// [3], [1, 2], [1][2] — men inte [text](länk) och inte årtal som [2024].
const CITATION_RE = /\[(\d{1,3}(?:\s*[,;]\s*\d{1,3})*)\](?!\()/g;

const LOCAL_MARKER_RE = /( ?)\[(\d{1,3}(?:\s*[,;]\s*\d{1,3})*)\](?!\()/g;

function sourceKey(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '');
}

/** Bara http(s)-adresser räknas som källor (aldrig javascript:/data:). */
export function isHttpSourceUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\/\S+$/i.test(url.trim());
}

/** Har källan ett sparat nummer i tråden? */
export function hasSourceNumber(src: WebSearchSourceRef): boolean {
  return validNumber(src.n);
}

function validNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_SOURCE_NUMBER;
}

/** Numren i en hakparentes ("1, 2" → [1, 2]). */
export function parseCitationGroup(inner: string): number[] {
  return inner
    .split(/[,;]/)
    .map((p) => Number(p.trim()))
    .filter((n) => validNumber(n));
}

/** Alla källnummer som svaret hänvisar till, i den ordning de först nämns. */
export function citedSourceNumbers(text: string): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const m of (text || '').matchAll(CITATION_RE)) {
    for (const n of parseCitationGroup(m[1])) {
      if (!seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
  }
  return out;
}

/** Numret som visas för en källa: det sparade, annars platsen i listan. */
export function sourceNumber(src: WebSearchSourceRef, index: number): number {
  return validNumber(src.n) ? src.n : index + 1;
}

/**
 * Lägger en söknings källor i trådens register och returnerar deras nummer,
 * i samma ordning som `incoming`. En källa som redan finns (samma URL) behåller
 * sitt nummer; en ny får nästa lediga. `registry` muteras.
 */
export function registerSources(
  registry: WebSearchSourceRef[],
  incoming: WebSearchSourceRef[]
): number[] {
  const byKey = new Map<string, number>();
  let max = 0;
  registry.forEach((r, i) => {
    const n = sourceNumber(r, i);
    if (!validNumber(r.n)) r.n = n;
    byKey.set(sourceKey(r.url), n);
    if (n > max) max = n;
  });
  const numbers: number[] = [];
  for (const ref of incoming) {
    const key = sourceKey(ref.url);
    const known = byKey.get(key);
    if (known !== undefined) {
      numbers.push(known);
      continue;
    }
    max += 1;
    byKey.set(key, max);
    registry.push({ ...ref, n: max });
    numbers.push(max);
  }
  return numbers;
}

/**
 * Byter en söknings lokala markörer ([1] = sökningens första källa) mot
 * trådens nummer. `numbers[i]` är numret för lokal källa i + 1. En markör
 * utan motsvarande källa tas bort — lämnad kvar skulle den läsas som en
 * hänvisning till en annan källa i tråden. Årtal ([2024]) är inga markörer.
 */
export function renumberCitations(text: string, numbers: number[]): string {
  if (!text) return text;
  return text.replace(LOCAL_MARKER_RE, (_whole, space: string, inner: string) => {
    const local = parseCitationGroup(inner);
    // Mellanslaget före en borttagen markör tas med, så inget blir kvar
    // framför skiljetecknet ("uppgift [9]." → "uppgift.").
    if (local.length === 0 || local.some((n) => n > numbers.length)) return '';
    const mapped = Array.from(new Set(local.map((n) => numbers[n - 1])));
    return `${space}[${mapped.join(', ')}]`;
  });
}

/**
 * Källorna från trådens tidigare svar, så numren fortsätter där de slutade.
 * Bara numrerade källor tas med (äldre meddelanden saknar nummer och har
 * inga hänvisningar i texten).
 */
export function collectThreadSources(
  messages: Array<{ role?: string; sources?: WebSearchSourceRef[] }>
): WebSearchSourceRef[] {
  const byNumber = new Map<number, WebSearchSourceRef>();
  for (const m of messages) {
    if (m.role !== 'assistant' || !Array.isArray(m.sources)) continue;
    for (const s of m.sources) {
      if (!s || !isHttpSourceUrl(s.url) || !validNumber(s.n)) continue;
      if (!byNumber.has(s.n)) byNumber.set(s.n, s);
    }
  }
  return Array.from(byNumber.values())
    .sort((a, b) => (a.n as number) - (b.n as number))
    .slice(-MAX_THREAD_SOURCES);
}

/**
 * Källorna som sparas på ett svar: de som söktes fram i turen och de äldre
 * som svaret hänvisar till — i nummerordning.
 */
export function selectTurnSources(
  text: string,
  registry: WebSearchSourceRef[],
  fetchedThisTurn: Iterable<number>
): WebSearchSourceRef[] {
  const wanted = new Set<number>(fetchedThisTurn);
  for (const n of citedSourceNumbers(text)) wanted.add(n);
  return registry
    .filter((r, i) => wanted.has(sourceNumber(r, i)))
    .sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
}

export interface SourceView {
  n: number;
  source: WebSearchSourceRef;
}

/**
 * Delar upp ett svars källor för visning: de som svaret hänvisar till
 * (`cited`) och övriga som lästes i turen (`other`). Hänvisar svaret inte
 * till någon källa alls visas alla som `cited` — källorna döljs aldrig.
 */
export function splitSourcesForDisplay(
  text: string,
  sources: WebSearchSourceRef[] | undefined
): { cited: SourceView[]; other: SourceView[] } {
  const views: SourceView[] = (sources ?? [])
    .filter((s) => s && isHttpSourceUrl(s.url))
    .map((source, i) => ({ n: sourceNumber(source, i), source }));
  if (views.length === 0) return { cited: [], other: [] };
  const numbered = views.some((v) => validNumber(v.source.n));
  const citedSet = new Set(numbered ? citedSourceNumbers(text) : []);
  const cited = views.filter((v) => citedSet.has(v.n));
  if (cited.length === 0) return { cited: views, other: [] };
  return { cited, other: views.filter((v) => !citedSet.has(v.n)) };
}

/**
 * Läser källistan ur ett strömmat event (okänd indata): bara poster med
 * http(s)-adress släpps igenom, texterna kapas och listan har ett tak.
 */
export function parseLiveSources(raw: unknown): WebSearchSourceRef[] {
  if (!Array.isArray(raw)) return [];
  const out: WebSearchSourceRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (!isHttpSourceUrl(o.url)) continue;
    const ref: WebSearchSourceRef = {
      title: typeof o.title === 'string' && o.title.trim() ? o.title.slice(0, 200) : o.url.trim(),
      url: o.url.trim().slice(0, 2048)
    };
    if (typeof o.source === 'string' && o.source.trim()) ref.source = o.source.slice(0, 80);
    if (validNumber(o.n)) ref.n = o.n;
    out.push(ref);
    if (out.length >= MAX_THREAD_SOURCES) break;
  }
  return out;
}
