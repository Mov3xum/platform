/**
 * Personal (CLAUDE.md § 72) — personalregister, ledighet och friskvård.
 *
 * REN domänlogik: vokabulär, behörighetsregler, validering och saldon. Delas
 * av sidorna, route-handlern och lagret (`apps/web/src/lib/hr/*.server.ts`),
 * som är ENDA läs- och skrivvägen — kollektionernas alla API-regler är null.
 *
 * Tre saker som plattformen medvetet inte gör:
 *  - räknar inte lön, semesterlön eller intjänande (bara dagar och kronor),
 *  - lagrar inga personnummer, diagnoser eller läkarintyg,
 *  - låter ingen AI läsa eller bedöma något här.
 */
import type { Role } from './index';
import {
  addDaysToKey,
  countWorkdays,
  dateKeyRangesOverlap,
  dayDiff,
  HR_MAX_RANGE_DAYS,
  isDateKey
} from './hr-calendar';

// ─── Roller och åtkomst ──────────────────────────────────────────────────

/** Movexum-personal — de enda som har modulen. */
export const HR_STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];
/** Ledningen utser HR-ansvariga och sätter grundinställningarna — ser inga personuppgifter i kraft av rollen. */
export const HR_LEAD_ROLES: Role[] = ['admin', 'incubator_lead'];

export function canUseHr(roles: readonly Role[] | null | undefined): boolean {
  return (roles ?? []).some((r) => HR_STAFF_ROLES.includes(r));
}

export function isHrLead(roles: readonly Role[] | null | undefined): boolean {
  return (roles ?? []).some((r) => HR_LEAD_ROLES.includes(r));
}

const ID_RE = /^[a-zA-Z0-9_-]{8,40}$/;
export function isHrId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function idList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (isHrId(v) && !out.includes(v)) out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

// ─── Text ────────────────────────────────────────────────────────────────

const PERSONNUMMER_RE = /\b\d{6,8}[-+]?\d{4}\b/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Trimmar, tar bort styrtecken, maskar personnummer och kapar. */
export function cleanHrText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(CONTROL_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(PERSONNUMMER_RE, '[borttaget]')
    .trim()
    .slice(0, max);
}

/** En rad: radbrytningar blir mellanslag. */
export function cleanHrLine(value: unknown, max: number): string {
  return cleanHrText(value, max * 2).replace(/\s+/g, ' ').slice(0, max).trim();
}

export function formatHrDays(days: number): string {
  const n = Math.round(days * 2) / 2;
  const text = Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ',');
  return `${text} ${n === 1 ? 'dag' : 'dagar'}`;
}

export function formatHrSek(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Math.trunc(Math.abs(rounded));
  const ore = Math.round((Math.abs(rounded) - whole) * 100);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const sign = rounded < 0 ? '−' : '';
  return `${sign}${grouped}${ore ? ',' + String(ore).padStart(2, '0') : ''} kr`;
}

// ─── Inställningar ───────────────────────────────────────────────────────

/** Semesterlagen 4 §: minst 25 semesterdagar per semesterår. */
export const HR_LEGAL_MIN_VACATION_DAYS = 25;
/** Skatteverket: friskvårdsbidrag upp till detta belopp per år är skattefritt. */
export const WELLNESS_TAX_FREE_LIMIT_SEK = 5000;
export const HR_MAX_MANAGERS = 10;

export type VacationYearStart = 1 | 4;

export interface HrSettings {
  /** Användare som ser och hanterar all personaldata. */
  hrManagers: string[];
  /** Semesterdagar per år när inget annat angetts på personen. */
  vacationDaysDefault: number;
  /** 1 = kalenderår, 4 = 1 april–31 mars (semesterlagens huvudregel). */
  vacationYearStartMonth: VacationYearStart;
  /** Friskvårdsbidrag per person och kalenderår. 0 = inte bestämt. */
  wellnessAmountSek: number;
  /** Arbetsgivarens regler för friskvård — visas för medarbetaren. */
  wellnessInfo: string;
  /** Vart löneunderlaget ska (fri text, visas i exporten). */
  payrollSystem: string;
}

export const HR_DEFAULT_SETTINGS: HrSettings = {
  hrManagers: [],
  vacationDaysDefault: HR_LEGAL_MIN_VACATION_DAYS,
  vacationYearStartMonth: 1,
  wellnessAmountSek: 0,
  wellnessInfo: '',
  payrollSystem: ''
};

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim().replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Läser en sparad inställningsrad. Saknade eller trasiga värden får standard. */
export function normalizeHrSettings(raw: Record<string, unknown> | null | undefined): HrSettings {
  if (!raw) return { ...HR_DEFAULT_SETTINGS };
  const days = num(raw.vacation_days_default);
  const month = num(raw.vacation_year_start_month);
  const wellness = num(raw.wellness_amount_sek);
  return {
    hrManagers: idList(raw.hr_managers, HR_MAX_MANAGERS),
    vacationDaysDefault: days !== null && days > 0 && days <= 60 ? days : HR_LEGAL_MIN_VACATION_DAYS,
    vacationYearStartMonth: month === 4 ? 4 : 1,
    wellnessAmountSek: wellness !== null && wellness > 0 && wellness <= 50000 ? wellness : 0,
    wellnessInfo: cleanHrText(raw.wellness_info, 2000),
    payrollSystem: cleanHrLine(raw.payroll_system, 120)
  };
}

export type HrResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function validateHrSettingsInput(raw: Record<string, unknown>): HrResult<HrSettings> {
  const days = num(raw.vacationDaysDefault);
  if (days === null || days < HR_LEGAL_MIN_VACATION_DAYS || days > 60 || !Number.isInteger(days)) {
    return {
      ok: false,
      error: `Semesterdagar per år ska vara ett heltal mellan ${HR_LEGAL_MIN_VACATION_DAYS} (lagens minimum) och 60.`
    };
  }
  const month = num(raw.vacationYearStartMonth);
  if (month !== 1 && month !== 4) return { ok: false, error: 'Välj när semesteråret börjar.' };
  const wellnessRaw = raw.wellnessAmountSek === '' || raw.wellnessAmountSek == null ? 0 : num(raw.wellnessAmountSek);
  if (wellnessRaw === null || wellnessRaw < 0 || wellnessRaw > 50000) {
    return { ok: false, error: 'Friskvårdsbidraget ska vara mellan 0 och 50 000 kr.' };
  }
  const managers = idList(raw.hrManagers, HR_MAX_MANAGERS);
  if (Array.isArray(raw.hrManagers) && raw.hrManagers.length > HR_MAX_MANAGERS) {
    return { ok: false, error: `Högst ${HR_MAX_MANAGERS} HR-ansvariga.` };
  }
  return {
    ok: true,
    value: {
      hrManagers: managers,
      vacationDaysDefault: days,
      vacationYearStartMonth: month,
      wellnessAmountSek: Math.round(wellnessRaw),
      wellnessInfo: cleanHrText(raw.wellnessInfo, 2000),
      payrollSystem: cleanHrLine(raw.payrollSystem, 120)
    }
  };
}

export function isHrManager(settings: HrSettings, userId: string): boolean {
  return settings.hrManagers.includes(userId);
}

// ─── Personalregistret ───────────────────────────────────────────────────

export const EMPLOYMENT_TYPES = ['tillsvidare', 'provanstallning', 'visstid', 'timanstalld', 'konsult'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  tillsvidare: 'Tillsvidare',
  provanstallning: 'Provanställning',
  visstid: 'Visstid',
  timanstalld: 'Timanställd',
  konsult: 'Konsult'
};

export function isEmploymentType(value: unknown): value is EmploymentType {
  return typeof value === 'string' && (EMPLOYMENT_TYPES as readonly string[]).includes(value);
}

/** Konsulter är inte anställda: ingen semester och ingen friskvård här. */
export function hasEmployeeBenefits(type: EmploymentType): boolean {
  return type !== 'konsult';
}

export interface VacationYearEntry {
  /** Tilldelade dagar för året — utelämnad ⇒ personens/organisationens standard. */
  entitled?: number;
  /** Sparade dagar vid årets början — utelämnad ⇒ inte angivet. */
  saved?: number;
}

export interface EmployeeRecord {
  id: string;
  user: string;
  employmentType: EmploymentType;
  startDate: string;
  endDate: string;
  /** Sysselsättningsgrad i procent (1–100). */
  employmentPct: number;
  /** Närmaste chef (användar-id) — godkänner ledighet. */
  manager: string;
  /** 0 = organisationens standard. */
  vacationDaysPerYear: number;
  /** Nyckel = semesterårets startår. */
  vacationYears: Record<string, VacationYearEntry>;
}

function normalizeVacationYears(raw: unknown): Record<string, VacationYearEntry> {
  const out: Record<string, VacationYearEntry> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^(19|20)\d{2}$/.test(key) || !value || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    const entry: VacationYearEntry = {};
    const entitled = num(v.entitled);
    const saved = num(v.saved);
    if (entitled !== null && entitled >= 0 && entitled <= 80) entry.entitled = Math.round(entitled * 2) / 2;
    if (saved !== null && saved >= 0 && saved <= 80) entry.saved = Math.round(saved * 2) / 2;
    if (entry.entitled !== undefined || entry.saved !== undefined) out[key] = entry;
    if (Object.keys(out).length >= 20) break;
  }
  return out;
}

export function normalizeEmployeeRecord(raw: Record<string, unknown>): EmployeeRecord {
  const pct = num(raw.employment_pct);
  const days = num(raw.vacation_days_per_year);
  const start = typeof raw.start_date === 'string' ? raw.start_date.slice(0, 10) : '';
  const end = typeof raw.end_date === 'string' ? raw.end_date.slice(0, 10) : '';
  return {
    id: String(raw.id ?? ''),
    user: String(raw.user ?? ''),
    employmentType: isEmploymentType(raw.employment_type) ? raw.employment_type : 'tillsvidare',
    startDate: isDateKey(start) ? start : '',
    endDate: isDateKey(end) ? end : '',
    employmentPct: pct !== null && pct >= 1 && pct <= 100 ? pct : 100,
    manager: isHrId(raw.manager) ? raw.manager : '',
    vacationDaysPerYear: days !== null && days > 0 && days <= 60 ? days : 0,
    vacationYears: normalizeVacationYears(raw.vacation_years)
  };
}

export interface EmployeeInput {
  user: string;
  employmentType: EmploymentType;
  startDate: string;
  endDate: string;
  employmentPct: number;
  manager: string;
  vacationDaysPerYear: number;
  vacationYears: Record<string, VacationYearEntry>;
}

export function validateEmployeeInput(raw: Record<string, unknown>): HrResult<EmployeeInput> {
  if (!isHrId(raw.user)) return { ok: false, error: 'Välj en person.' };
  if (!isEmploymentType(raw.employmentType)) return { ok: false, error: 'Välj anställningsform.' };
  const start = typeof raw.startDate === 'string' ? raw.startDate.trim() : '';
  const end = typeof raw.endDate === 'string' ? raw.endDate.trim() : '';
  if (start && !isDateKey(start)) return { ok: false, error: 'Startdatum är inte ett giltigt datum.' };
  if (end && !isDateKey(end)) return { ok: false, error: 'Slutdatum är inte ett giltigt datum.' };
  if (start && end && end < start) return { ok: false, error: 'Slutdatum ligger före startdatum.' };
  const pctRaw = raw.employmentPct === '' || raw.employmentPct == null ? 100 : num(raw.employmentPct);
  if (pctRaw === null || pctRaw < 1 || pctRaw > 100) {
    return { ok: false, error: 'Sysselsättningsgrad ska vara mellan 1 och 100 procent.' };
  }
  const manager = raw.manager === '' || raw.manager == null ? '' : raw.manager;
  if (manager !== '' && !isHrId(manager)) return { ok: false, error: 'Ogiltig chef.' };
  if (manager === raw.user) return { ok: false, error: 'En person kan inte vara sin egen chef.' };
  const daysRaw = raw.vacationDaysPerYear === '' || raw.vacationDaysPerYear == null ? 0 : num(raw.vacationDaysPerYear);
  if (daysRaw === null || daysRaw < 0 || daysRaw > 60) {
    return { ok: false, error: 'Semesterdagar per år ska vara mellan 0 och 60 (0 = organisationens standard).' };
  }
  if (daysRaw > 0 && daysRaw < HR_LEGAL_MIN_VACATION_DAYS && raw.employmentType !== 'konsult' && raw.employmentType !== 'timanstalld') {
    return { ok: false, error: `Semesterlagen ger minst ${HR_LEGAL_MIN_VACATION_DAYS} dagar per år.` };
  }
  return {
    ok: true,
    value: {
      user: raw.user,
      employmentType: raw.employmentType,
      startDate: start,
      endDate: end,
      employmentPct: Math.round(pctRaw),
      manager: manager as string,
      vacationDaysPerYear: Math.round(daysRaw * 2) / 2,
      vacationYears: normalizeVacationYears(raw.vacationYears)
    }
  };
}

/** Är personen anställd den dagen (inom start- och slutdatum)? */
export function isEmployedOn(record: Pick<EmployeeRecord, 'startDate' | 'endDate'>, day: string): boolean {
  if (record.startDate && day < record.startDate) return false;
  if (record.endDate && day > record.endDate) return false;
  return true;
}

/** Får `viewerId` se personens uppgifter? Personen själv, närmaste chef eller HR. */
export function canViewEmployee(
  viewerId: string,
  viewerIsHr: boolean,
  record: Pick<EmployeeRecord, 'user' | 'manager'>
): boolean {
  if (viewerIsHr) return true;
  return record.user === viewerId || (record.manager !== '' && record.manager === viewerId);
}

// ─── Semesterår ──────────────────────────────────────────────────────────

/** Semesterårets startår för en dag ("2026" för 2026-04-01–2027-03-31 när året börjar i april). */
export function vacationYearOf(day: string, startMonth: VacationYearStart): number {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return month >= startMonth ? year : year - 1;
}

export function vacationYearRange(year: number, startMonth: VacationYearStart): { from: string; to: string } {
  if (startMonth === 1) return { from: `${year}-01-01`, to: `${year}-12-31` };
  return { from: `${year}-04-01`, to: `${year + 1}-03-31` };
}

export function vacationYearLabel(year: number, startMonth: VacationYearStart): string {
  return startMonth === 1 ? String(year) : `1 april ${year} – 31 mars ${year + 1}`;
}

export interface VacationEntitlement {
  entitled: number;
  saved: number;
  /** false ⇒ sparade dagar är inte angivna för året (räknas som 0 och sägs i vyn). */
  savedKnown: boolean;
  source: 'year' | 'person' | 'standard';
}

export function vacationEntitlement(
  record: Pick<EmployeeRecord, 'vacationDaysPerYear' | 'vacationYears'>,
  settings: Pick<HrSettings, 'vacationDaysDefault'>,
  year: number
): VacationEntitlement {
  const entry = record.vacationYears[String(year)];
  const saved = entry?.saved;
  if (entry?.entitled !== undefined) {
    return { entitled: entry.entitled, saved: saved ?? 0, savedKnown: saved !== undefined, source: 'year' };
  }
  if (record.vacationDaysPerYear > 0) {
    return { entitled: record.vacationDaysPerYear, saved: saved ?? 0, savedKnown: saved !== undefined, source: 'person' };
  }
  return { entitled: settings.vacationDaysDefault, saved: saved ?? 0, savedKnown: saved !== undefined, source: 'standard' };
}

// ─── Ledighet och frånvaro ───────────────────────────────────────────────

export const ABSENCE_KINDS = ['semester', 'sjuk', 'vab', 'foraldraledig', 'tjanstledig', 'annan'] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];

export interface AbsenceKindMeta {
  label: string;
  /** Knappens text. */
  action: string;
  description: string;
  /** true ⇒ ansökan som chefen godkänner; false ⇒ anmälan som gäller direkt. */
  needsApproval: boolean;
  /** Dras från semestersaldot. */
  usesVacation: boolean;
  /** Får anmälas utan slutdatum (friskanmälan sätter det). */
  openEnded: boolean;
  icon: string;
}

export const ABSENCE_KIND_META: Record<AbsenceKind, AbsenceKindMeta> = {
  semester: {
    label: 'Semester',
    action: 'Ansök om semester',
    description: 'Betald semester. Chefen godkänner och dagarna dras från ditt saldo.',
    needsApproval: true,
    usesVacation: true,
    openEnded: false,
    icon: 'palm'
  },
  sjuk: {
    label: 'Sjukfrånvaro',
    action: 'Sjukanmäl dig',
    description: 'Anmälan som gäller direkt. Skriv ingen diagnos och ladda inte upp läkarintyg här.',
    needsApproval: false,
    usesVacation: false,
    openEnded: true,
    icon: 'heart'
  },
  vab: {
    label: 'Vård av barn',
    action: 'Anmäl vård av barn',
    description: 'Anmälan som gäller direkt.',
    needsApproval: false,
    usesVacation: false,
    openEnded: true,
    icon: 'people'
  },
  foraldraledig: {
    label: 'Föräldraledighet',
    action: 'Anmäl föräldraledighet',
    description: 'Anmälan som gäller direkt. Anmäl i god tid — normalt minst två månader före.',
    needsApproval: false,
    usesVacation: false,
    openEnded: false,
    icon: 'calendar'
  },
  tjanstledig: {
    label: 'Tjänstledighet',
    action: 'Ansök om tjänstledighet',
    description: 'Obetald ledighet. Chefen godkänner.',
    needsApproval: true,
    usesVacation: false,
    openEnded: false,
    icon: 'briefcase'
  },
  annan: {
    label: 'Annan ledighet',
    action: 'Ansök om annan ledighet',
    description: 'Till exempel permission. Chefen godkänner.',
    needsApproval: true,
    usesVacation: false,
    openEnded: false,
    icon: 'clock'
  }
};

export function isAbsenceKind(value: unknown): value is AbsenceKind {
  return typeof value === 'string' && (ABSENCE_KINDS as readonly string[]).includes(value);
}

export const ABSENCE_STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;
export type AbsenceStatus = (typeof ABSENCE_STATUSES)[number];

export function isAbsenceStatus(value: unknown): value is AbsenceStatus {
  return typeof value === 'string' && (ABSENCE_STATUSES as readonly string[]).includes(value);
}

export interface AbsenceRequest {
  id: string;
  user: string;
  kind: AbsenceKind;
  start: string;
  /** Tomt ⇒ pågår (bara sjukfrånvaro och vård av barn). */
  end: string;
  days: number;
  halfDay: boolean;
  status: AbsenceStatus;
  note: string;
  decidedBy: string;
  decidedAt: string;
  decisionNote: string;
  created: string;
}

export function normalizeAbsence(raw: Record<string, unknown>): AbsenceRequest {
  const start = typeof raw.start_date === 'string' ? raw.start_date.slice(0, 10) : '';
  const end = typeof raw.end_date === 'string' ? raw.end_date.slice(0, 10) : '';
  const days = num(raw.days);
  return {
    id: String(raw.id ?? ''),
    user: String(raw.user ?? ''),
    kind: isAbsenceKind(raw.kind) ? raw.kind : 'annan',
    start: isDateKey(start) ? start : '',
    end: isDateKey(end) ? end : '',
    days: days !== null && days >= 0 ? days : 0,
    halfDay: raw.half_day === true,
    status: isAbsenceStatus(raw.status) ? raw.status : 'pending',
    note: typeof raw.note === 'string' ? raw.note : '',
    decidedBy: typeof raw.decided_by === 'string' ? raw.decided_by : '',
    decidedAt: typeof raw.decided_at === 'string' ? raw.decided_at : '',
    decisionNote: typeof raw.decision_note === 'string' ? raw.decision_note : '',
    created: typeof raw.created === 'string' ? raw.created : ''
  };
}

/** Status i klartext. En anmälan (sjuk, vab, föräldraledig) är "Anmäld", inte "Godkänd". */
export function absenceStatusLabel(a: Pick<AbsenceRequest, 'status' | 'kind' | 'end'>): string {
  if (a.status === 'pending') return 'Väntar på svar';
  if (a.status === 'declined') return 'Avslagen';
  if (a.status === 'cancelled') return 'Återtagen';
  if (ABSENCE_KIND_META[a.kind].needsApproval) return 'Godkänd';
  return a.end ? 'Anmäld' : 'Pågår';
}

/** Räknas mot kalender och saldo (inte avslagna eller återtagna). */
export function isActiveAbsence(a: Pick<AbsenceRequest, 'status'>): boolean {
  return a.status === 'pending' || a.status === 'approved';
}

export const ABSENCE_NOTE_MAX = 500;
/** Hur långt fram en ledighet får ligga. */
export const ABSENCE_MAX_AHEAD_DAYS = 550;
/** Hur långt bak en frånvaro får registreras i efterhand. */
export const ABSENCE_MAX_BACK_DAYS = 90;

export interface AbsenceInput {
  kind: AbsenceKind;
  start: string;
  end: string;
  days: number;
  halfDay: boolean;
  note: string;
  status: AbsenceStatus;
}

export function validateAbsenceInput(
  raw: Record<string, unknown>,
  ctx: { today: string; vacationYearStartMonth: VacationYearStart }
): HrResult<AbsenceInput> {
  if (!isAbsenceKind(raw.kind)) return { ok: false, error: 'Välj typ av ledighet.' };
  const meta = ABSENCE_KIND_META[raw.kind];
  const start = typeof raw.start === 'string' ? raw.start.trim() : '';
  let end = typeof raw.end === 'string' ? raw.end.trim() : '';
  if (!isDateKey(start)) return { ok: false, error: 'Ange första dagen.' };
  const halfDay = raw.halfDay === true;
  if (halfDay) end = start;
  if (!end && !meta.openEnded) return { ok: false, error: 'Ange sista dagen.' };
  if (end && !isDateKey(end)) return { ok: false, error: 'Sista dagen är inte ett giltigt datum.' };
  if (end && end < start) return { ok: false, error: 'Sista dagen ligger före första dagen.' };
  if (dayDiff(ctx.today, start) > ABSENCE_MAX_AHEAD_DAYS) {
    return { ok: false, error: 'Ledigheten ligger för långt fram i tiden.' };
  }
  if (dayDiff(start, ctx.today) > ABSENCE_MAX_BACK_DAYS) {
    return { ok: false, error: `Frånvaro kan registreras högst ${ABSENCE_MAX_BACK_DAYS} dagar i efterhand. Be HR om hjälp.` };
  }
  if (end && dayDiff(start, end) > HR_MAX_RANGE_DAYS) {
    return { ok: false, error: 'Perioden är för lång. Dela upp den.' };
  }
  if (!end && dayDiff(ctx.today, start) > 1) {
    return { ok: false, error: 'En anmälan utan slutdatum kan bara börja i dag eller tidigare.' };
  }
  let days = 0;
  if (end) {
    days = halfDay ? 0.5 : countWorkdays(start, end);
    if (days <= 0) return { ok: false, error: 'Perioden innehåller inga arbetsdagar.' };
  }
  if (meta.usesVacation && end) {
    const a = vacationYearOf(start, ctx.vacationYearStartMonth);
    const b = vacationYearOf(end, ctx.vacationYearStartMonth);
    if (a !== b) {
      return { ok: false, error: 'Semestern går över två semesterår. Gör en ansökan per semesterår.' };
    }
  }
  return {
    ok: true,
    value: {
      kind: raw.kind,
      start,
      end,
      days,
      halfDay,
      note: cleanHrText(raw.note, ABSENCE_NOTE_MAX),
      status: meta.needsApproval ? 'pending' : 'approved'
    }
  };
}

/** Sista dagen som en pågående frånvaro räknas till i jämförelser. */
function effectiveEnd(a: Pick<AbsenceRequest, 'start' | 'end'>, today: string): string {
  if (a.end) return a.end;
  return a.start > today ? a.start : today;
}

/** Den aktiva frånvaro som krockar med perioden, om någon. */
export function findAbsenceOverlap(
  existing: readonly AbsenceRequest[],
  start: string,
  end: string,
  today: string,
  ignoreId?: string
): AbsenceRequest | null {
  const newEnd = end || (start > today ? start : today);
  for (const a of existing) {
    if (a.id === ignoreId || !isActiveAbsence(a) || !a.start) continue;
    if (dateKeyRangesOverlap(a.start, effectiveEnd(a, today), start, newEnd)) return a;
  }
  return null;
}

/** Är personen borta den dagen? */
export function isAbsentOn(a: Pick<AbsenceRequest, 'start' | 'end' | 'status'>, day: string, today: string): boolean {
  if (a.status !== 'approved' || !a.start) return false;
  return a.start <= day && day <= effectiveEnd(a, today);
}

/**
 * Sjuklönelagen 8 §: från och med den sjunde kalenderdagen efter
 * sjukanmälningsdagen (dag 8) ska frånvaron styrkas med läkarintyg.
 * Intyget lämnas till chefen — det laddas inte upp i plattformen.
 */
export function sickNoteNeeded(a: Pick<AbsenceRequest, 'kind' | 'start' | 'end'>, today: string): boolean {
  if (a.kind !== 'sjuk' || !a.start) return false;
  return dayDiff(a.start, effectiveEnd(a, today)) >= 7;
}

/** Friskanmälan: sista frånvarodagen för en pågående anmälan. */
export function validateAbsenceClose(
  a: Pick<AbsenceRequest, 'start' | 'end' | 'status' | 'kind'>,
  lastDay: unknown,
  today: string
): HrResult<{ end: string; days: number }> {
  if (a.end || a.status !== 'approved' || !ABSENCE_KIND_META[a.kind].openEnded) {
    return { ok: false, error: 'Frånvaron är redan avslutad.' };
  }
  if (!isDateKey(lastDay)) return { ok: false, error: 'Ange sista frånvarodagen.' };
  if (lastDay < a.start) return { ok: false, error: 'Sista frånvarodagen ligger före första dagen.' };
  if (lastDay > today) return { ok: false, error: 'Sista frånvarodagen kan inte ligga framåt i tiden.' };
  if (dayDiff(a.start, lastDay) > HR_MAX_RANGE_DAYS) return { ok: false, error: 'Perioden är för lång.' };
  return { ok: true, value: { end: lastDay, days: countWorkdays(a.start, lastDay) } };
}

/**
 * Vem får återta? Personen själv så länge den väntar på svar, eller innan en
 * godkänd ledighet börjat. HR kan alltid ta bort en aktiv frånvaro.
 */
export function canCancelAbsence(
  a: Pick<AbsenceRequest, 'status' | 'start'>,
  who: { isOwner: boolean; isHr: boolean },
  today: string
): boolean {
  if (!isActiveAbsence(a)) return false;
  if (who.isHr) return true;
  if (!who.isOwner) return false;
  return a.status === 'pending' || a.start > today;
}

/**
 * Vilka som får besluta om en persons ansökan: närmaste chef och
 * HR-ansvariga, aldrig personen själv. Finns ingen av dem går frågan till
 * ledningen.
 */
export function absenceDeciders(input: {
  employeeId: string;
  managerId: string;
  hrManagers: readonly string[];
  leadIds: readonly string[];
}): string[] {
  const out: string[] = [];
  const add = (id: string) => {
    if (id && id !== input.employeeId && !out.includes(id)) out.push(id);
  };
  add(input.managerId);
  input.hrManagers.forEach(add);
  if (out.length === 0) input.leadIds.forEach(add);
  return out;
}

/** Friskvårdskvitton avgörs av HR-ansvariga, aldrig av personen själv; annars ledningen. */
export function wellnessDeciders(input: {
  employeeId: string;
  hrManagers: readonly string[];
  leadIds: readonly string[];
}): string[] {
  return absenceDeciders({ ...input, managerId: '' });
}

export interface VacationSummary {
  year: number;
  entitled: number;
  saved: number;
  savedKnown: boolean;
  total: number;
  /** Godkända dagar som redan passerat. */
  taken: number;
  /** Godkända dagar som ligger framåt. */
  booked: number;
  /** Ansökta dagar som väntar på svar. */
  pending: number;
  /** total − taken − booked. */
  remaining: number;
}

/** Semestersaldot för ett semesterår. `absences` = personens alla frånvaroposter. */
export function summarizeVacation(
  entitlement: VacationEntitlement,
  absences: readonly AbsenceRequest[],
  year: number,
  startMonth: VacationYearStart,
  today: string
): VacationSummary {
  const range = vacationYearRange(year, startMonth);
  let taken = 0;
  let booked = 0;
  let pending = 0;
  for (const a of absences) {
    if (a.kind !== 'semester' || !a.start || a.start < range.from || a.start > range.to) continue;
    if (a.status === 'pending') pending += a.days;
    else if (a.status === 'approved') {
      if ((a.end || a.start) < today) taken += a.days;
      else booked += a.days;
    }
  }
  const total = entitlement.entitled + entitlement.saved;
  return {
    year,
    entitled: entitlement.entitled,
    saved: entitlement.saved,
    savedKnown: entitlement.savedKnown,
    total,
    taken,
    booked,
    pending,
    remaining: total - taken - booked
  };
}

// ─── Friskvård ───────────────────────────────────────────────────────────

export const WELLNESS_STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;
export type WellnessStatus = (typeof WELLNESS_STATUSES)[number];

export const WELLNESS_STATUS_LABELS: Record<WellnessStatus, string> = {
  pending: 'Väntar på svar',
  approved: 'Godkänt',
  declined: 'Avslaget',
  cancelled: 'Återtaget'
};

export interface WellnessClaim {
  id: string;
  user: string;
  year: number;
  amountSek: number;
  receiptDate: string;
  description: string;
  status: WellnessStatus;
  hasReceipt: boolean;
  decidedBy: string;
  decidedAt: string;
  decisionNote: string;
  created: string;
}

export function normalizeWellnessClaim(raw: Record<string, unknown>): WellnessClaim {
  const date = typeof raw.receipt_date === 'string' ? raw.receipt_date.slice(0, 10) : '';
  const amount = num(raw.amount_sek);
  const year = num(raw.year);
  const status = raw.status;
  return {
    id: String(raw.id ?? ''),
    user: String(raw.user ?? ''),
    year: year !== null ? Math.trunc(year) : 0,
    amountSek: amount !== null && amount > 0 ? amount : 0,
    receiptDate: isDateKey(date) ? date : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    status:
      typeof status === 'string' && (WELLNESS_STATUSES as readonly string[]).includes(status)
        ? (status as WellnessStatus)
        : 'pending',
    hasReceipt: typeof raw.receipt === 'string' && raw.receipt !== '',
    decidedBy: typeof raw.decided_by === 'string' ? raw.decided_by : '',
    decidedAt: typeof raw.decided_at === 'string' ? raw.decided_at : '',
    decisionNote: typeof raw.decision_note === 'string' ? raw.decision_note : '',
    created: typeof raw.created === 'string' ? raw.created : ''
  };
}

export const WELLNESS_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
export const WELLNESS_RECEIPT_MIMES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
const RECEIPT_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
};

/** Kvittot: PDF eller bild, högst 10 MB. Typen läses ur filändelsen när webbläsaren inte anger den. */
export function validateHrUpload(
  file: { type?: string; size: number; name?: string },
  opts?: { maxBytes?: number; allowOffice?: boolean }
): HrResult<{ mime: string }> {
  const max = opts?.maxBytes ?? WELLNESS_RECEIPT_MAX_BYTES;
  const ext = (file.name ?? '').toLowerCase().split('.').pop() ?? '';
  const office: Record<string, string> = opts?.allowOffice
    ? {
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        doc: 'application/msword'
      }
    : {};
  const allowed = [...WELLNESS_RECEIPT_MIMES, ...Object.values(office)] as string[];
  const mime = file.type && allowed.includes(file.type) ? file.type : (RECEIPT_EXT[ext] ?? office[ext] ?? '');
  if (!mime) {
    return {
      ok: false,
      error: opts?.allowOffice
        ? 'Filtypen stöds inte. Välj PDF, Word eller en bild (JPG, PNG, WEBP).'
        : 'Filtypen stöds inte. Välj PDF eller en bild (JPG, PNG, WEBP).'
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, error: 'Filen verkar vara tom.' };
  if (file.size > max) return { ok: false, error: `Filen är för stor (högst ${Math.round(max / 1024 / 1024)} MB).` };
  return { ok: true, value: { mime } };
}

export interface WellnessInput {
  year: number;
  amountSek: number;
  receiptDate: string;
  description: string;
}

export function validateWellnessInput(raw: Record<string, unknown>, ctx: { today: string }): HrResult<WellnessInput> {
  const date = typeof raw.receiptDate === 'string' ? raw.receiptDate.trim() : '';
  if (!isDateKey(date)) return { ok: false, error: 'Ange kvittots datum.' };
  if (date > ctx.today) return { ok: false, error: 'Kvittots datum kan inte ligga framåt i tiden.' };
  const thisYear = Number(ctx.today.slice(0, 4));
  const year = Number(date.slice(0, 4));
  // Förra årets kvitton tas emot till och med januari.
  const lastYearOpen = ctx.today.slice(5, 7) === '01';
  if (year !== thisYear && !(year === thisYear - 1 && lastYearOpen)) {
    return { ok: false, error: 'Kvittot ska gälla innevarande år (förra årets kvitton tas emot till och med januari).' };
  }
  const amount = num(raw.amountSek);
  if (amount === null || amount <= 0) return { ok: false, error: 'Ange beloppet du begär.' };
  if (amount > 50000) return { ok: false, error: 'Beloppet är för högt.' };
  const description = cleanHrLine(raw.description, 200);
  if (description.length < 2) return { ok: false, error: 'Skriv vad kvittot gäller, till exempel "Gymkort".' };
  return { ok: true, value: { year, amountSek: Math.round(amount * 100) / 100, receiptDate: date, description } };
}

export interface WellnessSummary {
  year: number;
  /** 0 ⇒ arbetsgivaren har inte bestämt något belopp. */
  allowance: number;
  approved: number;
  pending: number;
  /** allowance − approved − pending (aldrig under 0). */
  remaining: number;
}

export function summarizeWellness(allowance: number, claims: readonly WellnessClaim[], year: number): WellnessSummary {
  let approved = 0;
  let pending = 0;
  for (const c of claims) {
    if (c.year !== year) continue;
    if (c.status === 'approved') approved += c.amountSek;
    else if (c.status === 'pending') pending += c.amountSek;
  }
  approved = Math.round(approved * 100) / 100;
  pending = Math.round(pending * 100) / 100;
  return { year, allowance, approved, pending, remaining: Math.max(0, Math.round((allowance - approved - pending) * 100) / 100) };
}

/** Ryms beloppet i årets bidrag? `ignoreId` = kvittot som prövas (räknas inte två gånger). */
export function wellnessFits(
  allowance: number,
  claims: readonly WellnessClaim[],
  year: number,
  amount: number,
  ignoreId?: string
): { ok: boolean; remaining: number } {
  const others = claims.filter((c) => c.id !== ignoreId);
  const s = summarizeWellness(allowance, others, year);
  return { ok: allowance > 0 && amount <= s.remaining + 0.004, remaining: s.remaining };
}

// ─── Vilka är borta ──────────────────────────────────────────────────────

/** Det kollegor ser: att någon är borta och när — aldrig varför. */
export interface TeamAbsence {
  userId: string;
  start: string;
  end: string;
  ongoing: boolean;
  pending: boolean;
}

export function toTeamAbsence(a: AbsenceRequest, today: string): TeamAbsence {
  return {
    userId: a.user,
    start: a.start,
    end: a.end || (a.start > today ? a.start : today),
    ongoing: !a.end,
    pending: a.status === 'pending'
  };
}

/** Perioden (till och med) som "Vilka är borta" visar framåt. */
export function teamWindow(today: string, days = 60): { from: string; to: string } {
  return { from: today, to: addDaysToKey(today, days) };
}
