/**
 * Personal (CLAUDE.md § 72) — medarbetarsamtal.
 *
 * REN domänlogik. Innehållet i ett samtal läses bara av medarbetaren och
 * chefen. HR ser att ett samtal är bokat eller genomfört — inte vad som
 * sagts. Ingen AI läser, sammanfattar eller bedömer något här: AI som
 * bedömer medarbetare är högrisk enligt EU AI Act bilaga III p. 4.
 */
import { isDateKey } from './hr-calendar';
import { cleanHrLine, cleanHrText, isHrId, type HrResult } from './hr';

export const HR_REVIEW_STATUSES = ['planned', 'held', 'completed'] as const;
export type HrReviewStatus = (typeof HR_REVIEW_STATUSES)[number];

export const HR_REVIEW_STATUS_LABELS: Record<HrReviewStatus, string> = {
  planned: 'Planerat',
  held: 'Genomfört',
  completed: 'Avslutat'
};

export interface HrReviewQuestion {
  id: string;
  prompt: string;
  hint: string;
}

/** Movexums förslag till frågor — chefen kan ändra dem när samtalet bokas. */
export const DEFAULT_REVIEW_QUESTIONS: readonly HrReviewQuestion[] = [
  { id: 'q1', prompt: 'Hur har det gått sedan förra samtalet?', hint: 'Det du är mest nöjd med och det som varit svårt.' },
  { id: 'q2', prompt: 'Hur fungerar arbetsbelastningen och arbetsmiljön?', hint: 'Tempo, återhämtning, samarbete, lokaler och verktyg.' },
  { id: 'q3', prompt: 'Vad vill du utveckla eller lära dig det kommande året?', hint: 'Kompetens, arbetsuppgifter, ansvar.' },
  { id: 'q4', prompt: 'Vilka mål vill du sätta för nästa period?', hint: 'Dina personliga mål finns under Måluppföljning.' },
  { id: 'q5', prompt: 'Vad behöver du av din chef och av Movexum?', hint: 'Stöd, tydlighet, förutsättningar.' },
  { id: 'q6', prompt: 'Något annat du vill ta upp?', hint: '' }
];

export const HR_REVIEW_MAX_QUESTIONS = 15;
const ANSWER_MAX = 4000;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function normalizeReviewQuestions(raw: unknown): HrReviewQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: HrReviewQuestion[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const prompt = cleanHrLine(e.prompt, 300);
    if (!prompt) continue;
    let id = str(e.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
    if (!id || seen.has(id)) id = `q${out.length + 1}x`;
    seen.add(id);
    out.push({ id, prompt, hint: cleanHrLine(e.hint, 300) });
    if (out.length >= HR_REVIEW_MAX_QUESTIONS) break;
  }
  return out;
}

/** Svar per fråga — okända frågor släpps, text tvättas och kapas. */
export function normalizeReviewAnswers(raw: unknown, questions: readonly HrReviewQuestion[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const q of questions) {
    const text = cleanHrText(r[q.id], ANSWER_MAX);
    if (text) out[q.id] = text;
  }
  return out;
}

export interface HrReview {
  id: string;
  user: string;
  manager: string;
  title: string;
  scheduledOn: string;
  status: HrReviewStatus;
  questions: HrReviewQuestion[];
  employeeAnswers: Record<string, string>;
  employeeShared: boolean;
  managerNotes: string;
  summary: string;
  agreements: string;
  heldAt: string;
  employeeConfirmedAt: string;
  created: string;
}

export function normalizeHrReview(raw: Record<string, unknown>): HrReview {
  const questions = normalizeReviewQuestions(raw.questions);
  const status = str(raw.status);
  const scheduled = str(raw.scheduled_on).slice(0, 10);
  return {
    id: String(raw.id ?? ''),
    user: str(raw.user),
    manager: str(raw.manager),
    title: str(raw.title),
    scheduledOn: isDateKey(scheduled) ? scheduled : '',
    status: (HR_REVIEW_STATUSES as readonly string[]).includes(status) ? (status as HrReviewStatus) : 'planned',
    questions,
    employeeAnswers: normalizeReviewAnswers(raw.employee_answers, questions),
    employeeShared: raw.employee_shared === true,
    managerNotes: str(raw.manager_notes),
    summary: str(raw.summary),
    agreements: str(raw.agreements),
    heldAt: str(raw.held_at),
    employeeConfirmedAt: str(raw.employee_confirmed_at),
    created: str(raw.created)
  };
}

export function validateReviewCreate(
  raw: Record<string, unknown>
): HrResult<{ user: string; title: string; scheduledOn: string; questions: HrReviewQuestion[] }> {
  if (!isHrId(raw.user)) return { ok: false, error: 'Välj medarbetare.' };
  const title = cleanHrLine(raw.title, 160) || 'Medarbetarsamtal';
  const scheduledOn = str(raw.scheduledOn).trim();
  if (scheduledOn && !isDateKey(scheduledOn)) return { ok: false, error: 'Datumet är ogiltigt.' };
  const questions = raw.questions === undefined ? [...DEFAULT_REVIEW_QUESTIONS] : normalizeReviewQuestions(raw.questions);
  if (questions.length === 0) return { ok: false, error: 'Samtalet behöver minst en fråga.' };
  return { ok: true, value: { user: raw.user, title, scheduledOn, questions } };
}

export type ReviewRole = 'employee' | 'manager' | 'none';

export function reviewRole(review: Pick<HrReview, 'user' | 'manager'>, viewerId: string): ReviewRole {
  if (review.user === viewerId) return 'employee';
  if (review.manager === viewerId) return 'manager';
  return 'none';
}

/**
 * Det en part får se. Chefens egna anteckningar når aldrig medarbetaren, och
 * medarbetarens förberedelse når chefen först när den delats.
 */
export function reviewForRole(review: HrReview, role: ReviewRole): HrReview | null {
  if (role === 'none') return null;
  if (role === 'employee') return { ...review, managerNotes: '' };
  return review.employeeShared ? review : { ...review, employeeAnswers: {} };
}

export function validateReviewManagerUpdate(raw: Record<string, unknown>): HrResult<{
  scheduledOn: string;
  managerNotes: string;
  summary: string;
  agreements: string;
  markHeld: boolean;
}> {
  const scheduledOn = str(raw.scheduledOn).trim();
  if (scheduledOn && !isDateKey(scheduledOn)) return { ok: false, error: 'Datumet är ogiltigt.' };
  const summary = cleanHrText(raw.summary, 8000);
  const markHeld = raw.markHeld === true;
  if (markHeld && summary.length < 10) {
    return { ok: false, error: 'Skriv en sammanfattning innan samtalet markeras som genomfört.' };
  }
  return {
    ok: true,
    value: {
      scheduledOn,
      managerNotes: cleanHrText(raw.managerNotes, 8000),
      summary,
      agreements: cleanHrText(raw.agreements, 4000),
      markHeld
    }
  };
}

/** Medarbetaren bekräftar sammanfattningen när samtalet är genomfört. */
export function canConfirmReview(review: Pick<HrReview, 'status' | 'summary'>, role: ReviewRole): boolean {
  return role === 'employee' && review.status === 'held' && review.summary.trim().length > 0;
}

/** Det HR ser: att och när — aldrig innehållet. */
export interface HrReviewOverviewRow {
  user: string;
  lastHeldOn: string;
  nextPlannedOn: string;
  status: HrReviewStatus | 'none';
}

export function reviewOverview(reviews: readonly HrReview[], userIds: readonly string[]): HrReviewOverviewRow[] {
  return userIds.map((user) => {
    const own = reviews.filter((r) => r.user === user);
    const held = own
      .filter((r) => r.status !== 'planned' && r.heldAt)
      .map((r) => r.heldAt.slice(0, 10))
      .sort();
    const planned = own
      .filter((r) => r.status === 'planned')
      .map((r) => r.scheduledOn)
      .filter(Boolean)
      .sort();
    const latest = [...own].sort((a, b) => b.created.localeCompare(a.created))[0];
    return {
      user,
      lastHeldOn: held[held.length - 1] ?? '',
      nextPlannedOn: planned[0] ?? '',
      status: latest ? latest.status : 'none'
    };
  });
}
