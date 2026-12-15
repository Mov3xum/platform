import 'server-only';
import {
  ABSENCE_KIND_META,
  EMPLOYMENT_TYPE_LABELS,
  absenceStatusLabel,
  canCancelAbsence,
  hasEmployeeBenefits,
  isAbsentOn,
  isActiveAbsence,
  normalizeAbsence,
  normalizeWellnessClaim,
  sickNoteNeeded,
  summarizeVacation,
  summarizeWellness,
  teamWindow,
  toTeamAbsence,
  vacationEntitlement,
  vacationYearLabel,
  vacationYearOf,
  type AbsenceRequest,
  type EmployeeRecord,
  type HrSettings,
  type VacationSummary,
  type WellnessClaim,
  type WellnessSummary
} from '@platform/shared';
import { decidersFor, loadAbsences } from './absence.server';
import { canManageHrSettings, canSeePerson, listTenantRows, personName, type HrContext } from './core.server';
import { loadWellnessClaims, wellnessDecidersFor } from './wellness.server';

/**
 * Personal (CLAUDE.md § 72) — det sidorna visar. Varje funktion lämnar bara
 * det den inloggade får se; klienten får aldrig mer än vyn behöver.
 */

export interface PersonOption {
  id: string;
  name: string;
  title: string;
}

export interface AbsenceView {
  id: string;
  userId: string;
  userName: string;
  kind: AbsenceRequest['kind'];
  kindLabel: string;
  icon: string;
  start: string;
  end: string;
  days: number;
  halfDay: boolean;
  status: AbsenceRequest['status'];
  statusLabel: string;
  note: string;
  decisionNote: string;
  decidedByName: string;
  canCancel: boolean;
  canClose: boolean;
  sickNote: boolean;
  created: string;
}

export function toAbsenceView(ctx: HrContext, a: AbsenceRequest): AbsenceView {
  const meta = ABSENCE_KIND_META[a.kind];
  const isOwner = a.user === ctx.viewer.id;
  return {
    id: a.id,
    userId: a.user,
    userName: personName(ctx, a.user),
    kind: a.kind,
    kindLabel: meta.label,
    icon: meta.icon,
    start: a.start,
    end: a.end,
    days: a.days,
    halfDay: a.halfDay,
    status: a.status,
    statusLabel: absenceStatusLabel(a),
    note: a.note,
    decisionNote: a.decisionNote,
    decidedByName: a.decidedBy ? personName(ctx, a.decidedBy) : '',
    canCancel: canCancelAbsence(a, { isOwner, isHr: ctx.isHr }, ctx.today),
    canClose: a.status === 'approved' && !a.end && meta.openEnded,
    sickNote: sickNoteNeeded(a, ctx.today),
    created: a.created
  };
}

function vacationFor(
  ctx: HrContext,
  record: EmployeeRecord,
  absences: AbsenceRequest[],
  year: number
): VacationSummary | null {
  if (!hasEmployeeBenefits(record.employmentType)) return null;
  return summarizeVacation(
    vacationEntitlement(record, ctx.settings, year),
    absences.filter((a) => a.user === record.user),
    year,
    ctx.settings.vacationYearStartMonth,
    ctx.today
  );
}

function currentVacationYear(ctx: HrContext): number {
  return vacationYearOf(ctx.today, ctx.settings.vacationYearStartMonth);
}

export interface MeView {
  id: string;
  name: string;
  inRegister: boolean;
  employmentLabel: string;
  startDate: string;
  managerName: string;
  benefits: boolean;
}

function meView(ctx: HrContext): MeView {
  const me = ctx.me;
  return {
    id: ctx.viewer.id,
    name: personName(ctx, ctx.viewer.id),
    inRegister: !!me,
    employmentLabel: me ? EMPLOYMENT_TYPE_LABELS[me.employmentType] : '',
    startDate: me?.startDate ?? '',
    managerName: me?.manager ? personName(ctx, me.manager) : '',
    benefits: me ? hasEmployeeBenefits(me.employmentType) : false
  };
}

export interface HrAccessView {
  isHr: boolean;
  isLead: boolean;
  isManager: boolean;
  canSettings: boolean;
  /** Ingen HR-ansvarig är utsedd ännu. */
  noHrManager: boolean;
}

export function accessView(ctx: HrContext): HrAccessView {
  return {
    isHr: ctx.isHr,
    isLead: ctx.isLead,
    isManager: ctx.reports.length > 0,
    canSettings: canManageHrSettings(ctx),
    noHrManager: ctx.settings.hrManagers.length === 0
  };
}

/**
 * Det navigeringen behöver: vad den inloggade når och hur mycket som väntar
 * på hens beslut. Två små frågor (bara väntande poster), och inga alls för
 * den som aldrig kan vara beslutande.
 */
export async function shellAccess(ctx: HrContext): Promise<HrAccessView & { approvals: number }> {
  const access = accessView(ctx);
  const mayDecide = ctx.isHr || ctx.reports.length > 0 || ctx.isLead;
  if (!mayDecide) return { ...access, approvals: 0 };
  try {
    const [absences, claims] = await Promise.all([
      listTenantRows(ctx, 'absence_requests', { filter: 'status = {:s}', params: { s: 'pending' }, max: 500 }),
      listTenantRows(ctx, 'wellness_claims', { filter: 'status = {:s}', params: { s: 'pending' }, max: 500 })
    ]);
    return {
      ...access,
      approvals: pendingApprovals(ctx, absences.map(normalizeAbsence), claims.map(normalizeWellnessClaim))
    };
  } catch {
    return { ...access, approvals: 0 };
  }
}

// ─── Översikt ────────────────────────────────────────────────────────────

export interface OverviewView {
  today: string;
  me: MeView;
  access: HrAccessView;
  vacation: VacationSummary | null;
  vacationYearLabel: string;
  wellness: WellnessSummary | null;
  upcoming: AbsenceView[];
  ongoing: AbsenceView | null;
  awayToday: string[];
  approvals: number;
  employees: number;
}

function pendingApprovals(ctx: HrContext, absences: AbsenceRequest[], claims: WellnessClaim[]): number {
  let n = 0;
  for (const a of absences) {
    if (a.status === 'pending' && decidersFor(ctx, a.user).includes(ctx.viewer.id)) n++;
  }
  for (const c of claims) {
    if (c.status === 'pending' && wellnessDecidersFor(ctx, c.user).includes(ctx.viewer.id)) n++;
  }
  return n;
}

export async function loadOverview(ctx: HrContext): Promise<OverviewView> {
  const [absences, claims] = await Promise.all([loadAbsences(ctx), loadWellnessClaims(ctx)]);
  const mine = absences.filter((a) => a.user === ctx.viewer.id);
  const year = currentVacationYear(ctx);
  const calendarYear = Number(ctx.today.slice(0, 4));
  const benefits = ctx.me ? hasEmployeeBenefits(ctx.me.employmentType) : false;
  const upcoming = mine
    .filter((a) => isActiveAbsence(a) && (a.end || ctx.today) >= ctx.today)
    .sort((a, b) => a.start.localeCompare(b.start));
  const ongoing = upcoming.find((a) => isAbsentOn(a, ctx.today, ctx.today)) ?? null;
  const awayToday = Array.from(
    new Set(absences.filter((a) => ctx.recordByUser.has(a.user) && isAbsentOn(a, ctx.today, ctx.today)).map((a) => a.user))
  ).map((id) => personName(ctx, id));
  return {
    today: ctx.today,
    me: meView(ctx),
    access: accessView(ctx),
    vacation: ctx.me ? vacationFor(ctx, ctx.me, absences, year) : null,
    vacationYearLabel: vacationYearLabel(year, ctx.settings.vacationYearStartMonth),
    wellness:
      ctx.me && benefits
        ? summarizeWellness(
            ctx.settings.wellnessAmountSek,
            claims.filter((c) => c.user === ctx.viewer.id),
            calendarYear
          )
        : null,
    upcoming: upcoming.slice(0, 4).map((a) => toAbsenceView(ctx, a)),
    ongoing: ongoing ? toAbsenceView(ctx, ongoing) : null,
    awayToday,
    approvals: pendingApprovals(ctx, absences, claims),
    employees: ctx.records.length
  };
}

// ─── Ledighet ────────────────────────────────────────────────────────────

export interface LeaveView {
  today: string;
  me: MeView;
  access: HrAccessView;
  vacation: VacationSummary | null;
  vacationYearLabel: string;
  vacationYearStartMonth: HrSettings['vacationYearStartMonth'];
  absences: AbsenceView[];
  /** Personer den inloggade får registrera frånvaro åt. */
  onBehalf: PersonOption[];
}

export async function loadLeave(ctx: HrContext): Promise<LeaveView> {
  const absences = await loadAbsences(ctx);
  const year = currentVacationYear(ctx);
  const others = ctx.isHr ? ctx.records.map((r) => r.user) : ctx.reports;
  return {
    today: ctx.today,
    me: meView(ctx),
    access: accessView(ctx),
    vacation: ctx.me ? vacationFor(ctx, ctx.me, absences, year) : null,
    vacationYearLabel: vacationYearLabel(year, ctx.settings.vacationYearStartMonth),
    vacationYearStartMonth: ctx.settings.vacationYearStartMonth,
    absences: absences.filter((a) => a.user === ctx.viewer.id).map((a) => toAbsenceView(ctx, a)),
    onBehalf: others
      .filter((id) => id !== ctx.viewer.id)
      .map((id) => ({ id, name: personName(ctx, id), title: ctx.people.get(id)?.title ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'sv'))
  };
}

// ─── Friskvård ───────────────────────────────────────────────────────────

export interface WellnessClaimView {
  id: string;
  userId: string;
  userName: string;
  year: number;
  amountSek: number;
  receiptDate: string;
  description: string;
  status: WellnessClaim['status'];
  hasReceipt: boolean;
  decisionNote: string;
  decidedByName: string;
  canCancel: boolean;
}

function toClaimView(ctx: HrContext, c: WellnessClaim): WellnessClaimView {
  return {
    id: c.id,
    userId: c.user,
    userName: personName(ctx, c.user),
    year: c.year,
    amountSek: c.amountSek,
    receiptDate: c.receiptDate,
    description: c.description,
    status: c.status,
    hasReceipt: c.hasReceipt,
    decisionNote: c.decisionNote,
    decidedByName: c.decidedBy ? personName(ctx, c.decidedBy) : '',
    canCancel: c.user === ctx.viewer.id && c.status === 'pending'
  };
}

export interface WellnessView {
  today: string;
  me: MeView;
  access: HrAccessView;
  summary: WellnessSummary | null;
  info: string;
  claims: WellnessClaimView[];
}

export async function loadWellness(ctx: HrContext): Promise<WellnessView> {
  const claims = (await loadWellnessClaims(ctx)).filter((c) => c.user === ctx.viewer.id);
  const year = Number(ctx.today.slice(0, 4));
  const benefits = ctx.me ? hasEmployeeBenefits(ctx.me.employmentType) : false;
  return {
    today: ctx.today,
    me: meView(ctx),
    access: accessView(ctx),
    summary: ctx.me && benefits ? summarizeWellness(ctx.settings.wellnessAmountSek, claims, year) : null,
    info: ctx.settings.wellnessInfo,
    claims: claims.map((c) => toClaimView(ctx, c))
  };
}

// ─── Vilka är borta ──────────────────────────────────────────────────────

export interface TeamRow {
  userId: string;
  name: string;
  title: string;
  /** Perioder i fönstret — utan typ av frånvaro. */
  periods: Array<{ start: string; end: string; ongoing: boolean; pending: boolean }>;
  awayToday: boolean;
}

export interface TeamView {
  today: string;
  from: string;
  to: string;
  rows: TeamRow[];
  awayToday: number;
  total: number;
}

export async function loadTeam(ctx: HrContext, days = 42): Promise<TeamView> {
  const window = teamWindow(ctx.today, days);
  const absences = await loadAbsences(ctx);
  const rows: TeamRow[] = [];
  for (const record of ctx.records) {
    const periods = absences
      .filter((a) => a.user === record.user && isActiveAbsence(a))
      .map((a) => toTeamAbsence(a, ctx.today))
      .filter((p) => p.start <= window.to && p.end >= window.from)
      .sort((a, b) => a.start.localeCompare(b.start))
      .map((p) => ({ start: p.start, end: p.end, ongoing: p.ongoing, pending: p.pending }));
    rows.push({
      userId: record.user,
      name: personName(ctx, record.user),
      title: ctx.people.get(record.user)?.title ?? '',
      periods,
      awayToday: periods.some((p) => !p.pending && p.start <= ctx.today && p.end >= ctx.today)
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  return {
    today: ctx.today,
    from: window.from,
    to: window.to,
    rows,
    awayToday: rows.filter((r) => r.awayToday).length,
    total: rows.length
  };
}

// ─── Att godkänna ────────────────────────────────────────────────────────

export interface ApprovalAbsence extends AbsenceView {
  vacation: VacationSummary | null;
  /** Dagar kvar efter den här ansökan (bara semester). */
  afterDays: number | null;
}

export interface ApprovalsView {
  today: string;
  access: HrAccessView;
  absences: ApprovalAbsence[];
  claims: Array<WellnessClaimView & { summary: WellnessSummary }>;
  recent: AbsenceView[];
}

export async function loadApprovals(ctx: HrContext): Promise<ApprovalsView> {
  const [absences, claims] = await Promise.all([loadAbsences(ctx), loadWellnessClaims(ctx)]);
  const pending: ApprovalAbsence[] = [];
  for (const a of absences) {
    if (a.status !== 'pending' || !decidersFor(ctx, a.user).includes(ctx.viewer.id)) continue;
    const record = ctx.recordByUser.get(a.user);
    const year = vacationYearOf(a.start, ctx.settings.vacationYearStartMonth);
    const vacation = record && a.kind === 'semester' ? vacationFor(ctx, record, absences, year) : null;
    pending.push({
      ...toAbsenceView(ctx, a),
      vacation,
      afterDays: vacation ? vacation.remaining - vacation.pending : null
    });
  }
  pending.sort((a, b) => a.start.localeCompare(b.start));
  const pendingClaims = claims
    .filter((c) => c.status === 'pending' && wellnessDecidersFor(ctx, c.user).includes(ctx.viewer.id))
    .map((c) => ({
      ...toClaimView(ctx, c),
      summary: summarizeWellness(
        ctx.settings.wellnessAmountSek,
        claims.filter((x) => x.user === c.user && x.id !== c.id),
        c.year
      )
    }));
  const recent = absences
    .filter((a) => a.decidedBy === ctx.viewer.id && a.user !== ctx.viewer.id && a.status !== 'pending')
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
    .slice(0, 8)
    .map((a) => toAbsenceView(ctx, a));
  return { today: ctx.today, access: accessView(ctx), absences: pending, claims: pendingClaims, recent };
}

// ─── Personalregistret ───────────────────────────────────────────────────

export interface RegisterRow {
  userId: string;
  name: string;
  title: string;
  inRegister: boolean;
  employmentLabel: string;
  startDate: string;
  endDate: string;
  employmentPct: number;
  managerName: string;
  vacationRemaining: number | null;
  awayToday: boolean;
  isHr: boolean;
}

export interface RegisterView {
  today: string;
  access: HrAccessView;
  rows: RegisterRow[];
  /** Movexum-personal som saknas i registret (bara HR ser dem). */
  missing: number;
}

export async function loadRegister(ctx: HrContext): Promise<RegisterView | null> {
  if (!ctx.isHr && ctx.reports.length === 0) return null;
  const absences = await loadAbsences(ctx);
  const year = currentVacationYear(ctx);
  const ids = ctx.isHr ? Array.from(ctx.people.keys()) : ctx.reports;
  const rows: RegisterRow[] = ids.map((id) => {
    const record = ctx.recordByUser.get(id) ?? null;
    const person = ctx.people.get(id);
    const vacation = record ? vacationFor(ctx, record, absences, year) : null;
    return {
      userId: id,
      name: person?.name ?? 'Kollega',
      title: person?.title ?? '',
      inRegister: !!record,
      employmentLabel: record ? EMPLOYMENT_TYPE_LABELS[record.employmentType] : '',
      startDate: record?.startDate ?? '',
      endDate: record?.endDate ?? '',
      employmentPct: record?.employmentPct ?? 0,
      managerName: record?.manager ? personName(ctx, record.manager) : '',
      vacationRemaining: vacation ? vacation.remaining : null,
      awayToday: absences.some((a) => a.user === id && isAbsentOn(a, ctx.today, ctx.today)),
      isHr: ctx.settings.hrManagers.includes(id)
    };
  });
  rows.sort((a, b) => Number(b.inRegister) - Number(a.inRegister) || a.name.localeCompare(b.name, 'sv'));
  return {
    today: ctx.today,
    access: accessView(ctx),
    rows,
    missing: rows.filter((r) => !r.inRegister).length
  };
}

export interface EmployeeView {
  today: string;
  access: HrAccessView;
  person: PersonOption;
  record: EmployeeRecord | null;
  employmentLabel: string;
  managerName: string;
  canEdit: boolean;
  vacation: VacationSummary | null;
  vacationYear: number;
  vacationYearLabel: string;
  defaultVacationDays: number;
  absences: AbsenceView[];
  /** Bara personen själv och HR ser friskvården. */
  wellness: WellnessSummary | null;
  claims: WellnessClaimView[];
  people: PersonOption[];
}

export async function loadEmployee(ctx: HrContext, userId: string): Promise<EmployeeView | null> {
  const person = ctx.people.get(userId);
  if (!person) return null;
  if (!canSeePerson(ctx, userId)) return null;
  const record = ctx.recordByUser.get(userId) ?? null;
  const [absences, claims] = await Promise.all([loadAbsences(ctx), loadWellnessClaims(ctx)]);
  const year = currentVacationYear(ctx);
  const seesWellness = ctx.isHr || userId === ctx.viewer.id;
  const own = claims.filter((c) => c.user === userId);
  const benefits = record ? hasEmployeeBenefits(record.employmentType) : false;
  return {
    today: ctx.today,
    access: accessView(ctx),
    person: { id: person.id, name: person.name, title: person.title },
    record,
    employmentLabel: record ? EMPLOYMENT_TYPE_LABELS[record.employmentType] : '',
    managerName: record?.manager ? personName(ctx, record.manager) : '',
    canEdit: ctx.isHr,
    vacation: record ? vacationFor(ctx, record, absences, year) : null,
    vacationYear: year,
    vacationYearLabel: vacationYearLabel(year, ctx.settings.vacationYearStartMonth),
    defaultVacationDays: ctx.settings.vacationDaysDefault,
    absences: absences.filter((a) => a.user === userId).map((a) => toAbsenceView(ctx, a)),
    wellness:
      seesWellness && record && benefits
        ? summarizeWellness(ctx.settings.wellnessAmountSek, own, Number(ctx.today.slice(0, 4)))
        : null,
    claims: seesWellness ? own.map((c) => toClaimView(ctx, c)) : [],
    people: peopleOptions(ctx)
  };
}

export function peopleOptions(ctx: HrContext): PersonOption[] {
  return Array.from(ctx.people.values())
    .map((p) => ({ id: p.id, name: p.name, title: p.title }))
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

// ─── Inställningar ───────────────────────────────────────────────────────

export interface SettingsView {
  access: HrAccessView;
  settings: HrSettings;
  people: PersonOption[];
}

export function loadSettingsView(ctx: HrContext): SettingsView | null {
  if (!canManageHrSettings(ctx)) return null;
  return { access: accessView(ctx), settings: ctx.settings, people: peopleOptions(ctx) };
}
