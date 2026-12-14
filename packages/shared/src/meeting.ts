/**
 * Mötesläge i chatten (CLAUDE.md § 34) — ren, delad möteslogik.
 *
 * Ligger i `@platform/shared` så att BÅDE klienten (MeetingMode, segmenterad
 * inspelning) och servern (segment-routen, spara-flödet) arbetar mot exakt
 * samma gränser och transkript-sammanfogning — klienten är aldrig
 * säkerhetsgränsen, men den ska inte kunna spela in något servern garanterat
 * avvisar. Ingen IO, inga importer → enhetstestbar (`yarn test`).
 *
 * Integritet: ljudet är transient (segment skickas, transkriberas, kastas —
 * § 31-principen är orörd). Bara texten lever vidare, i `meeting_transcripts`
 * (STRIKT ägaren-bara) tills coachen sparar protokollet på bolagskortet —
 * då purgas råtranskriptet (lagringsminimering, GDPR § 5).
 */

/**
 * LÄNGSTA segment i sekunder (hårt tak). Klienten fångar ljudet som en
 * kontinuerlig PCM-ström (Web Audio, ingen MediaRecorder-omstart — omstarten
 * tappade några hundra millisekunder tal i varje skarv) och klipper helst i
 * en PAUS i talet mellan `MEETING_MIN_SEGMENT_SECONDS` och det här taket, så
 * att ord aldrig delas mitt itu. Nås taket utan paus klipps segmentet ändå.
 * Kort nog för live-känsla och liten förlust vid krasch; lång nog för att
 * ge modellen sammanhang. Se `meeting-segmenter.ts`.
 */
export const MEETING_SEGMENT_SECONDS = 90;

/** Tidigast klipp (i en paus) för ordinarie segment. */
export const MEETING_MIN_SEGMENT_SECONDS = 60;

/**
 * Det FÖRSTA segmentet hålls kort så att live-transkriptet syns snabbt —
 * annars ser ett kort möte (eller de första 90 sekunderna av ett långt) ut
 * som att transkriberingen inte fungerar. Ett tidigt fel (t.ex. Voxtral
 * felkonfigurerad) upptäcks då också direkt i stället för efter 90 s.
 * Segmentlängder är en ren klientangelägenhet — servern bryr sig bara om
 * index (luck-detekteringen) och per-klipp-taken i voice.ts.
 */
export const MEETING_FIRST_SEGMENT_SECONDS = 20;

/** Tidigast klipp (i en paus) för det första segmentet. */
export const MEETING_FIRST_SEGMENT_MIN_SECONDS = 8;

/**
 * Så lång sammanhängande tystnad (ms) som räknas som en paus att klippa i.
 * Naturliga andningspauser mellan meningar är 300–800 ms; 500 ms fångar dem
 * utan att klippa mitt i en tvekan inne i en mening.
 */
export const MEETING_PAUSE_MS = 500;

/** Hårt tak på möteslängd (robusthet/kostnad, EU AI Act art. 15). */
export const MAX_MEETING_SECONDS = 3 * 60 * 60;

/**
 * Hårt tak på antal segment per möte. 3 h med klipp tidigast var 60:e sekund
 * = 180 segment; marginalen täcker det korta första segmentet och retries.
 */
export const MAX_MEETING_SEGMENTS = 240;

/** Osparade möten purgas efter så här många dagar (lagringsminimering). */
export const MEETING_STALE_DAYS = 7;

export const MAX_MEETING_TITLE = 200;

/** Tak på anteckningens text (rubrik + protokoll) på bolagskortet. */
export const MAX_MEETING_NOTE_CHARS = 120_000;

/**
 * Tak på transkriptet som sparas (`notes.transcript` resp. mötesfilen). Ett
 * möte på tre timmar (`MAX_MEETING_SECONDS`) i högt taltempo ger drygt
 * 200 000 tecken med tidsstämplar — taket ligger över det, så ett helt möte
 * ryms. MÅSTE vara ≤ fältets max i schemat (migration 1700000235).
 */
export const MAX_MEETING_TRANSCRIPT_CHARS = 300_000;

/** Fältets max före migration 1700000235 — reserv mot ett äldre schema. */
export const LEGACY_MEETING_TRANSCRIPT_CHARS = 150_000;

/**
 * Kapar ett transkript vid `max` tecken — vid en radbrytning när en finns
 * nära — och säger om något kapades. Anroparen MÅSTE visa `cut` för
 * användaren: ett transkript får aldrig kortas tyst (råtranskriptet töms när
 * mötet sparats).
 */
export function capMeetingTranscript(
  text: string,
  max: number = MAX_MEETING_TRANSCRIPT_CHARS
): { text: string; cut: boolean; dropped: number } {
  if (text.length <= max) return { text, cut: false, dropped: 0 };
  const hard = text.slice(0, max);
  const br = hard.lastIndexOf('\n');
  const kept = (br > max * 0.9 ? hard.slice(0, br) : hard).trimEnd();
  return { text: kept, cut: true, dropped: text.length - kept.length };
}

/**
 * Samtyckestexten coachen bekräftar INNAN inspelningen startar (GDPR art. 7 +
 * art. 13 — mötet spelar in ANDRA människor, inte bara användarens egen röst).
 * Delad så att UI-texten och det som `consent_confirmed_at` intygar aldrig
 * divergerar.
 */
export const MEETING_CONSENT_TEXT =
  'Alla deltagare är informerade om att mötet transkriberas av AI ' +
  '(Voxtral, Mistral — EU-suveränt) och att protokollet kan sparas på ' +
  'bolagskortet. Ljudet lagras aldrig — bara texten.';

/** Markör som sätts in där ett segment saknas (uppladdning/transkribering föll). */
export const MEETING_GAP_MARKER =
  '[Lucka i inspelningen — ett avsnitt kunde inte transkriberas]';

export type MeetingStatus = 'recording' | 'ended' | 'saved' | 'discarded';

/**
 * Mötestyp (migration 1700000148). `startup` = möte om/med ett bolag i
 * portföljen (protokollet sparas på bolagskortet); `internal` = Movexum-
 * internt (ledningsgrupp, styrelse, team …); `external` = med en part som
 * inte är ett portföljbolag (partner, kommun, investerare, annan inkubator).
 * För internt/externt anger coachen i fritext vem/vad mötet gäller
 * (`counterpart`) och protokollet sparas som fil i coachens Filer.
 */
export type MeetingKind = 'startup' | 'internal' | 'external';

export const MEETING_KINDS: readonly MeetingKind[] = ['startup', 'internal', 'external'];

export const MEETING_KIND_LABELS: Record<MeetingKind, string> = {
  startup: 'Bolagsmöte',
  internal: 'Internt möte',
  external: 'Externt möte'
};

export const MEETING_KIND_HINTS: Record<MeetingKind, string> = {
  startup: 'Möte med eller om ett bolag i portföljen — protokollet sparas på bolagskortet.',
  internal: 'Movexum-internt (ledningsgrupp, styrelse, team) — protokollet sparas som fil i dina Filer.',
  external: 'Med en extern part (partner, kommun, investerare) — protokollet sparas som fil i dina Filer.'
};

/** Tak för fritextetiketten "vem/vad gäller mötet" (organisation/forum — inga personnamn). */
export const MAX_MEETING_COUNTERPART = 200;

export function isMeetingKind(value: unknown): value is MeetingKind {
  return typeof value === 'string' && (MEETING_KINDS as readonly string[]).includes(value);
}

/** Saknat/okänt värde (omigrerad instans, äldre rad) tolkas som bolagsmöte. */
export function normalizeMeetingKind(value: unknown): MeetingKind {
  return isMeetingKind(value) ? value : 'startup';
}

/** Trimmar och cappar motparts-etiketten; tom sträng när inget angetts. */
export function normalizeMeetingCounterpart(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_MEETING_COUNTERPART);
}

/**
 * Läsbar etikett för vem/vad mötet gäller — bolagsnamnet för bolagsmöten,
 * annars motparten (eller typens namn när inget angetts).
 */
export function meetingSubjectLabel(input: {
  kind: MeetingKind;
  startupName?: string;
  counterpart?: string;
}): string {
  if (input.kind === 'startup') return input.startupName?.trim() || 'Bolag ej valt';
  return input.counterpart?.trim() || MEETING_KIND_LABELS[input.kind];
}

/**
 * Filnamn för ett internt/externt mötesprotokoll i Filer. Deterministiskt,
 * filsystemsäkert (inga snedstreck/kontrolltecken), cappat.
 */
export function meetingProtocolFilename(input: {
  kind: MeetingKind;
  counterpart?: string;
  title?: string;
  dateIso: string;
}): string {
  const date = /^\d{4}-\d{2}-\d{2}/.test(input.dateIso) ? input.dateIso.slice(0, 10) : 'datum';
  // Ämne/titel cappas var för sig så att datumet alltid ryms i namnet.
  const subject = meetingSubjectLabel({ kind: input.kind, counterpart: input.counterpart }).slice(0, 70);
  const title = (input.title ?? '').trim().slice(0, 40);
  const raw = ['Mötesanteckning', subject, title, date].filter(Boolean).join(' – ');
  const safe = raw.replace(/[\\/:*?"<>|]/g, '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
  return `${safe.slice(0, 120)}.md`;
}

export const RESUMABLE_MEETING_STATUSES: readonly MeetingStatus[] = [
  'recording',
  'ended'
];

export function isResumableMeetingStatus(status: string): boolean {
  return (RESUMABLE_MEETING_STATUSES as readonly string[]).includes(status);
}

/**
 * En talartur inom ETT segment (Fas 3-diarisering, § 34.4 — env-gated).
 * Etiketten är SEGMENTLOKAL och anonym ("S1", "S2"): ljudet finns inte kvar
 * att jämföra mot mellan segment och röstavtryck byggs aldrig, så "S1" i två
 * olika segment är inte nödvändigtvis samma person. Transkriptet renderar
 * därför turerna som repliker med talstreck, inte med numrerade talare —
 * numreringen sätter den språkliga turindelningen (Fas 2) eller coachen.
 */
export interface MeetingTurn {
  speaker: string;
  text: string;
  /** Sekunder från SEGMENTETS början när turen började (från API:et, valfri). */
  start?: number;
}

export const MAX_MEETING_TURNS_PER_SEGMENT = 200;

/** Markör för en replik (talarbyte upptäckt i ljudet). */
export const MEETING_TURN_PREFIX = '– ';

/**
 * Ett transkriberat segment. `speaker` är reserverat för en framtida
 * segmentövergripande talarindelning (anonyma etiketter som en människa
 * döper; biometrisk röstidentifiering byggs ALDRIG, § 31.4).
 */
export interface MeetingSegment {
  /** Ordningsnummer (0-baserat) — sätts av klienten, används för luck-detektering. */
  index: number;
  /** Transkriberad (personnummer-sanerad) text. Tom sträng = tystnad, inte fel. */
  text: string;
  /** ISO-tidsstämpel när segmentet spelades in (valfri). */
  at?: string;
  /** Reserverad anonym talar-etikett ("Talare 1") — aldrig en identitet. */
  speaker?: string;
  /** Talarturer inom segmentet när diarisering var på (annars utelämnat). */
  turns?: MeetingTurn[];
  /** Språkkod modellen rapporterade för segmentet (diagnostik, PII-fri). */
  language?: string;
  /**
   * Sekunder från MÖTETS början när segmentet började (räknat på ljud-
   * samples i klienten — exakt, oberoende av uppladdningstid). Saknas för
   * segment inspelade före tidsstämplingen; då visas ingen tid för dem.
   */
  start?: number;
  /** Segmentets längd i sekunder. */
  duration?: number;
}

export interface MeetingTranscriptRecord {
  id: string;
  tenant: string;
  owner: string;
  startup?: string;
  status: MeetingStatus;
  /** Mötestyp (migration 1700000148); saknat = `startup`. */
  kind?: MeetingKind;
  /** Vem/vad mötet gäller för internt/externt (fritext, organisation/forum). */
  counterpart?: string;
  title?: string;
  segments?: MeetingSegment[];
  consent_confirmed_at?: string;
  started_at?: string;
  ended_at?: string;
  created: string;
  updated: string;
}

/** Normaliserar ett segments talarturer: bara `{speaker, text}` med text, cappat. */
export function normalizeMeetingTurns(raw: unknown): MeetingTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: MeetingTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;
    const speaker = typeof rec.speaker === 'string' && rec.speaker.trim() ? rec.speaker.trim() : '?';
    const turn: MeetingTurn = { speaker, text };
    const start = normalizeSeconds(rec.start, MEETING_SEGMENT_SECONDS * 4);
    if (start !== undefined) turn.start = start;
    out.push(turn);
    if (out.length >= MAX_MEETING_TURNS_PER_SEGMENT) break;
  }
  return out;
}

/** Normaliserar en segments-array från DB: filtrerar skräp, dedupe:ar på index. */
export function normalizeMeetingSegments(raw: unknown): MeetingSegment[] {
  if (!Array.isArray(raw)) return [];
  const byIndex = new Map<number, MeetingSegment>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const index = Number(rec.index);
    if (!Number.isInteger(index) || index < 0 || index > MAX_MEETING_SEGMENTS) continue;
    const text = typeof rec.text === 'string' ? rec.text : '';
    const seg: MeetingSegment = { index, text };
    if (typeof rec.at === 'string' && rec.at) seg.at = rec.at;
    if (typeof rec.speaker === 'string' && rec.speaker) seg.speaker = rec.speaker;
    if (typeof rec.language === 'string' && /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(rec.language)) {
      seg.language = rec.language.toLowerCase();
    }
    const start = normalizeSeconds(rec.start, MAX_MEETING_SECONDS + 600);
    if (start !== undefined) seg.start = start;
    const duration = normalizeSeconds(rec.duration, MEETING_SEGMENT_SECONDS * 4);
    if (duration !== undefined) seg.duration = duration;
    const turns = normalizeMeetingTurns(rec.turns);
    if (turns.length > 0) seg.turns = turns;
    // Sista skrivningen för ett index vinner (retry-uppladdningar).
    byIndex.set(index, seg);
  }
  return Array.from(byIndex.values()).sort((a, b) => a.index - b.index);
}

/**
 * Tar mötet emot avsnitt? Under inspelningen, och även efter att mötet
 * avslutats: ett avsnitt som fortfarande transkriberades när coachen gick
 * till granskningen ska inte gå förlorat. Ett sparat eller kastat möte tar
 * aldrig emot något (råtranskriptet är då tömt).
 */
export function meetingAcceptsSegments(status: string): boolean {
  return status === 'recording' || status === 'ended';
}

/**
 * Lägger ETT avsnitt till mötets lista. Anropas med listan som den ser ut
 * JUST NU i databasen — aldrig med en kopia som lästes före transkriberingen.
 * Två anrop som överlappar (ett långsamt avsnitt och nästa, eller ett nytt
 * försök) får annars det senare att skriva över det förra med en gammal lista.
 */
export function mergeMeetingSegment(existing: unknown, segment: MeetingSegment): MeetingSegment[] {
  const current = normalizeMeetingSegments(existing);
  return normalizeMeetingSegments([...current.filter((s) => s.index !== segment.index), segment]);
}

/**
 * Hur inspelningen gick, räknat i webbläsaren och skickat när mötet avslutas.
 * Bara antal, sekunder och serverns eget felbesked — aldrig text ur mötet.
 * Skrivs i serverloggen så att ett möte som blev tomt går att förklara i
 * efterhand.
 */
export interface MeetingClientStats {
  /** Avsnitt som spelades in. */
  recorded: number;
  /** Avsnitt som servern tagit emot. */
  uploaded: number;
  /** Avsnitt som inte gick att transkribera. */
  failed: number;
  /** Avsnitt som fortfarande väntade när mötet avslutades. */
  pending: number;
  /** Tysta avsnitt (ingen ljudnivå). */
  silent: number;
  /** Avsnitt med ljud men utan tolkbar text. */
  emptyWithAudio: number;
  /** Mötets längd enligt klockan. */
  seconds: number;
  /** Coachen gick till granskningen utan att vänta in kön. */
  skippedWait: boolean;
  /** Senaste felbeskedet från uppladdningen. */
  lastError?: string;
}

export function normalizeMeetingClientStats(raw: unknown): MeetingClientStats | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const count = (value: unknown, max: number): number => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) && n > 0 ? Math.min(max, Math.floor(n)) : 0;
  };
  const stats: MeetingClientStats = {
    recorded: count(rec.recorded, MAX_MEETING_SEGMENTS),
    uploaded: count(rec.uploaded, MAX_MEETING_SEGMENTS),
    failed: count(rec.failed, MAX_MEETING_SEGMENTS),
    pending: count(rec.pending, MAX_MEETING_SEGMENTS),
    silent: count(rec.silent, MAX_MEETING_SEGMENTS),
    emptyWithAudio: count(rec.emptyWithAudio, MAX_MEETING_SEGMENTS),
    seconds: count(rec.seconds, MAX_MEETING_SECONDS + 3600),
    skippedWait: rec.skippedWait === true
  };
  if (typeof rec.lastError === 'string' && rec.lastError.trim()) {
    // Felbeskedet kommer från vår egen server, men det skickas via klienten:
    // siffror och adresser tas bort innan det hamnar i loggen.
    stats.lastError = rec.lastError
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-post]')
      .replace(/\d{6,}/g, '[nummer]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
  }
  return stats;
}

/**
 * Besked till coachen när ett anrop om mötet inte gick fram. Mötet ligger
 * kvar på servern i alla de här fallen — det ska beskedet säga, annars ser
 * det ut som att allt gick förlorat.
 */
export function describeMeetingRequestFailure(
  cause: 'network' | 'timeout' | 'http',
  status = 0
): string {
  const kept = ' Mötet och det som hunnit transkriberas finns kvar.';
  if (cause === 'timeout') return `Servern svarade inte i tid.${kept} Försök igen.`;
  if (cause === 'network') {
    return `Ingen kontakt med servern — kontrollera uppkopplingen.${kept} Försök igen.`;
  }
  if (status === 401) {
    return `Du är inte längre inloggad.${kept} Logga in i en annan flik och försök igen här.`;
  }
  if (status === 403) return 'Åtkomst nekad.';
  if (status === 429) return `För många anrop just nu.${kept} Vänta en stund och försök igen.`;
  return `Servern svarade med ett fel (${status}).${kept} Försök igen.`;
}

/** Ett sekundvärde (0..max, avrundat till tiondelar), annars undefined. */
function normalizeSeconds(raw: unknown, max: number): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined;
  return Math.round(n * 10) / 10;
}

export interface AssembleMeetingTranscriptOptions {
  /**
   * Sätt en tidsstämpel (`[12:30]`, tid sedan mötets start) först i varje
   * avsnitt/replik. Varje segment blir då ett eget stycke. Avstängt ger det
   * kompakta formatet (löptext) som protokollgenereringen läser.
   */
  timestamps?: boolean;
}

/** Tidsstämpel i transkriptet: `[m:ss]` eller `[h:mm:ss]`. */
export function formatMeetingTimestamp(seconds: number): string {
  return `[${formatMeetingClock(seconds)}]`;
}

/**
 * Sätter ihop segmenten till ett läsbart transkript. Saknade index (segment
 * vars uppladdning föll) blir en tydlig lucka-markör i stället för att texten
 * tyst hoppar — coachen ska aldrig luras tro att transkriptet är komplett.
 * Sammanhängande luckor markeras EN gång.
 */
export function assembleMeetingTranscript(
  raw: unknown,
  options: AssembleMeetingTranscriptOptions = {}
): string {
  const segments = normalizeMeetingSegments(raw);
  if (segments.length === 0) return '';
  const maxIndex = segments[segments.length - 1].index;
  const byIndex = new Map(segments.map((s) => [s.index, s]));
  const stamped = options.timestamps === true;

  const parts: string[] = [];
  let buffer: string[] = [];
  let inGap = false;
  const flush = () => {
    const text = buffer.join(' ').replace(/\s+/g, ' ').trim();
    if (text) parts.push(text);
    buffer = [];
  };
  const stamp = (seconds: number | undefined) =>
    stamped && seconds !== undefined ? `${formatMeetingTimestamp(seconds)} ` : '';

  for (let i = 0; i <= maxIndex; i++) {
    const seg = byIndex.get(i);
    if (!seg) {
      if (!inGap) {
        flush();
        parts.push(MEETING_GAP_MARKER);
        inGap = true;
      }
      continue;
    }
    inGap = false;
    // Diariserat segment med MINST två talarbyten: varje tur blir en egen
    // replik med talstreck (aldrig numrerade talare — etiketterna är
    // segmentlokala, se MeetingTurn). En enda tur är bara vanlig text.
    if (seg.turns && seg.turns.length >= 2) {
      flush();
      seg.turns.forEach((turn, n) => {
        const at =
          seg.start !== undefined
            ? turn.start !== undefined
              ? seg.start + turn.start
              : n === 0
                ? seg.start
                : undefined
            : undefined;
        parts.push(`${stamp(at)}${MEETING_TURN_PREFIX}${turn.text}`);
      });
      continue;
    }
    const clean = seg.text.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const line = seg.speaker ? `${seg.speaker}: ${clean}` : clean;
    if (stamped) {
      // Med tidsstämplar är varje segment ett eget stycke — annars går det
      // inte att se var i mötet något sades.
      flush();
      parts.push(`${stamp(seg.start)}${line}`);
    } else {
      buffer.push(line);
    }
  }
  flush();
  return parts.join('\n\n');
}

/**
 * Mötets längd i sekunder ur segmenten (sista segmentets start + längd).
 * null när segmenten saknar tidsstämplar.
 */
export function meetingSegmentsDuration(raw: unknown): number | null {
  const segments = normalizeMeetingSegments(raw);
  let end: number | null = null;
  for (const s of segments) {
    if (s.start === undefined) continue;
    const segEnd = s.start + (s.duration ?? 0);
    if (end === null || segEnd > end) end = segEnd;
  }
  return end === null ? null : Math.round(end);
}

/** Mötets längd i sekunder ur start-/sluttid (null när någon saknas eller är orimlig). */
export function meetingWallDuration(startedAt?: string, endedAt?: string): number | null {
  if (!startedAt || !endedAt) return null;
  const a = new Date(startedAt).getTime();
  const b = new Date(endedAt).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  const sec = Math.round((b - a) / 1000);
  return sec > MAX_MEETING_SECONDS + 3600 ? null : sec;
}

/** "45 min", "1 h 05 min", "under 1 min". */
export function formatMeetingDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const min = Math.round(seconds / 60);
  if (min < 1) return 'under 1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h} h ${String(min % 60).padStart(2, '0')} min`;
}

// ─── Tolkning av ett (redigerat) transkript för visning ────────────────────

/** En rad i det tolkade transkriptet. */
export interface MeetingTranscriptEntry {
  kind: 'line' | 'gap';
  /** Tidsstämpeln som den står (`12:30`), när raden har en. */
  time?: string;
  /** Samma tid i sekunder. */
  seconds?: number;
  /** Talaretikett ("Talare 1", "Anna") — saknas för löptext. */
  speaker?: string;
  /** Raden är en replik markerad med talstreck (talarbyte upptäckt i ljudet). */
  turn?: boolean;
  text: string;
}

const TIMESTAMP_LINE = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$/;
// Talaretikett först på raden: 1–4 ord som vart och ett börjar med VERSAL eller
// är ett tal ("Talare 1", "Anna-Karin Ek", "S2"), högst 40 tecken. Kravet på
// versal gör att löptext med kolon ("vi pratade om: budgeten") inte tolkas
// som en talare.
const SPEAKER_LINE = /^(\p{Lu}[\p{L}\p{N}.'-]*(?: (?:\p{Lu}[\p{L}\p{N}.'-]*|\p{N}+)){0,3}):\s+(\S.*)$/u;

function timestampSeconds(time: string): number {
  const parts = time.split(':').map(Number);
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

/**
 * Tolkar ett transkript (som det sparats, även redigerat för hand) till
 * rader med tid, talare och text — för tabellvisningen på bolagskortet och i
 * Mina möten. Tålig: stycken utan tid/talare blir löptext, en rad utan egen
 * markering inne i ett stycke fortsätter föregående rad.
 */
export function parseMeetingTranscript(text: string): MeetingTranscriptEntry[] {
  const out: MeetingTranscriptEntry[] = [];
  const blocks = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/);
  for (const block of blocks) {
    let current: MeetingTranscriptEntry | null = null;
    for (const rawLine of block.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === MEETING_GAP_MARKER) {
        out.push({ kind: 'gap', text: line });
        current = null;
        continue;
      }
      let rest = line;
      let time: string | undefined;
      const ts = TIMESTAMP_LINE.exec(rest);
      if (ts) {
        time = ts[1];
        rest = ts[2].trim();
      }
      let speaker: string | undefined;
      let turn = false;
      if (rest.startsWith(MEETING_TURN_PREFIX.trim())) {
        turn = true;
        rest = rest.slice(MEETING_TURN_PREFIX.trim().length).trim();
      } else {
        const sp = SPEAKER_LINE.exec(rest);
        if (sp && sp[1].length <= 40) {
          speaker = sp[1];
          rest = sp[2].trim();
        }
      }
      const starts = time !== undefined || speaker !== undefined || turn || !current;
      if (!starts && current) {
        current.text = `${current.text} ${rest}`.trim();
        continue;
      }
      const entry: MeetingTranscriptEntry = { kind: 'line', text: rest };
      if (time !== undefined) {
        entry.time = time;
        entry.seconds = timestampSeconds(time);
      }
      if (speaker) entry.speaker = speaker;
      if (turn) entry.turn = true;
      out.push(entry);
      current = entry;
    }
  }
  return out.filter((e) => e.kind === 'gap' || e.text);
}

/** Talaretiketterna som förekommer i transkriptet, i ordning. */
export function meetingTranscriptSpeakers(text: string): string[] {
  const seen: string[] = [];
  for (const e of parseMeetingTranscript(text)) {
    if (e.speaker && !seen.includes(e.speaker)) seen.push(e.speaker);
  }
  return seen;
}

/** Tak för ett talarnamn som coachen anger. */
export const MAX_MEETING_SPEAKER_NAME = 60;

function cleanSpeakerName(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MEETING_SPEAKER_NAME);
}

/**
 * Byter en talaretikett ("Talare 1") mot ett namn i hela transkriptet — bara
 * där etiketten står först på raden (efter en ev. tidsstämpel), aldrig inne i
 * texten. Tomt/ogiltigt nytt namn ⇒ transkriptet oförändrat.
 */
export function renameMeetingSpeaker(text: string, from: string, to: string): string {
  const target = cleanSpeakerName(to);
  const source = String(from ?? '').trim();
  if (!target || !source || target === source) return text;
  const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(\\s*(?:\\[\\d{1,2}:\\d{2}(?::\\d{2})?\\]\\s*)?)${escaped}:`, 'gm');
  return text.replace(re, `$1${target}:`);
}

const ANONYMOUS_SPEAKER = /^(Talare \d+|S\d+)$/;

/**
 * Byter alla namngivna talaretiketter mot anonyma "Talare N" (redan anonyma
 * lämnas orörda). Används när transkriptet måste skrivas in i en text som
 * når AI-kontexten (schemadrift-fallbacken i sparandet, § 34.6) — namnen får
 * bara finnas i det separata transkriptfältet.
 */
export function anonymizeMeetingSpeakers(text: string): string {
  const speakers = meetingTranscriptSpeakers(text);
  const used = new Set(
    speakers
      .map((sp) => /^Talare (\d+)$/.exec(sp)?.[1])
      .filter((n): n is string => Boolean(n))
      .map(Number)
  );
  let next = 1;
  let out = text;
  for (const sp of speakers) {
    if (ANONYMOUS_SPEAKER.test(sp)) continue;
    while (used.has(next)) next += 1;
    used.add(next);
    out = renameMeetingSpeaker(out, sp, `Talare ${next}`);
  }
  return out;
}

// ─── Deltagare ─────────────────────────────────────────────────────────────

export const MAX_MEETING_PARTICIPANTS = 20;
export const MAX_MEETING_PARTICIPANT_NAME = 80;

/**
 * Normaliserar deltagarlistan som coachen anger (namn, kommaseparerat eller
 * lista). E-postadresser och sifferkedjor (personnummer, telefon) släpps —
 * listan är bara namn att döpa talarna med. Dubbletter tas bort.
 */
export function normalizeMeetingParticipants(raw: unknown): string[] {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,;\n]/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const name = item
      .replace(/[\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_MEETING_PARTICIPANT_NAME);
    if (!name || name.includes('@') || /\d{4,}/.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= MAX_MEETING_PARTICIPANTS) break;
  }
  return out;
}

// ─── Deltagare ur systemets användare ──────────────────────────────────────
//
// Deltagarlistan är fortfarande NAMN (ovan). Mötespanelen kan dessutom föreslå
// plattformens användare så att coachen slipper skriva dem för hand: ett val
// lägger användarens visningsnamn i listan. Inget användar-id sparas på mötet.

/** Vilken krets en användare hör till i förslagslistan. */
export type MeetingPersonGroup = 'staff' | 'startup' | 'other';

/** En användare som kan väljas som deltagare. Bär aldrig e-post. */
export interface MeetingPersonOption {
  id: string;
  name: string;
  group: MeetingPersonGroup;
  /** Bolag användaren är kopplad till (för rubriken och för att lyfta fram mötets bolag). */
  startupIds: string[];
}

const MEETING_STAFF_ROLES = ['admin', 'incubator_lead', 'coach', 'mentor'];

/** Högst så många användare skickas till mötespanelen. */
export const MAX_MEETING_PEOPLE = 1000;

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

/**
 * Gör användarrader till valbara deltagare. En användare utan visningsnamn
 * (eller med ett namn som inte får stå i deltagarlistan — e-postadress,
 * sifferkedja) tas inte med: e-post visas aldrig som namn. Personal först,
 * därefter bolagens medlemmar, i namnordning.
 */
export function buildMeetingPeople(
  rows: ReadonlyArray<{ id?: unknown; display_name?: unknown; roles?: unknown; linked_startups?: unknown }>
): MeetingPersonOption[] {
  const out: MeetingPersonOption[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    if (!id || seen.has(id)) continue;
    const name = normalizeMeetingParticipants([row.display_name])[0];
    if (!name) continue;
    const roles = stringList(row.roles);
    const group: MeetingPersonGroup = roles.some((r) => MEETING_STAFF_ROLES.includes(r))
      ? 'staff'
      : roles.includes('startup_member')
        ? 'startup'
        : 'other';
    seen.add(id);
    out.push({ id, name, group, startupIds: group === 'staff' ? [] : stringList(row.linked_startups) });
  }
  const order: Record<MeetingPersonGroup, number> = { staff: 0, startup: 1, other: 2 };
  out.sort((a, b) => order[a.group] - order[b.group] || a.name.localeCompare(b.name, 'sv'));
  return out.slice(0, MAX_MEETING_PEOPLE);
}

/** Jämförelsenyckel för namn: gemener utan accenter (Åsa = asa, José = jose). */
function nameKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Lägger till ett eller flera namn i deltagarlistan (samma regler som
 * `normalizeMeetingParticipants`: dubbletter och ogiltiga namn släpps, taket
 * gäller). Returnerar samma lista när inget tillkom.
 */
export function addMeetingParticipants(current: readonly string[], names: unknown): string[] {
  const extra = normalizeMeetingParticipants(names);
  if (extra.length === 0) return current as string[];
  const next = normalizeMeetingParticipants([...current, ...extra]);
  return next.length === current.length ? (current as string[]) : next;
}

export function removeMeetingParticipant(current: readonly string[], name: string): string[] {
  const key = name.toLowerCase();
  return current.filter((n) => n.toLowerCase() !== key);
}

export interface MeetingPeopleQuery {
  /** Det användaren skrivit i fältet. */
  query?: string;
  /** Namn som redan står i deltagarlistan — föreslås inte igen. */
  selected?: readonly string[];
  /** Mötets bolag: dess medlemmar lyfts fram. */
  startupId?: string;
  /** Den inloggade — föreslås först. */
  meId?: string;
  limit?: number;
}

/**
 * Förslag i deltagarfältet. Utan söktext: den inloggade, mötets bolags
 * medlemmar och Movexums personal — andra bolags medlemmar visas först när
 * man söker, så listan inte fylls av personer som sällan är med. Med söktext:
 * varje ord måste finnas i namnet (accenter spelar ingen roll), i alla kretsar.
 */
export function suggestMeetingPeople(
  people: readonly MeetingPersonOption[],
  options: MeetingPeopleQuery = {}
): MeetingPersonOption[] {
  const limit = Math.max(1, Math.min(options.limit ?? 8, 50));
  const taken = new Set((options.selected ?? []).map((n) => n.toLowerCase()));
  const words = nameKey(options.query ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  const startupId = options.startupId || '';

  const rank = (p: MeetingPersonOption): number => {
    if (options.meId && p.id === options.meId) return 0;
    if (startupId && p.startupIds.includes(startupId)) return 1;
    if (p.group === 'staff') return 2;
    return 3;
  };

  const out: Array<{ person: MeetingPersonOption; rank: number; starts: boolean }> = [];
  for (const person of people) {
    if (taken.has(person.name.toLowerCase())) continue;
    const key = nameKey(person.name);
    const r = rank(person);
    if (words.length === 0) {
      if (r === 3) continue;
    } else if (!words.every((w) => key.includes(w))) {
      continue;
    }
    out.push({ person, rank: r, starts: words.length > 0 && key.startsWith(words[0]!) });
  }
  out.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.starts) - Number(a.starts) ||
      a.person.name.localeCompare(b.person.name, 'sv')
  );
  // Två användare med samma visningsnamn ger samma deltagare — visa en.
  const names = new Set<string>();
  const unique: MeetingPersonOption[] = [];
  for (const { person } of out) {
    const key = person.name.toLowerCase();
    if (names.has(key)) continue;
    names.add(key);
    unique.push(person);
    if (unique.length >= limit) break;
  }
  return unique;
}

// ─── Protokollet: utdrag för korten i Mina möten ───────────────────────────

const PROTOCOL_HEADINGS = /^(sammanfattning|beslut|åtgärdspunkter|åtgärder)\s*:?\s*$/i;

function protocolSection(protocol: string, heading: RegExp): string[] {
  const lines = String(protocol ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inside = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (PROTOCOL_HEADINGS.test(line.replace(/^#+\s*/, ''))) {
      inside = heading.test(line.replace(/^#+\s*/, ''));
      continue;
    }
    if (inside && line) out.push(line);
  }
  return out;
}

/**
 * Kort sammanfattning för mötets kort: avsnittet "Sammanfattning:" i
 * protokollet, annars första stycket. Kapad vid `max` tecken på ordgräns.
 */
export function meetingProtocolSummary(protocol: string, max = 360): string {
  const section = protocolSection(protocol, /^sammanfattning/i);
  let text = section.join(' ');
  if (!text) {
    const first = String(protocol ?? '')
      .split(/\n\s*\n/)
      .map((b) => b.trim())
      .find((b) => b && !PROTOCOL_HEADINGS.test(b));
    text = first ?? '';
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/** Antal beslut och åtgärdspunkter i protokollet ("Inga …"-rader räknas inte). */
export function meetingProtocolCounts(protocol: string): { decisions: number; actions: number } {
  const count = (lines: string[]) =>
    lines.filter((l) => /^[-•*]\s+/.test(l) && !/^[-•*]\s+inga\b/i.test(l)).length;
  return {
    decisions: count(protocolSection(protocol, /^beslut/i)),
    actions: count(protocolSection(protocol, /^åtgärd/i))
  };
}

// ─── Åtgärdspunkter → kort i Mina uppgifter (§ 44.3) ──────────────────────

/** Högst så här många åtgärdspunkter blir kort per möte. */
export const MAX_MEETING_ACTION_ITEMS = 20;
/** `tasks.description` rymmer 500 tecken. */
export const MAX_MEETING_ACTION_CHARS = 500;

function clampActionText(text: string): string {
  if (text.length <= MAX_MEETING_ACTION_CHARS) return text;
  const cut = text.slice(0, MAX_MEETING_ACTION_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_MEETING_ACTION_CHARS * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/**
 * Normaliserar en åtgärdspunkt till en korttitel: punkt-/numreringstecken och
 * en ev. tom kryssruta ("[ ]") tas bort, blanktecken plattas, texten kapas.
 * Tom sträng = ingen åtgärd ("Inga åtgärdspunkter.").
 */
export function normalizeMeetingActionItem(raw: unknown): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-•*–]|\d{1,2}[.)])\s+/, '')
    .replace(/^\[[ xX]?\]\s+/, '')
    .trim();
  if (!text || /^inga\b/i.test(text)) return '';
  return clampActionText(text);
}

/**
 * Åtgärdspunkterna i protokollet, en per rad under "Åtgärdspunkter:". Samma
 * rader som `meetingProtocolCounts` räknar (punktlista; "Inga …" räknas
 * inte), utan dubbletter och högst `MAX_MEETING_ACTION_ITEMS`.
 */
export function meetingProtocolActionItems(protocol: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of protocolSection(protocol, /^åtgärd/i)) {
    if (!/^(?:[-•*–]|\d{1,2}[.)])\s+/.test(line)) continue;
    const item = normalizeMeetingActionItem(line);
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= MAX_MEETING_ACTION_ITEMS) break;
  }
  return out;
}

const SWEDISH_MONTHS: Record<string, number> = {
  jan: 1, januari: 1, feb: 2, februari: 2, mar: 3, mars: 3, apr: 4, april: 4,
  maj: 5, jun: 6, juni: 6, jul: 7, juli: 7, aug: 8, augusti: 8,
  sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, nov: 11, november: 11,
  dec: 12, december: 12
};

/** Ord som gör ett datum till en deadline ("senast 15 december", "deadline: 2026-12-15"). */
const DEADLINE_CUE =
  '(?<![a-zåäö])(?:senast|deadline|före|innan|klart?(?:\\s+till)?|färdigt?(?:\\s+till)?|t\\.?\\s?o\\.?\\s?m\\.?|till)';

function validDateKey(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Deadline ur en åtgärdspunkt, som "ÅÅÅÅ-MM-DD" — eller null. Bara ett datum
 * som står direkt efter ett deadline-ord tolkas ("senast 15 december",
 * "deadline: 2026-12-15", "klart till den 3 mars"); ett datum som bara nämns
 * i löptexten gissas aldrig till en deadline. Utan årtal väljs nästa
 * förekomst räknat från `todayKey` (dagens datum som "ÅÅÅÅ-MM-DD").
 */
export function meetingActionDueDate(text: string, todayKey: string): string | null {
  const src = String(text ?? '');
  const iso = new RegExp(`${DEADLINE_CUE}\\s*:?\\s*(?:den\\s+)?(\\d{4})-(\\d{2})-(\\d{2})(?!\\d)`, 'i').exec(src);
  if (iso) return validDateKey(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const named = new RegExp(
    `${DEADLINE_CUE}\\s*:?\\s*(?:den\\s+)?(\\d{1,2})(?::e|:a)?\\s+([a-zåäö]{3,9})\\.?(?:\\s+(\\d{4}))?(?![a-zåäö\\d])`,
    'i'
  ).exec(src);
  if (!named) return null;
  const month = SWEDISH_MONTHS[named[2].toLowerCase()];
  if (!month) return null;
  const day = Number(named[1]);
  if (named[3]) return validDateKey(Number(named[3]), month, day);
  const todayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayKey);
  if (!todayMatch) return null;
  const year = Number(todayMatch[1]);
  const thisYear = validDateKey(year, month, day);
  if (thisYear && thisYear >= todayKey) return thisYear;
  return validDateKey(year + 1, month, day);
}

// ─── Anteckningen på bolagskortet ──────────────────────────────────────────

/** Rubriken som äldre mötesanteckningar bar transkriptet under, i själva texten. */
export const MEETING_NOTE_TRANSCRIPT_HEADING = 'Transkript (AI-transkriberat, Voxtral):';

/**
 * Delar en ÄLDRE mötesanteckning (transkriptet inbakat i texten, före
 * `notes.transcript`) i protokoll och transkript så att transkriptet kan
 * fällas ihop även där. Utan rubriken ⇒ hela texten är anteckningen.
 */
export function splitMeetingNoteBody(body: string): { main: string; transcript: string } {
  const text = String(body ?? '');
  const at = text.indexOf(MEETING_NOTE_TRANSCRIPT_HEADING);
  if (at < 0) return { main: text, transcript: '' };
  const after = text.slice(at + MEETING_NOTE_TRANSCRIPT_HEADING.length);
  // Disclaimer-raden sist hör till anteckningen, inte transkriptet.
  const disclaimerAt = after.lastIndexOf('\n\nGenererat med stöd av AI');
  const transcript = (disclaimerAt >= 0 ? after.slice(0, disclaimerAt) : after).trim();
  const tail = disclaimerAt >= 0 ? after.slice(disclaimerAt).trim() : '';
  const main = [text.slice(0, at).trim(), tail].filter(Boolean).join('\n\n');
  return { main, transcript };
}

/** Sammanlagd textlängd (för tak-kontroller och UI-visning). */
export function meetingTranscriptChars(raw: unknown): number {
  return normalizeMeetingSegments(raw).reduce((sum, s) => sum + s.text.length, 0);
}

/** h:mm:ss (eller m:ss under en timme) för mötestimern. */
export function formatMeetingClock(totalSeconds: number): string {
  const safe =
    Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Är mötet äldre än purge-fönstret? (`referenceIso` = radens `updated`.) */
export function isStaleMeeting(
  referenceIso: string | undefined,
  now: Date = new Date()
): boolean {
  if (!referenceIso) return false;
  const ts = new Date(referenceIso).getTime();
  if (Number.isNaN(ts)) return false;
  return now.getTime() - ts > MEETING_STALE_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Referens på ett assistant-meddelande när agenten förberett mötesläget
 * (verktyget `start_meeting`, § 34). UI:t renderar ett möteskort med en
 * "Starta mötet"-knapp — själva starten (och samtycket) är ALLTID ett
 * mänskligt klick; agenten kan aldrig starta en inspelning själv.
 */
export interface MeetingRequestRef {
  /** Mötestyp (default `startup`). */
  kind?: MeetingKind;
  /** Förifyllt bolag (fuzzy-matchat av agenten) — coachen kan byta. */
  startup_id?: string;
  startup_name?: string;
  /** Förifylld motpart för internt/externt möte (fritext). */
  counterpart?: string;
  /** Förifylld mötestitel. */
  title?: string;
}
