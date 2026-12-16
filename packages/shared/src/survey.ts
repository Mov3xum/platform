import { parseStockholmLocalDateTime, stockholmDateKey } from './event-time';
import { EVENT_TYPES, isEventType } from './event-participants';
import type { EventType } from './index';

// Marknadsverktyg → Utvärdering — digitala enkäter (ren, server/React-fri logik).
//
// Enkäter byggs i webbläsaren (frågor som JSON på `surveys.questions`) och
// besvaras anonymt på /u/<public_slug>. All validering och aggregering körs
// server-side utifrån den här modulen, så klienten aldrig är säkerhetsgränsen
// och logiken kan enhetstestas utan PocketBase/Next (samma mönster som
// compass-quiz.ts och de-minimis.ts).

export type SurveyQuestionType =
  | 'rating'
  | 'nps'
  | 'yes_no'
  | 'choice'
  | 'multi_choice'
  | 'short_text'
  | 'long_text'
  | 'scale'
  | 'matrix'
  | 'section';

export const SURVEY_QUESTION_TYPES: SurveyQuestionType[] = [
  'rating',
  'nps',
  'scale',
  'matrix',
  'yes_no',
  'choice',
  'multi_choice',
  'short_text',
  'long_text',
  'section'
];

export const SURVEY_QUESTION_TYPE_LABEL: Record<SurveyQuestionType, string> = {
  rating: 'Betyg 1–5',
  nps: 'Rekommendation 0–10 (NPS)',
  scale: 'Skala med egna ändpunkter',
  matrix: 'Matris (flera påståenden)',
  yes_no: 'Ja / Nej',
  choice: 'Envalsfråga',
  multi_choice: 'Flervalsfråga',
  short_text: 'Kort text',
  long_text: 'Lång text',
  section: 'Avsnitt (ny sida)'
};

/** `staff` = intern enkät till personalen (§ 72). */
export type SurveyKind = 'course' | 'event' | 'program' | 'followup' | 'staff' | 'custom';

export const SURVEY_KINDS: SurveyKind[] = ['course', 'event', 'program', 'followup', 'staff', 'custom'];

export const SURVEY_KIND_LABEL: Record<SurveyKind, string> = {
  course: 'Utbildning / workshop',
  event: 'Event',
  program: 'Inkubatorprogram',
  followup: 'Uppföljning',
  staff: 'Personal',
  custom: 'Egen enkät'
};

// ── Målgrupp (§ 72) ──────────────────────────────────────────────────────────
//
// `external` = deltagare, bolag och andra utanför organisationen (som förut).
// `staff` = intern enkät till personalen. En intern enkät byggs och läses bara
// av ledningen, och resultatet visas först när minst `SURVEY_MIN_GROUP` har
// svarat. Saknat/okänt värde ⇒ `external`, så en instans utan migration
// 1700000239 beter sig som förut.

export type SurveyAudience = 'external' | 'staff';

export const SURVEY_AUDIENCES: SurveyAudience[] = ['external', 'staff'];

export const SURVEY_AUDIENCE_LABEL: Record<SurveyAudience, string> = {
  external: 'Deltagare och bolag',
  staff: 'Personal (internt)'
};

export function normalizeSurveyAudience(v: unknown): SurveyAudience {
  return v === 'staff' ? 'staff' : 'external';
}

/** Roller som bygger enkäter till deltagare och bolag. */
export const SURVEY_MANAGE_ROLES = ['admin', 'incubator_lead', 'coach'] as const;
/** Roller som bygger interna enkäter och läser deras resultat. */
export const STAFF_SURVEY_MANAGE_ROLES = ['admin', 'incubator_lead'] as const;
/** Roller som räknas som personal och får interna enkäter. */
export const STAFF_SURVEY_RECIPIENT_ROLES = ['admin', 'incubator_lead', 'coach', 'mentor'] as const;

/** Får användaren bygga enkäten och läsa resultatet? */
export function canManageSurveyAudience(roles: readonly string[] | undefined, audience: SurveyAudience): boolean {
  const allowed: readonly string[] = audience === 'staff' ? STAFF_SURVEY_MANAGE_ROLES : SURVEY_MANAGE_ROLES;
  return (roles ?? []).some((r) => allowed.includes(r));
}

/** Minsta antal svar innan en intern enkäts resultat visas (k-anonymitet). */
export const SURVEY_MIN_GROUP = 5;

export interface SurveyMatrixRow {
  /** Stabil nyckel — svaret per rad lagras under den. */
  id: string;
  label: string;
}

/** Villkor: frågan visas bara när en tidigare fråga har något av svaren. */
export interface SurveyShowIf {
  question: string;
  values: string[];
}

export interface SurveyQuestion {
  /** Stabil nyckel (slug) — svaren lagras under den. Ändras aldrig efter skapande. */
  id: string;
  type: SurveyQuestionType;
  /** Frågetext. För `section`: avsnittets rubrik. */
  prompt: string;
  required: boolean;
  /** Bara för choice/multi_choice. */
  choices?: string[];
  /** Hjälptext under frågan. För `section`: avsnittets ingress. */
  help?: string;
  /** scale/matrix: högsta värdet (skalan börjar alltid på 1). */
  scale_max?: number;
  /** scale/matrix: text vid skalans lägsta respektive högsta värde. */
  low_label?: string;
  high_label?: string;
  /** matrix: påståendena som bedöms på samma skala. */
  rows?: SurveyMatrixRow[];
  show_if?: SurveyShowIf;
}

/** Matrisens svar: värde per rad-id. */
export type SurveyMatrixAnswer = Record<string, number>;
export type SurveyAnswerValue = string | number | string[] | SurveyMatrixAnswer;
export type SurveyAnswers = Record<string, SurveyAnswerValue>;

export const SURVEY_MAX_QUESTIONS = 60;
export const SURVEY_MAX_CHOICES = 12;
export const SURVEY_MAX_PROMPT = 300;
export const SURVEY_MAX_CHOICE_LEN = 120;
export const SURVEY_MAX_TEXT_ANSWER = 2000;
export const SURVEY_MAX_HELP = 400;
export const SURVEY_MAX_MATRIX_ROWS = 15;
export const SURVEY_MAX_SCALE_LABEL = 40;
/** Tillåtna skalor för `scale` och `matrix`. */
export const SURVEY_SCALE_MAX_OPTIONS = [4, 5, 6, 7, 10] as const;
export const SURVEY_DEFAULT_SCALE_MAX = 5;

/** Frågetyper som kan styra ett villkor (`show_if`). */
const SHOW_IF_CONTROLLERS = new Set<SurveyQuestionType>(['choice', 'multi_choice', 'yes_no']);

export function isSurveyAnswerQuestion(q: Pick<SurveyQuestion, 'type'>): boolean {
  return q.type !== 'section';
}

export function surveyScaleMax(q: Pick<SurveyQuestion, 'type' | 'scale_max'>): number {
  if (q.type === 'rating') return 5;
  if (q.type === 'nps') return 10;
  const n = Number(q.scale_max);
  return (SURVEY_SCALE_MAX_OPTIONS as readonly number[]).includes(n) ? n : SURVEY_DEFAULT_SCALE_MAX;
}

/** Svarsvärden en fråga kan styra ett villkor med (värde + etikett). */
export function surveyShowIfValues(q: SurveyQuestion): { value: string; label: string }[] {
  if (q.type === 'yes_no') return [{ value: 'yes', label: 'Ja' }, { value: 'no', label: 'Nej' }];
  if (q.type === 'choice' || q.type === 'multi_choice') return (q.choices ?? []).map((c) => ({ value: c, label: c }));
  return [];
}

export function canControlSurveyVisibility(q: Pick<SurveyQuestion, 'type'>): boolean {
  return SHOW_IF_CONTROLLERS.has(q.type);
}

function isEmptyAnswer(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

/**
 * Visas frågan med de här svaren? En fråga utan villkor visas alltid. Villkoret
 * pekar alltid på en TIDIGARE fråga; är den obesvarad (eller själv dold)
 * visas frågan inte.
 */
export function isSurveyQuestionVisible(q: SurveyQuestion, answers: SurveyAnswers): boolean {
  if (!q.show_if) return true;
  const v = answers[q.show_if.question];
  if (isEmptyAnswer(v)) return false;
  if (Array.isArray(v)) return v.some((x) => q.show_if!.values.includes(x));
  if (typeof v === 'object') return false;
  return q.show_if.values.includes(String(v));
}

/**
 * Delar frågorna i sidor: varje `section` börjar en ny sida och står först på
 * den. Utan avsnitt blir allt en sida.
 */
export function splitSurveyPages(questions: SurveyQuestion[]): SurveyQuestion[][] {
  const pages: SurveyQuestion[][] = [];
  let cur: SurveyQuestion[] = [];
  for (const q of questions) {
    if (q.type === 'section' && cur.length > 0) {
      pages.push(cur);
      cur = [];
    }
    cur.push(q);
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}

const TYPE_SET = new Set<string>(SURVEY_QUESTION_TYPES);

export function isSurveyKind(v: unknown): v is SurveyKind {
  return typeof v === 'string' && (SURVEY_KINDS as string[]).includes(v);
}

export function slugifySurveyText(input: string, max = 40): string {
  return (input || '')
    .toLowerCase()
    .replace(/å|ä/g, 'a')
    .replace(/ö/g, 'o')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

function cleanLine(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/**
 * Normaliserar en (opålitlig) frågelista från klienten/DB: okända typer och
 * tomma frågor släpps, id:n görs unika, val trimmas och cappas, och ett villkor
 * som inte pekar på en tidigare val-fråga med giltiga värden tas bort. Aldrig
 * throw.
 */
export function normalizeSurveyQuestions(raw: unknown): SurveyQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: SurveyQuestion[] = [];
  const used = new Set<string>();
  // Inskickat id → slutligt id (dedupe kan byta det) — villkor följer med.
  const idMap = new Map<string, string>();
  for (const item of raw) {
    if (out.length >= SURVEY_MAX_QUESTIONS) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const type = typeof r.type === 'string' && TYPE_SET.has(r.type) ? (r.type as SurveyQuestionType) : null;
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim().slice(0, SURVEY_MAX_PROMPT) : '';
    if (!type || !prompt) continue;

    let base = typeof r.id === 'string' ? slugifySurveyText(r.id, 30) : '';
    if (!base) base = slugifySurveyText(prompt, 24) || `fraga-${out.length + 1}`;
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;

    const q: SurveyQuestion = { id, type, prompt, required: type !== 'section' && r.required === true };
    const help = typeof r.help === 'string' ? r.help.trim().slice(0, SURVEY_MAX_HELP) : '';
    if (help) q.help = help;

    if (type === 'choice' || type === 'multi_choice') {
      const seen = new Set<string>();
      const choices: string[] = [];
      if (Array.isArray(r.choices)) {
        for (const c of r.choices) {
          if (typeof c !== 'string') continue;
          const label = c.trim().slice(0, SURVEY_MAX_CHOICE_LEN);
          if (!label || seen.has(label)) continue;
          seen.add(label);
          choices.push(label);
          if (choices.length >= SURVEY_MAX_CHOICES) break;
        }
      }
      // En val-fråga utan minst två alternativ är obesvarbar → släpp den.
      if (choices.length < 2) continue;
      q.choices = choices;
    }
    if (type === 'scale' || type === 'matrix') {
      q.scale_max = surveyScaleMax({ type, scale_max: Number(r.scale_max) });
      const low = cleanLine(r.low_label, SURVEY_MAX_SCALE_LABEL);
      const high = cleanLine(r.high_label, SURVEY_MAX_SCALE_LABEL);
      if (low) q.low_label = low;
      if (high) q.high_label = high;
    }
    if (type === 'matrix') {
      const rows: SurveyMatrixRow[] = [];
      const rowIds = new Set<string>();
      if (Array.isArray(r.rows)) {
        for (const row of r.rows) {
          if (rows.length >= SURVEY_MAX_MATRIX_ROWS) break;
          const rr = typeof row === 'string' ? { label: row } : row && typeof row === 'object' ? (row as Record<string, unknown>) : null;
          if (!rr) continue;
          const label = cleanLine(rr.label, SURVEY_MAX_PROMPT);
          if (!label) continue;
          let rb = typeof rr.id === 'string' ? slugifySurveyText(rr.id, 30) : '';
          if (!rb) rb = slugifySurveyText(label, 24) || `rad-${rows.length + 1}`;
          let rid = rb;
          let k = 2;
          while (rowIds.has(rid)) rid = `${rb}-${k++}`;
          rowIds.add(rid);
          rows.push({ id: rid, label });
        }
      }
      // En matris utan påståenden är obesvarbar → släpp den.
      if (rows.length === 0) continue;
      q.rows = rows;
    }

    // Villkor: bara mot en TIDIGARE val-fråga och bara med värden den har.
    const si = r.show_if && typeof r.show_if === 'object' ? (r.show_if as Record<string, unknown>) : null;
    if (si && typeof si.question === 'string' && type !== 'section') {
      const target = idMap.get(si.question) ?? idMap.get(slugifySurveyText(si.question, 30));
      const controller = target ? out.find((x) => x.id === target) : undefined;
      if (controller && canControlSurveyVisibility(controller)) {
        const allowed = new Set(surveyShowIfValues(controller).map((v) => v.value));
        const values = Array.isArray(si.values)
          ? Array.from(new Set(si.values.filter((v): v is string => typeof v === 'string' && allowed.has(v))))
          : [];
        if (values.length > 0) q.show_if = { question: controller.id, values };
      }
    }

    used.add(id);
    if (typeof r.id === 'string' && r.id) idMap.set(r.id, id);
    idMap.set(id, id);
    out.push(q);
  }
  return out;
}

export type SurveyValidation =
  | { ok: true; answers: SurveyAnswers }
  | { ok: false; error: string };

/**
 * Validerar besökarens svar mot frågelistan och returnerar en RENSAD kopia
 * (bara kända frågor, rätt typ, cappad text). Obligatoriska frågor måste vara
 * besvarade; okända nycklar kastas tyst. En fråga som är dold av sitt villkor
 * (`show_if`) hoppas över — även om den är obligatorisk — och ett inskickat
 * svar på den kastas. En helt tom inlämning avvisas.
 */
export function validateSurveyAnswers(
  questions: SurveyQuestion[],
  raw: unknown
): SurveyValidation {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const answers: SurveyAnswers = {};
  const invalid = (q: SurveyQuestion): SurveyValidation => ({ ok: false, error: `Ogiltigt svar på "${q.prompt}".` });
  const missing = (q: SurveyQuestion): SurveyValidation => ({ ok: false, error: `Frågan "${q.prompt}" är obligatorisk.` });

  for (const q of questions) {
    if (q.type === 'section') continue;
    // Villkoret prövas mot de REDAN rensade svaren (styrfrågan står alltid före).
    if (!isSurveyQuestionVisible(q, answers)) continue;
    const v = input[q.id];
    if (isEmptyAnswer(v)) {
      if (q.required) return missing(q);
      continue;
    }
    switch (q.type) {
      case 'rating':
      case 'nps':
      case 'scale': {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
        const lo = q.type === 'nps' ? 0 : 1;
        const hi = surveyScaleMax(q);
        if (!Number.isInteger(n) || n < lo || n > hi) return invalid(q);
        answers[q.id] = n;
        break;
      }
      case 'matrix': {
        if (typeof v !== 'object' || Array.isArray(v)) return invalid(q);
        const hi = surveyScaleMax(q);
        const src = v as Record<string, unknown>;
        const clean: SurveyMatrixAnswer = {};
        for (const row of q.rows ?? []) {
          const rv = src[row.id];
          if (rv === undefined || rv === null || rv === '') continue;
          const n = typeof rv === 'number' ? rv : typeof rv === 'string' ? Number(rv) : NaN;
          if (!Number.isInteger(n) || n < 1 || n > hi) return invalid(q);
          clean[row.id] = n;
        }
        const answered = Object.keys(clean).length;
        if (q.required && answered < (q.rows ?? []).length) return missing(q);
        if (answered > 0) answers[q.id] = clean;
        break;
      }
      case 'yes_no': {
        if (v !== 'yes' && v !== 'no') return invalid(q);
        answers[q.id] = v;
        break;
      }
      case 'choice': {
        if (typeof v !== 'string' || !q.choices?.includes(v)) return invalid(q);
        answers[q.id] = v;
        break;
      }
      case 'multi_choice': {
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !q.choices?.includes(x))) return invalid(q);
        answers[q.id] = Array.from(new Set(v as string[]));
        break;
      }
      case 'short_text':
      case 'long_text': {
        if (typeof v !== 'string') return invalid(q);
        const t = v.trim().slice(0, q.type === 'short_text' ? 200 : SURVEY_MAX_TEXT_ANSWER);
        if (!t) {
          if (q.required) return missing(q);
          break;
        }
        answers[q.id] = t;
        break;
      }
    }
  }

  if (Object.keys(answers).length === 0) {
    return { ok: false, error: 'Besvara minst en fråga innan du skickar in.' };
  }
  return { ok: true, answers };
}

// ── Aggregering ───────────────────────────────────────────────────────────────

export interface NpsResult {
  /** Promoters − detractors, i procentenheter (−100…100). null = inga svar. */
  score: number | null;
  promoters: number;
  passives: number;
  detractors: number;
  total: number;
}

export function computeNps(values: number[]): NpsResult {
  const total = values.length;
  if (total === 0) return { score: null, promoters: 0, passives: 0, detractors: 0, total: 0 };
  let promoters = 0;
  let detractors = 0;
  for (const v of values) {
    if (v >= 9) promoters++;
    else if (v <= 6) detractors++;
  }
  const passives = total - promoters - detractors;
  const score = Math.round(((promoters - detractors) / total) * 100);
  return { score, promoters, passives, detractors, total };
}

export interface SurveyMatrixRowStats {
  id: string;
  label: string;
  answered: number;
  average?: number;
  distribution: { label: string; count: number }[];
}

export interface SurveyQuestionStats {
  id: string;
  type: SurveyQuestionType;
  prompt: string;
  /** Antal som besvarat just den här frågan. */
  answered: number;
  /** rating/nps/scale: medelvärde. matrix: medel över alla rader. */
  average?: number;
  /** Skalans högsta värde (rating 5, nps 10, scale/matrix enligt frågan). */
  scaleMax?: number;
  /** rating: 1–5, nps: 0–10, scale: 1–max, choice/yes_no/multi_choice: per alternativ. */
  distribution?: { label: string; count: number }[];
  nps?: NpsResult;
  /** matrix: statistik per påstående. */
  rows?: SurveyMatrixRowStats[];
  /** Fritext: svaren (ordning från indata, eller sorterade när `sortTexts`). */
  texts?: string[];
}

export interface SurveySummary {
  responses: number;
  questions: SurveyQuestionStats[];
}

const TEXT_SAMPLE_LIMIT = 50;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mean(nums: number[]): number | undefined {
  return nums.length ? round1(nums.reduce((a, b) => a + b, 0) / nums.length) : undefined;
}

function numberDistribution(nums: number[], lo: number, hi: number): { label: string; count: number }[] {
  const out: { label: string; count: number }[] = [];
  for (let i = lo; i <= hi; i++) out.push({ label: String(i), count: nums.filter((n) => n === i).length });
  return out;
}

/**
 * Aggregerar svar (redan validerade vid inskick) till statistik per fråga.
 * Avsnitt (`section`) ingår inte. `sortTexts` sorterar fritextsvaren i
 * bokstavsordning i stället för i den ordning de kom in — används för interna
 * enkäter så att ordningen inte visar vem som svarade när (§ 72).
 */
export function aggregateSurvey(
  questions: SurveyQuestion[],
  responses: SurveyAnswers[],
  opts: { sortTexts?: boolean } = {}
): SurveySummary {
  const stats: SurveyQuestionStats[] = questions.filter(isSurveyAnswerQuestion).map((q) => {
    const vals = responses.map((r) => r[q.id]).filter((v) => !isEmptyAnswer(v));
    const base = { id: q.id, type: q.type, prompt: q.prompt, answered: vals.length };

    if (q.type === 'rating' || q.type === 'nps' || q.type === 'scale') {
      const nums = vals.filter((v): v is number => typeof v === 'number');
      const lo = q.type === 'nps' ? 0 : 1;
      const hi = surveyScaleMax(q);
      return {
        ...base,
        answered: nums.length,
        average: mean(nums),
        scaleMax: hi,
        distribution: numberDistribution(nums, lo, hi),
        nps: q.type === 'nps' ? computeNps(nums) : undefined
      };
    }
    if (q.type === 'matrix') {
      const hi = surveyScaleMax(q);
      const objs = vals.filter((v): v is SurveyMatrixAnswer => typeof v === 'object' && !Array.isArray(v));
      const all: number[] = [];
      const rows: SurveyMatrixRowStats[] = (q.rows ?? []).map((row) => {
        const nums = objs.map((o) => o[row.id]).filter((n): n is number => typeof n === 'number');
        all.push(...nums);
        return { id: row.id, label: row.label, answered: nums.length, average: mean(nums), distribution: numberDistribution(nums, 1, hi) };
      });
      return { ...base, answered: objs.length, average: mean(all), scaleMax: hi, rows };
    }
    if (q.type === 'yes_no') {
      return {
        ...base,
        distribution: [
          { label: 'Ja', count: vals.filter((v) => v === 'yes').length },
          { label: 'Nej', count: vals.filter((v) => v === 'no').length }
        ]
      };
    }
    if (q.type === 'choice' || q.type === 'multi_choice') {
      const flat = vals.flatMap((v) => (Array.isArray(v) ? v : [String(v)]));
      return {
        ...base,
        distribution: (q.choices ?? []).map((c) => ({
          label: c,
          count: flat.filter((x) => x === c).length
        }))
      };
    }
    let texts = vals.filter((v): v is string => typeof v === 'string');
    if (opts.sortTexts) texts = [...texts].sort((x, y) => x.localeCompare(y, 'sv'));
    return { ...base, texts: texts.slice(0, TEXT_SAMPLE_LIMIT) };
  });
  return { responses: responses.length, questions: stats };
}

// ── Urval i resultatet (§ 72) ────────────────────────────────────────────────
//
// Resultatet kan avgränsas på period, kanal och på svaret på en val-fråga
// ("visa bara de som svarade Ja på …"). Ren logik: laddaren hämtar raderna,
// de här funktionerna väljer och avgör om urvalet får visas.

export interface SurveyResponseRow {
  answers: SurveyAnswers;
  channel?: string;
  /** ISO-tid då svaret kom in. */
  created?: string;
}

export interface SurveyResultFilter {
  /** ISO-datum (YYYY-MM-DD), inklusive. */
  from?: string;
  /** ISO-datum (YYYY-MM-DD), inklusive. */
  to?: string;
  channel?: string;
  /** Bara svar där frågan `question` har värdet `value`. */
  segment?: { question: string; value: string };
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Tolkar filtret ur query-parametrar. Okända/ogiltiga värden släpps. */
export function parseSurveyResultFilter(
  questions: SurveyQuestion[],
  raw: { fran?: unknown; till?: unknown; kanal?: unknown; fraga?: unknown; svar?: unknown }
): SurveyResultFilter {
  const f: SurveyResultFilter = {};
  if (typeof raw.fran === 'string' && DATE_KEY_RE.test(raw.fran)) f.from = raw.fran;
  if (typeof raw.till === 'string' && DATE_KEY_RE.test(raw.till)) f.to = raw.till;
  if (typeof raw.kanal === 'string' && /^[a-zA-Z0-9_.\-]{1,80}$/.test(raw.kanal)) f.channel = raw.kanal;
  if (typeof raw.fraga === 'string' && typeof raw.svar === 'string') {
    const q = questions.find((x) => x.id === raw.fraga);
    if (q && surveyShowIfValues(q).some((v) => v.value === raw.svar)) {
      f.segment = { question: q.id, value: raw.svar };
    }
  }
  return f;
}

export function isSurveyResultFilterActive(f: SurveyResultFilter): boolean {
  return Boolean(f.from || f.to || f.channel || f.segment);
}

export function filterSurveyResponses<T extends SurveyResponseRow>(rows: readonly T[], f: SurveyResultFilter): T[] {
  return rows.filter((r) => {
    const day = (r.created || '').slice(0, 10);
    if (f.from && (!day || day < f.from)) return false;
    if (f.to && (!day || day > f.to)) return false;
    if (f.channel && (r.channel || '') !== f.channel) return false;
    if (f.segment) {
      const v = r.answers[f.segment.question];
      if (Array.isArray(v)) return v.includes(f.segment.value);
      return typeof v === 'string' && v === f.segment.value;
    }
    return true;
  });
}

/** Frågor som resultatet kan delas upp på, med sina svarsvärden. */
export function surveySegmentQuestions(questions: SurveyQuestion[]): { id: string; prompt: string; values: { value: string; label: string }[] }[] {
  return questions
    .filter(canControlSurveyVisibility)
    .map((q) => ({ id: q.id, prompt: q.prompt, values: surveyShowIfValues(q) }));
}

export type SurveyAnonymityGate = { ok: true } | { ok: false; reason: string };

/**
 * Får resultatet visas? Enkäter till deltagare och bolag visas alltid. En
 * intern enkät visas först vid `SURVEY_MIN_GROUP` svar, och ett urval visas
 * bara när både urvalet och resten är minst så stora (annars går en enskilds
 * svar att räkna fram som skillnaden mellan två vyer).
 */
export function surveyAnonymityGate(
  audience: SurveyAudience,
  total: number,
  selected: number,
  filtered: boolean
): SurveyAnonymityGate {
  if (audience !== 'staff') return { ok: true };
  if (total < SURVEY_MIN_GROUP) {
    return {
      ok: false,
      reason: `Resultatet visas när minst ${SURVEY_MIN_GROUP} har svarat. Hittills ${total} svar.`
    };
  }
  if (!filtered) return { ok: true };
  const rest = total - selected;
  if (selected < SURVEY_MIN_GROUP || (rest > 0 && rest < SURVEY_MIN_GROUP)) {
    return {
      ok: false,
      reason: `Urvalet kan inte visas: både urvalet och resten måste vara minst ${SURVEY_MIN_GROUP} svar, annars går enskilda svar att räkna fram.`
    };
  }
  return { ok: true };
}

/** Samlade nyckeltal överst i resultatet. */
export interface SurveyHeadline {
  /** Helhetsbetyget (frågan `helhet`, annars första betygsfrågan). */
  overall: { average: number; scaleMax: number; prompt: string } | null;
  nps: { score: number; prompt: string } | null;
  /** Medel över alla matris- och skalfrågor, omräknat till 0–100. */
  index: number | null;
}

export function surveyHeadline(summary: SurveySummary): SurveyHeadline {
  const rated = summary.questions.filter((q) => q.type === 'rating' && q.average !== undefined);
  const overallQ = rated.find((q) => q.id === 'helhet') ?? rated[0];
  const npsQ = summary.questions.find((q) => q.nps && q.nps.score !== null);
  const parts = summary.questions.filter(
    (q) => (q.type === 'matrix' || q.type === 'scale') && q.average !== undefined && (q.scaleMax ?? 0) > 1
  );
  const index = parts.length
    ? Math.round((parts.reduce((a, q) => a + ((q.average! - 1) / (q.scaleMax! - 1)) * 100, 0) / parts.length))
    : null;
  return {
    overall: overallQ ? { average: overallQ.average!, scaleMax: overallQ.scaleMax ?? 5, prompt: overallQ.prompt } : null,
    nps: npsQ ? { score: npsQ.nps!.score!, prompt: npsQ.prompt } : null,
    index
  };
}

// ── Mallar ────────────────────────────────────────────────────────────────────

export interface SurveyTemplate {
  kind: SurveyKind;
  label: string;
  description: string;
  welcome_title: string;
  welcome_body: string;
  thank_you_message: string;
  questions: SurveyQuestion[];
}

const q = (
  id: string,
  type: SurveyQuestionType,
  prompt: string,
  required = false,
  choices?: string[]
): SurveyQuestion => ({ id, type, prompt, required, ...(choices ? { choices } : {}) });

export const SURVEY_TEMPLATES: Record<SurveyKind, SurveyTemplate> = {
  course: {
    kind: 'course',
    label: SURVEY_KIND_LABEL.course,
    description: 'Snabb utvärdering efter en workshop eller utbildning.',
    welcome_title: 'Hur var det?',
    welcome_body: 'Det tar två minuter och är helt anonymt. Dina svar hjälper oss göra nästa tillfälle bättre.',
    thank_you_message: 'Tack för din feedback!',
    questions: [
      q('helhet', 'rating', 'Helhetsbetyg', true),
      q('nytta', 'rating', 'Hur användbart var innehållet för dig?', true),
      q('tempo', 'choice', 'Hur upplevde du tempot?', false, ['För långsamt', 'Lagom', 'För snabbt']),
      q('rekommendera', 'nps', 'Hur sannolikt är det att du rekommenderar detta till en kollega?', true),
      q('bra', 'long_text', 'Vad var bäst?'),
      q('battre', 'long_text', 'Vad kan vi göra bättre?')
    ]
  },
  event: {
    kind: 'event',
    label: SURVEY_KIND_LABEL.event,
    description: 'Utvärdera ett event, en frukostträff eller ett nätverksmöte.',
    welcome_title: 'Tack för att du kom!',
    welcome_body: 'Berätta vad du tyckte — anonymt och på två minuter.',
    thank_you_message: 'Tack! Vi ses nästa gång.',
    questions: [
      q('helhet', 'rating', 'Helhetsbetyg för eventet', true),
      q('program', 'rating', 'Programmet / innehållet'),
      q('natverk', 'rating', 'Möjligheten att nätverka'),
      q('rekommendera', 'nps', 'Hur sannolikt är det att du rekommenderar våra event?', true),
      q('amnen', 'long_text', 'Vilka ämnen vill du se på framtida event?')
    ]
  },
  program: {
    kind: 'program',
    label: SURVEY_KIND_LABEL.program,
    description: 'Utvärdera tiden i inkubatorn — stöd, coachning och nätverk.',
    welcome_title: 'Hur har det varit i inkubatorn?',
    welcome_body: 'Din ärliga åsikt är guld värd. Svaren är anonyma och analyseras samlat.',
    thank_you_message: 'Tack — vi använder dina svar för att utveckla programmet.',
    questions: [
      q('rekommendera', 'nps', 'Hur sannolikt är det att du rekommenderar Movexum till en annan grundare?', true),
      q('coachning', 'rating', 'Kvaliteten på coachningen'),
      q('natverk', 'rating', 'Tillgång till nätverk och kontakter'),
      q('kapital', 'rating', 'Stöd kring finansiering'),
      q('mest', 'multi_choice', 'Vad har gett mest värde?', false, [
        'Coachning',
        'Workshops',
        'Nätverk',
        'Finansieringsstöd',
        'Kontorsplats och miljö'
      ]),
      q('saknas', 'long_text', 'Vad saknar du i programmet?'),
      q('kontakt', 'yes_no', 'Får vi höra av oss för en fördjupande intervju?')
    ]
  },
  followup: {
    kind: 'followup',
    label: SURVEY_KIND_LABEL.followup,
    description: 'Uppföljning av alumni och bolag — effekt över tid.',
    welcome_title: 'Hur har det gått sedan sist?',
    welcome_body: 'Hjälp oss följa upp effekten av inkubatorn. Det tar ett par minuter.',
    thank_you_message: 'Tack! Det hjälper oss visa effekten av vårt arbete.',
    questions: [
      q('lever', 'yes_no', 'Är bolaget fortfarande aktivt?', true),
      q('anstallda', 'choice', 'Antal anställda idag', false, ['0–1', '2–5', '6–10', '11–25', '26 eller fler']),
      q('finansiering', 'yes_no', 'Har bolaget tagit in externt kapital sedan inkubatorn?'),
      q('nytta', 'rating', 'Hur mycket bidrog inkubatorn till er utveckling?', true),
      q('behov', 'multi_choice', 'Vilket stöd behöver ni nu?', false, [
        'Finansiering',
        'Kunder och försäljning',
        'Rekrytering',
        'Internationalisering',
        'Juridik och IP'
      ]),
      q('fritt', 'long_text', 'Något du vill dela med oss?')
    ]
  },
  staff: {
    kind: 'staff',
    label: SURVEY_KIND_LABEL.staff,
    description: 'Kort intern enkät till personalen — helhetsbetyg, vad som fungerar och vad som kan bli bättre.',
    welcome_title: 'Hur har du det på jobbet?',
    welcome_body: 'Tre frågor, helt anonymt. Resultatet visas först när minst fem har svarat.',
    thank_you_message: 'Tack — dina svar hjälper oss bli en bättre arbetsplats.',
    questions: [
      q('helhet', 'rating', 'Hur trivs du på jobbet just nu?', true),
      q('bra', 'long_text', 'Vad fungerar bra?'),
      q('battre', 'long_text', 'Vad skulle göra störst skillnad om vi ändrade det?')
    ]
  },
  custom: {
    kind: 'custom',
    label: SURVEY_KIND_LABEL.custom,
    description: 'Börja med en tom enkät och bygg frågorna själv.',
    welcome_title: 'Vi vill höra vad du tycker',
    welcome_body: '',
    thank_you_message: 'Tack för dina svar!',
    questions: [q('helhet', 'rating', 'Helhetsbetyg', true)]
  }
};

// ── Uppföljning av något (koppling till källa) ────────────────────────────────
//
// En enkät kan skapas "från" en aktivitet i årshjulet (kampanj), ett event, en
// workshop, ett uppdrag, ett bolag eller en Startupkompass-modul. Kopplingen är
// polymorf och lagras som (link_kind, link_id, link_label) på `surveys` — inga
// relationer, så en raderad källa bryter aldrig enkäten (etiketten lever kvar).

export type SurveyLinkKind =
  | 'annual_wheel'
  | 'event'
  | 'workshop'
  | 'mission'
  | 'startup'
  | 'compass_module';

export const SURVEY_LINK_KINDS: SurveyLinkKind[] = [
  'annual_wheel',
  'event',
  'workshop',
  'mission',
  'startup',
  'compass_module'
];

export const SURVEY_LINK_KIND_LABEL: Record<SurveyLinkKind, string> = {
  annual_wheel: 'Aktivitet i årshjulet',
  event: 'Event',
  workshop: 'Workshop',
  mission: 'Uppdrag',
  startup: 'Bolag',
  compass_module: 'Startupkompass-modul'
};

/** Mallen som passar bäst som utgångspunkt för en uppföljning av källan. */
export const SURVEY_LINK_DEFAULT_KIND: Record<SurveyLinkKind, SurveyKind> = {
  annual_wheel: 'custom',
  event: 'event',
  workshop: 'course',
  mission: 'followup',
  startup: 'followup',
  compass_module: 'custom'
};

export interface SurveyLinkRef {
  kind: SurveyLinkKind;
  id: string;
}

export function isSurveyLinkKind(v: unknown): v is SurveyLinkKind {
  return typeof v === 'string' && (SURVEY_LINK_KINDS as string[]).includes(v);
}

const LINK_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Tolkar `?for=<kind>:<id>` — bara kända typer och ofarliga id:n. */
export function parseSurveyLinkRef(raw: unknown): SurveyLinkRef | null {
  if (typeof raw !== 'string') return null;
  const i = raw.indexOf(':');
  if (i <= 0) return null;
  const kind = raw.slice(0, i);
  const id = raw.slice(i + 1);
  if (!isSurveyLinkKind(kind) || !LINK_ID_RE.test(id)) return null;
  return { kind, id };
}

export function surveyLinkRefParam(ref: SurveyLinkRef): string {
  return `${ref.kind}:${ref.id}`;
}

/** Intern länk tillbaka till källan. `slug` behövs bara för kompassmoduler. */
export function surveyLinkHref(ref: SurveyLinkRef, slug?: string): string {
  switch (ref.kind) {
    case 'annual_wheel':
      return `/arshjul?item=${encodeURIComponent(ref.id)}`;
    case 'event':
      return `/inflode/events/${encodeURIComponent(ref.id)}`;
    case 'workshop':
      return `/education/workshops/${encodeURIComponent(ref.id)}`;
    case 'mission':
      return `/uppdrag/${encodeURIComponent(ref.id)}`;
    case 'startup':
      return `/startups/${encodeURIComponent(ref.id)}`;
    case 'compass_module':
      return slug
        ? `/startupkompassen/admin/modules/${encodeURIComponent(slug)}`
        : '/startupkompassen/admin/modules';
  }
}

// ── Utskick till deltagare (§ 39.5) ──────────────────────────────────────────

/** Hårt tak per utskick (robusthet + skydd mot massutskick av misstag). */
export const SURVEY_MAX_RECIPIENTS = 500;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Plockar ut giltiga, dedupliserade e-postadresser ur en lista deltagare.
 * Adresserna används TRANSIENT för själva utskicket och lagras aldrig på
 * enkäten (GDPR § 5) — bara antalet.
 */
export function collectSurveyRecipients(
  rows: ReadonlyArray<{ email?: string | null }>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    const raw = (r.email || '').trim().toLowerCase();
    if (!raw || raw.length > 254 || !EMAIL_RE.test(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= SURVEY_MAX_RECIPIENTS) break;
  }
  return out;
}

/**
 * Standardtid för automatiskt utskick: kl. 09:00 svensk tid dagen efter att
 * eventet slutade (annars dagen efter starten). Returnerar null om eventet
 * saknar datum. Svenska dygnsgränser (§ 38) — aldrig serverns UTC.
 */
export function defaultSurveySendAt(event: {
  starts_at?: string | null;
  ends_at?: string | null;
}): Date | null {
  const endIso = event.ends_at || event.starts_at;
  if (!endIso) return null;
  const end = new Date(endIso);
  if (Number.isNaN(end.getTime())) return null;
  const key = stockholmDateKey(end); // YYYY-MM-DD i svensk tid
  const [y, m, d] = key.split('-').map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1));
  const nextKey = nextDay.toISOString().slice(0, 10);
  return parseStockholmLocalDateTime(`${nextKey}T09:00`);
}

// ─── Egna mallar (§ 53.3) ────────────────────────────────────────────────────
//
// En mall är en vanlig `surveys`-rad med `is_template = true`: den byggs i
// samma byggare, kan aldrig publiceras eller skickas, och anger vilka
// eventtyper den är standard för (`template_for`). Saknar tenanten egen mall
// för en eventtyp gäller Movexums standardmall (survey-starters.ts).

export interface SurveyTemplateCandidate {
  id: string;
  name: string;
  template_for: readonly string[];
}

/** Normaliserar `template_for` till kända eventtyper (dedupe, ordning som `EVENT_TYPES`). */
export function normalizeSurveyTemplateTargets(raw: unknown): EventType[] {
  const values = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
  const set = new Set(values.filter(isEventType));
  return EVENT_TYPES.filter((t) => set.has(t));
}

/**
 * Tenantens standardmall för en eventtyp: den första (i namnordning) som
 * anger typen i `template_for`. Null ⇒ ingen egen mall — då gäller Movexums
 * standardmall för typen (`defaultEvaluationTemplateRef`, survey-starters.ts).
 */
export function pickSurveyTemplateForEventType(
  templates: ReadonlyArray<SurveyTemplateCandidate>,
  type: unknown
): string | null {
  if (!isEventType(type)) return null;
  const match = [...templates]
    .filter((t) => t.template_for.includes(type))
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  return match[0]?.id ?? null;
}

// ── Publicering och utskick (§ 47.7) ────────────────────────────────────────

/**
 * En kontrollpunkt före publicering. `blocking` = enkäten kan inte publiceras
 * förrän punkten är uppfylld; övriga är varningar som visas men inte stoppar.
 */
export interface SurveyPublishCheck {
  key: 'questions' | 'incomplete' | 'template' | 'title' | 'anonymous';
  ok: boolean;
  blocking: boolean;
  label: string;
}

export interface SurveyPublishInput {
  /** Frågorna som de skulle sparas — även ofullständiga (som normaliseringen tar bort). */
  questions: readonly { prompt?: string; type?: string; choices?: readonly string[]; rows?: readonly unknown[] }[];
  isTemplate: boolean;
  welcomeTitle: string;
}

function questionComplete(q: SurveyPublishInput['questions'][number]): boolean {
  if (!String(q.prompt ?? '').trim()) return false;
  if (q.type === 'choice' || q.type === 'multi_choice') {
    return (q.choices ?? []).filter((c) => String(c).trim()).length >= 2;
  }
  if (q.type === 'matrix') return (q.rows ?? []).length >= 1;
  return true;
}

/** Kontrollpunkterna i rutan "Publicera enkäten". Ren — delas av byggaren och testerna. */
export function surveyPublishChecklist(input: SurveyPublishInput): SurveyPublishCheck[] {
  const complete = input.questions.filter(questionComplete).length;
  const incomplete = input.questions.length - complete;
  return [
    {
      key: 'template',
      ok: !input.isTemplate,
      blocking: true,
      label: input.isTemplate ? 'Det här är en mall — mallar publiceras aldrig.' : 'Det är en enkät, inte en mall.'
    },
    {
      key: 'questions',
      ok: complete > 0,
      blocking: true,
      label: complete > 0 ? `${complete} ${complete === 1 ? 'fråga' : 'frågor'} med text.` : 'Enkäten har ingen fråga med text.'
    },
    {
      key: 'incomplete',
      ok: incomplete === 0,
      blocking: false,
      label:
        incomplete === 0
          ? 'Inga ofullständiga frågor.'
          : `${incomplete} ofullständig${incomplete === 1 ? ' fråga' : 'a frågor'} (saknar text eller två alternativ) tas bort.`
    },
    {
      key: 'title',
      ok: Boolean(input.welcomeTitle.trim()),
      blocking: false,
      label: input.welcomeTitle.trim()
        ? 'Rubriken som respondenten ser är ifylld.'
        : 'Ingen rubrik för respondenten — det interna namnet visas i stället.'
    },
    {
      key: 'anonymous',
      ok: true,
      blocking: false,
      label: 'Svaren är anonyma: inga namn, e-postadresser eller IP-adresser sparas.'
    }
  ];
}

export function surveyPublishBlocked(checks: readonly SurveyPublishCheck[]): boolean {
  return checks.some((c) => c.blocking && !c.ok);
}

/**
 * Varför en länk till enkäten inte får skickas ut (null = den fungerar).
 * Ett mejl med en länk som svarar "finns inte" ska aldrig gå iväg.
 */
export function surveyLinkProblem(survey: {
  is_active: boolean;
  is_template: boolean;
  questionCount: number;
  public_slug: string;
}): string | null {
  if (survey.is_template) return 'Den kopplade enkäten är en mall och tar inte emot svar.';
  if (!survey.public_slug) return 'Den kopplade enkäten saknar publik länk.';
  if (!survey.is_active) return 'Den kopplade enkäten är inte publicerad — publicera den först, annars får mottagarna en länk som inte fungerar.';
  if (survey.questionCount === 0) return 'Den kopplade enkäten har inga frågor.';
  return null;
}
