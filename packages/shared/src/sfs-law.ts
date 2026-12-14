// Lagtext ur Svensk författningssamling som STRUKTUR (CLAUDE.md § 71.8). Ren
// modul: tolkar riksdagens textformat (data.riksdagen.se/dokument/sfs-<år>-<nr>.text)
// till kapitel och paragrafer, slår upp en paragraf, söker i lagtexten och
// kontrollerar paragrafhänvisningar i en text mot det som faktiskt finns.
//
// Maskningsassistenten svarar aldrig ur minnet om vad lagen säger: den läser
// paragraferna härifrån, och varje hänvisning i svaret prövas mot samma text.
// Lagtexten är inte upphovsrättsskyddad (9 § upphovsrättslagen).

export interface LawSection {
  /** `<kapitel>:<paragraf>`, t.ex. `31:16`, `10:2a`. Lag utan kapitel: `0:3`. */
  id: string;
  /** Kapitlets nyckel, t.ex. `31`, `10a`. `0` = lagen saknar kapitel. */
  chapter: string;
  /** Paragrafens nyckel, t.ex. `16`, `2a`. */
  section: string;
  /** Närmaste rubrik(er) ovanför paragrafen. */
  heading: string;
  text: string;
  /** Lydelsen träder i kraft detta datum (YYYY-MM-DD). */
  effective?: string;
  /** Lydelsen upphör att gälla detta datum (YYYY-MM-DD). */
  expires?: string;
}

export interface LawChapter {
  key: string;
  title: string;
  /** Avdelningens rubrik, när lagen har avdelningar. */
  part?: string;
}

export interface LawDocument {
  /** Kort nyckel: `osl`, `osf`, `tf`. */
  key: string;
  /** Kortnamn i hänvisningar: `OSL`. */
  shortName: string;
  title: string;
  sfs: string;
  /** "t.o.m. SFS 2026:2141" ur källans huvud. */
  amendedThrough: string;
  sourceUrl: string;
  /** När texten hämtades (ISO-datum). */
  fetchedAt: string;
  chapters: LawChapter[];
  sections: LawSection[];
}

export const LAW_MAX_SECTION_CHARS = 12_000;

const CHAPTER_RE = /^(\d+)(?: ([a-z]))? kap\. (\p{Lu}.*)$/u;
const SECTION_RE = /^(\d+)(?: ([a-z]))? §(?:\s+|$)/;
// "/Upphör att gälla U:2027-01-01/", "/Träder i kraft I:2027-01-01/", "/Ersätts genom omtryck U:…/".
const MARKER_RE = /\/[^/\n]*?\b([UI]):(\d{4}-\d{2}-\d{2})[^/\n]*\//g;
const STOP_BLOCKS = new Set(['övergångsbestämmelser', 'bilaga']);

function sectionOrder(num: number, letter: string | undefined): number {
  return num * 100 + (letter ? letter.charCodeAt(0) - 96 : 0);
}

function unwrap(lines: string[]): string {
  return lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join(' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function headerValue(raw: string, label: string): string {
  const m = raw.match(new RegExp(`^${label}:[ \\t]*(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

interface Block {
  text: string;
  lines: number;
}

function looksLikeHeading(block: Block): boolean {
  const t = block.text;
  if (t.length === 0 || t.length > 240 || block.lines > 4) return false;
  if (!/^\p{Lu}/u.test(t)) return false;
  // En rubrik slutar inte med skiljetecken — utom förkortningen "m.m." / "m.fl.".
  if (/[.:;,]$/.test(t) && !/\bm\.(m|fl)\.$/.test(t)) return false;
  if (/^\d+\.\s/.test(t) || /^[a-z]\)\s/.test(t) || /^[-–]\s/.test(t)) return false;
  return true;
}

/**
 * Tolkar riksdagens textformat till kapitel och paragrafer. Rader är hårt
 * brutna och stycken skiljs med tom rad; en paragraf börjar med "16 § …",
 * ett kapitel med "31 kap. Rubrik". Tolkningen slutar vid
 * "Övergångsbestämmelser" eller "Bilaga". `only` begränsar till vissa kapitel.
 */
export function parseSfsText(
  raw: string,
  meta: { key: string; shortName: string; sourceUrl: string; fetchedAt: string; only?: readonly string[] }
): LawDocument {
  const text = raw.replace(/\r\n?/g, '\n');
  const allLines = text.split('\n');
  const title = (allLines.find((l) => l.trim().length > 0) ?? '').trim();
  const sfs = headerValue(text, 'SFS nr');
  const amendedThrough = headerValue(text, 'Ändrad');

  // Innehållet börjar efter huvudets sista rad ("Källa: …").
  let start = allLines.findIndex((l) => /^Källa:/.test(l));
  start = start >= 0 ? start + 1 : 0;

  const blocks: Block[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length > 0) {
      blocks.push({ text: unwrap(cur), lines: cur.length });
      cur = [];
    }
  };
  for (let i = start; i < allLines.length; i++) {
    const line = allLines[i];
    if (line.trim() === '') flush();
    else cur.push(line);
  }
  flush();

  type Kind = 'part' | 'chapter' | 'section' | 'heading' | 'body' | 'stop';
  const kinds: Kind[] = new Array(blocks.length).fill('body');
  // Första passet: det som går att avgöra av blocket självt.
  let chapterNum = 0;
  let chapterLetter = '';
  let sectionOrd = -1;
  let sectionsInChapter = 0;
  let totalSections = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const bare = b.text.replace(MARKER_RE, '').trim();
    if (STOP_BLOCKS.has(bare.toLowerCase())) {
      // "Bilaga" i löptext är aldrig ett eget block — detta är slutet på lagen.
      if (totalSections > 0) {
        kinds[i] = 'stop';
        break;
      }
      continue;
    }
    if (/^AVDELNING\b/.test(bare)) {
      kinds[i] = 'part';
      continue;
    }
    const ch = bare.match(CHAPTER_RE);
    if (ch && b.lines <= 6) {
      const num = Number(ch[1]);
      const letter = ch[2] ?? '';
      const next = num === chapterNum + 1 && !letter;
      const lettered = num === chapterNum && letter > chapterLetter;
      // Innehållsförteckning före lagtexten: börja om när "1 kap." kommer igen.
      const restart = num === 1 && !letter && totalSections === 0;
      if (next || lettered || restart) {
        kinds[i] = 'chapter';
        chapterNum = num;
        chapterLetter = letter;
        sectionOrd = -1;
        sectionsInChapter = 0;
        continue;
      }
    }
    const sec = bare.match(SECTION_RE);
    if (sec) {
      const ord = sectionOrder(Number(sec[1]), sec[2]);
      // Samma nummer två gånger = två lydelser (upphör/träder i kraft).
      if (ord >= sectionOrd || sectionsInChapter === 0) {
        kinds[i] = 'section';
        sectionOrd = ord;
        sectionsInChapter++;
        totalSections++;
        continue;
      }
    }
  }
  // Andra passet: en rubrik är ett kort block utan slutpunkt som följs av en
  // paragraf, ett kapitel eller en annan rubrik.
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (kinds[i] !== 'body') continue;
    const nextKind = i + 1 < blocks.length ? kinds[i + 1] : 'stop';
    const bare = { ...blocks[i], text: blocks[i].text.replace(MARKER_RE, '').trim() };
    if ((nextKind === 'section' || nextKind === 'heading' || nextKind === 'chapter' || nextKind === 'part') && looksLikeHeading(bare)) {
      kinds[i] = 'heading';
    }
  }

  const chapters: LawChapter[] = [];
  const sections: LawSection[] = [];
  let part = '';
  let chapterKey = '0';
  let pending: string[] = [];
  let current: LawSection | null = null;
  const only = meta.only ? new Set(meta.only) : null;
  const keep = () => !only || only.has(chapterKey);
  const close = () => {
    if (current && keep()) {
      current.text = current.text.trim().slice(0, LAW_MAX_SECTION_CHARS);
      sections.push(current);
    }
    current = null;
  };

  for (let i = 0; i < blocks.length; i++) {
    const kind = kinds[i];
    const b = blocks[i];
    if (kind === 'stop') break;
    const bare = b.text.replace(MARKER_RE, '').replace(/\s{2,}/g, ' ').trim();
    if (kind === 'part') {
      close();
      part = bare;
      pending = [];
    } else if (kind === 'chapter') {
      close();
      const m = bare.match(CHAPTER_RE)!;
      chapterKey = `${m[1]}${m[2] ?? ''}`;
      if (keep()) chapters.push({ key: chapterKey, title: m[3].trim(), ...(part ? { part } : {}) });
      pending = [];
    } else if (kind === 'heading') {
      close();
      pending.push(bare);
    } else if (kind === 'section') {
      close();
      const m = bare.match(SECTION_RE)!;
      const section = `${m[1]}${m[2] ?? ''}`;
      let effective: string | undefined;
      let expires: string | undefined;
      for (const mk of b.text.matchAll(MARKER_RE)) {
        if (mk[1] === 'U') expires = mk[2];
        else effective = mk[2];
      }
      current = {
        id: `${chapterKey}:${section}`,
        chapter: chapterKey,
        section,
        heading: pending.join(' — '),
        text: bare,
        ...(effective ? { effective } : {}),
        ...(expires ? { expires } : {})
      };
      pending = [];
    } else if (current) {
      current.text += `\n\n${bare}`;
    }
  }
  close();

  return {
    key: meta.key,
    shortName: meta.shortName,
    title,
    sfs,
    amendedThrough,
    sourceUrl: meta.sourceUrl,
    fetchedAt: meta.fetchedAt,
    chapters,
    sections
  };
}

/* ── Uppslag ──────────────────────────────────────────────────────────── */

/** "31 kap. 16 §", "2 a §" (lag utan kapitel). */
export function lawSectionRef(chapter: string, section: string): string {
  const spaced = (key: string) => key.replace(/^(\d+)([a-z])$/, '$1 $2');
  return chapter === '0' ? `${spaced(section)} §` : `${spaced(chapter)} kap. ${spaced(section)} §`;
}

/** "OSL 31 kap. 16 §". */
export function lawSectionLabel(doc: Pick<LawDocument, 'shortName'>, s: Pick<LawSection, 'chapter' | 'section'>): string {
  return `${doc.shortName} ${lawSectionRef(s.chapter, s.section)}`;
}

/** Nyckel ur fri text: "2 a" / "2a" / " 16 " → "2a" / "16". Ogiltigt ⇒ ''. */
export function normalizeLawKey(value: unknown): string {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
  const m = raw.trim().toLowerCase().match(/^(\d{1,3})\s*([a-z])?$/);
  return m ? `${Number(m[1])}${m[2] ?? ''}` : '';
}

/** Gäller lydelsen den dagen? (YYYY-MM-DD) */
export function lawSectionInForce(s: Pick<LawSection, 'effective' | 'expires'>, today: string): boolean {
  if (s.effective && s.effective > today) return false;
  if (s.expires && s.expires <= today) return false;
  return true;
}

/**
 * Alla lydelser av en paragraf: den som gäller i dag först, därefter kommande.
 * Tom lista = paragrafen finns inte i lagen.
 */
export function findLawSections(doc: LawDocument, chapter: string, section: string, today: string): LawSection[] {
  const id = `${chapter}:${section}`;
  const all = doc.sections.filter((s) => s.id === id);
  return [...all].sort((a, b) => Number(lawSectionInForce(b, today)) - Number(lawSectionInForce(a, today)));
}

/** En rad om lydelsens giltighet, eller '' när den gäller utan förbehåll. */
export function lawSectionValidityNote(s: Pick<LawSection, 'effective' | 'expires'>, today: string): string {
  if (s.effective && s.effective > today) return `Lydelse som träder i kraft ${s.effective}.`;
  if (s.expires && s.expires > today) return `Lydelse som gäller till ${s.expires}; en ny lydelse träder då i kraft.`;
  if (s.expires && s.expires <= today) return `Lydelsen upphörde att gälla ${s.expires}.`;
  return '';
}

/** Kapitlets paragrafer med rubrik och första mening (för översikt). */
export function lawChapterOutline(doc: LawDocument, chapter: string, today: string): Array<{ ref: string; heading: string; lead: string }> {
  const seen = new Set<string>();
  const out: Array<{ ref: string; heading: string; lead: string }> = [];
  for (const s of doc.sections) {
    if (s.chapter !== chapter || seen.has(s.id)) continue;
    const best = findLawSections(doc, s.chapter, s.section, today)[0] ?? s;
    seen.add(s.id);
    const body = best.text.replace(SECTION_RE, '');
    out.push({ ref: lawSectionRef(s.chapter, s.section), heading: best.heading, lead: body.slice(0, 160).trim() });
  }
  return out;
}

/* ── Sökning ──────────────────────────────────────────────────────────── */

const STOPWORDS = new Set(
  'och eller att som för med den det en ett av på i är om till från har får kan ska inte vid när vad hur vilka vilket vilken man sig sin sitt sina de dem denna detta dessa där här också bara enligt gäller lag lagen paragraf kap kapitel uppgift uppgifter'.split(
    ' '
  )
);

export function lawSearchTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 12);
}

export interface LawSearchHit {
  law: string;
  section: LawSection;
  label: string;
  score: number;
  snippet: string;
}

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i >= 0 && n < 6; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

/**
 * Enkel, förklarbar sökning: varje sökord räknas som delsträng (svenska
 * sammansättningar: "upphandling" träffar "upphandlingsärende"), sällsynta ord
 * väger tyngre, och träff i rubriken väger dubbelt. Bara gällande lydelser.
 */
export function searchLaw(docs: readonly LawDocument[], query: string, today: string, limit = 8): LawSearchHit[] {
  const terms = lawSearchTerms(query);
  if (terms.length === 0) return [];
  const pool: Array<{ doc: LawDocument; s: LawSection; text: string; heading: string }> = [];
  for (const doc of docs) {
    const titles = new Map(doc.chapters.map((c) => [c.key, c.title]));
    for (const s of doc.sections) {
      if (!lawSectionInForce(s, today)) continue;
      pool.push({ doc, s, text: s.text.toLowerCase(), heading: `${s.heading} ${titles.get(s.chapter) ?? ''}`.toLowerCase() });
    }
  }
  const weight = new Map<string, number>();
  for (const t of terms) {
    const df = pool.reduce((n, p) => n + (p.text.includes(t) || p.heading.includes(t) ? 1 : 0), 0);
    weight.set(t, df === 0 ? 0 : Math.log(1 + pool.length / df));
  }
  const hits: LawSearchHit[] = [];
  for (const p of pool) {
    let score = 0;
    let matched = 0;
    let firstAt = -1;
    for (const t of terms) {
      const w = weight.get(t) ?? 0;
      if (w === 0) continue;
      const inText = countOccurrences(p.text, t);
      const inHeading = p.heading.includes(t) ? 1 : 0;
      if (inText + inHeading === 0) continue;
      matched++;
      score += w * (Math.min(inText, 4) * 0.6 + inHeading * 2 + 1);
      if (firstAt < 0 && inText > 0) firstAt = p.text.indexOf(t);
    }
    if (matched === 0) continue;
    // Paragrafer som träffar fler av sökorden går före.
    score *= 1 + (matched - 1) * 0.5;
    const from = Math.max(0, (firstAt < 0 ? 0 : firstAt) - 80);
    const snippet = `${from > 0 ? '…' : ''}${p.s.text.slice(from, from + 260).replace(/\s+/g, ' ').trim()}${from + 260 < p.s.text.length ? '…' : ''}`;
    hits.push({ law: p.doc.key, section: p.s, label: lawSectionLabel(p.doc, p.s), score, snippet });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
}

/* ── Hänvisningar i en text ───────────────────────────────────────────── */

export interface LawCitation {
  /** Lagens nyckel när hänvisningen går att knyta till en lag i underlaget; annars null. */
  law: string | null;
  chapter: string;
  section: string;
  /** Hänvisningen som den står i texten. */
  raw: string;
}

const CITATION_RE = /(\d{1,3}(?:\s?[a-z])?)\s*kap\.\s*((?:\d{1,3}(?:\s?[a-z])?)(?:\s*(?:,|och|eller|samt|–|-)\s*\d{1,3}(?:\s?[a-z])?)*)\s*§/g;

const LAW_HINTS: Array<{ re: RegExp; law: string | null }> = [
  { re: /\b(OSL|offentlighets- och sekretesslag(en)?)\b/i, law: 'osl' },
  { re: /\b(TF|tryckfrihetsförordning(en)?)\b/i, law: 'tf' },
  { re: /\b(OSF|offentlighets- och sekretessförordning(en)?)\b/i, law: 'osf' },
  // Andra författningar: hänvisningen kan inte prövas mot underlaget.
  { re: /\b(LOU|LUF|LUK|LUFS|FL|KL|RF|YGL|GDPR|förvaltningslag(en)?|kommunallag(en)?|regeringsform(en)?|arkivlag(en)?|lagen \(\d{4}:\d+\))/i, law: null }
];

/**
 * Hittar "N kap. M §"-hänvisningar. Lagen avgörs av ett lagnamn direkt efter
 * hänvisningen ("2 kap. 18 § tryckfrihetsförordningen"), annars av närmaste
 * lagnamn tidigare i samma mening; utan lagnamn antas `defaultLaw`.
 */
export function extractLawCitations(text: string, defaultLaw = 'osl'): LawCitation[] {
  const out: LawCitation[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(CITATION_RE)) {
    const at = m.index ?? 0;
    // Samma mening: tillbaka till närmaste meningsslut (inte "kap." eller "§§").
    const window = text.slice(Math.max(0, at - 240), at);
    const cut = Math.max(window.lastIndexOf('\n'), ...[...window.matchAll(/[.!?]\s+(?=\p{Lu})/gu)].map((b) => (b.index ?? 0) + 1));
    const before = cut >= 0 ? window.slice(cut) : window;
    const after = text.slice(at + m[0].length, at + m[0].length + 44);
    let law: string | null = defaultLaw;
    let bestDist = Infinity;
    for (const hint of LAW_HINTS) {
      const b = [...before.matchAll(new RegExp(hint.re.source, 'gi'))].pop();
      if (b && before.length - ((b.index ?? 0) + b[0].length) < bestDist) {
        bestDist = before.length - ((b.index ?? 0) + b[0].length);
        law = hint.law;
      }
    }
    for (const hint of LAW_HINTS) {
      // Direkt efter: "… § tryckfrihetsförordningen", "… §§ OSL".
      const a = after.match(hint.re);
      if (a && /^[§\s]*$/.test(after.slice(0, a.index ?? 0)) && (a.index ?? 0) <= 3) law = hint.law;
    }
    const chapter = normalizeLawKey(m[1]);
    for (const part of m[2].split(/\s*(?:,|och|eller|samt)\s*/)) {
      // "2–4 §§" = ett intervall: ändpunkterna prövas.
      for (const end of part.split(/\s*[–-]\s*/)) {
        const section = normalizeLawKey(end);
        if (!chapter || !section) continue;
        const key = `${law ?? '?'}:${chapter}:${section}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ law, chapter, section, raw: `${lawSectionRef(chapter, section)}` });
      }
    }
  }
  return out;
}

export interface LawCitationCheck {
  /** Hänvisningar som finns i underlaget. */
  found: Array<{ law: string; section: LawSection; label: string }>;
  /** Hänvisningar till paragrafer som INTE finns i lagen. */
  missing: string[];
  /** Hänvisningar till författningar utanför underlaget (kan inte prövas). */
  outside: string[];
}

/** Prövar varje hänvisning i texten mot lagtexten. */
export function checkLawCitations(text: string, docs: readonly LawDocument[], today: string, defaultLaw = 'osl'): LawCitationCheck {
  const byKey = new Map(docs.map((d) => [d.key, d]));
  const res: LawCitationCheck = { found: [], missing: [], outside: [] };
  for (const c of extractLawCitations(text, defaultLaw)) {
    const doc = c.law ? byKey.get(c.law) : undefined;
    if (!doc) {
      res.outside.push(c.raw);
      continue;
    }
    // En lag som bara delvis finns i underlaget (TF 2 kap.) kan inte motbevisa andra kapitel.
    if (!doc.chapters.some((ch) => ch.key === c.chapter)) {
      const partial = doc.chapters.length > 0 && doc.key !== defaultLaw;
      (partial ? res.outside : res.missing).push(`${doc.shortName} ${c.raw}`);
      continue;
    }
    const hit = findLawSections(doc, c.chapter, c.section, today)[0];
    if (hit) res.found.push({ law: doc.key, section: hit, label: lawSectionLabel(doc, hit) });
    else res.missing.push(`${doc.shortName} ${c.raw}`);
  }
  return res;
}
