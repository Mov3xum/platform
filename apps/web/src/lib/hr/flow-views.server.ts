import 'server-only';
import {
  HR_CHECKLIST_KIND_LABELS,
  HR_DOCUMENT_KIND_LABELS,
  HR_DOCUMENT_STATUS_LABELS,
  HR_REVIEW_STATUS_LABELS,
  WORK_ENV_KIND_META,
  WORK_ENV_SEVERITY_LABELS,
  WORK_ENV_STATUS_LABELS,
  canConfirmReview,
  canTickChecklistItem,
  checklistItemDue,
  checklistProgress,
  hrDocumentStatus,
  policyAckState,
  reviewOverview,
  reviewRole,
  summarizePayrollRows,
  summarizeWorkEnv,
  workEnvNeedsAuthorityCheck,
  type HrChecklistKind,
  type HrChecklistOwner,
  type HrChecklistTemplate,
  type HrDocumentStatus,
  type HrPolicy,
  type HrReview,
  type HrReviewOverviewRow,
  type HrReviewQuestion,
  type HrReviewStatus,
  type PayrollRow,
  type PolicyAckState,
  type WorkEnvKind,
  type WorkEnvReport,
  type WorkEnvSeverity,
  type WorkEnvStatus,
  type WorkEnvSummary
} from '@platform/shared';
import { chatMarkdownToHtml } from '@/lib/safe-html';
import { personName, type HrContext } from './core.server';
import {
  canHandleWorkEnv,
  loadChecklistRuns,
  loadChecklistTemplates,
  loadDocuments,
  loadPolicies,
  loadPolicyAcks,
  loadWorkEnvReports
} from './flows.server';
import { loadMyReviews, loadPayroll, loadReviewMeta } from './reviews.server';
import { accessView, peopleOptions, type HrAccessView, type PersonOption } from './views.server';

/**
 * Personal (CLAUDE.md § 72) — vyerna för policyer, checklistor, dokument,
 * arbetsmiljö, medarbetarsamtal och löneunderlag. Varje funktion lämnar bara
 * det den inloggade får se.
 */

// ─── Policyer ────────────────────────────────────────────────────────────

export interface PolicyView {
  id: string;
  title: string;
  summary: string;
  body: string;
  /** Texten som HTML — byggd av lib/safe-html (escapad). */
  bodyHtml: string;
  linkUrl: string;
  version: number;
  requiresAck: boolean;
  active: boolean;
  updated: string;
  state: PolicyAckState;
  ackedAt: string;
  /** Bara HR: hur många i registret som bekräftat gällande version. */
  ackedCount: number | null;
  missingNames: string[];
}

export interface PoliciesView {
  access: HrAccessView;
  policies: PolicyView[];
  employees: number;
  toAck: number;
}

export async function loadPoliciesView(ctx: HrContext): Promise<PoliciesView> {
  const [policies, acks] = await Promise.all([loadPolicies(ctx), loadPolicyAcks(ctx, ctx.isHr ? 'all' : 'own')]);
  const own = acks.filter((a) => a.user === ctx.viewer.id);
  const registerIds = ctx.records.map((r) => r.user);
  const views = policies.map((p: HrPolicy): PolicyView => {
    const state = policyAckState(p, own);
    const mine = own.find((a) => a.policy === p.id && a.version === p.version);
    let ackedCount: number | null = null;
    let missingNames: string[] = [];
    if (ctx.isHr && p.requiresAck) {
      const done = new Set(acks.filter((a) => a.policy === p.id && a.version === p.version).map((a) => a.user));
      ackedCount = registerIds.filter((id) => done.has(id)).length;
      missingNames = registerIds.filter((id) => !done.has(id)).map((id) => personName(ctx, id));
    }
    return {
      id: p.id,
      title: p.title,
      summary: p.summary,
      body: p.body,
      bodyHtml: p.body ? chatMarkdownToHtml(p.body) : '',
      linkUrl: p.linkUrl,
      version: p.version,
      requiresAck: p.requiresAck,
      active: p.active,
      updated: p.updated,
      state,
      ackedAt: mine?.ackedAt ?? '',
      ackedCount,
      missingNames
    };
  });
  return {
    access: accessView(ctx),
    policies: views,
    employees: registerIds.length,
    toAck: views.filter((p) => p.active && (p.state === 'missing' || p.state === 'outdated')).length
  };
}

// ─── Checklistor ─────────────────────────────────────────────────────────

export interface ChecklistItemView {
  id: string;
  title: string;
  description: string;
  owner: HrChecklistOwner;
  due: string;
  overdue: boolean;
  done: boolean;
  doneByName: string;
  canTick: boolean;
}

export interface ChecklistRunView {
  id: string;
  userId: string;
  userName: string;
  mine: boolean;
  kind: HrChecklistKind;
  kindLabel: string;
  title: string;
  anchorDate: string;
  status: 'active' | 'completed';
  done: number;
  total: number;
  pct: number;
  /** Punkter den inloggade själv ska bocka av och som återstår. */
  myOpen: number;
  items: ChecklistItemView[];
}

export interface ChecklistsView {
  today: string;
  access: HrAccessView;
  runs: ChecklistRunView[];
  templates: HrChecklistTemplate[];
  /** Personer den inloggade får starta en checklista för. */
  people: PersonOption[];
}

export async function loadChecklistsView(ctx: HrContext): Promise<ChecklistsView> {
  const canStart = ctx.isHr || ctx.reports.length > 0;
  const [runs, templates] = await Promise.all([
    loadChecklistRuns(ctx),
    canStart ? loadChecklistTemplates(ctx) : Promise.resolve([] as HrChecklistTemplate[])
  ]);
  const views = runs
    .map((run): ChecklistRunView => {
      const who = { isEmployee: run.user === ctx.viewer.id, isManager: ctx.reports.includes(run.user), isHr: ctx.isHr };
      const progress = checklistProgress(run.items);
      const items = run.items.map((item): ChecklistItemView => {
        const due = checklistItemDue(run.anchorDate, item.dueDays);
        return {
          id: item.id,
          title: item.title,
          description: item.description,
          owner: item.owner,
          due,
          overdue: !item.done && !!due && due < ctx.today,
          done: item.done,
          doneByName: item.doneBy ? personName(ctx, item.doneBy) : '',
          canTick: canTickChecklistItem(item, who)
        };
      });
      const myOwner: HrChecklistOwner | null = who.isEmployee ? 'employee' : who.isManager ? 'manager' : who.isHr ? 'hr' : null;
      return {
        id: run.id,
        userId: run.user,
        userName: personName(ctx, run.user),
        mine: who.isEmployee,
        kind: run.kind,
        kindLabel: HR_CHECKLIST_KIND_LABELS[run.kind],
        title: run.title,
        anchorDate: run.anchorDate,
        status: run.status,
        ...progress,
        myOpen: run.items.filter((i) => !i.done && i.owner === myOwner).length,
        items
      };
    })
    .sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || b.anchorDate.localeCompare(a.anchorDate));
  const all = peopleOptions(ctx).filter((p) => ctx.recordByUser.has(p.id));
  return {
    today: ctx.today,
    access: accessView(ctx),
    runs: views,
    templates: ctx.isHr ? templates : templates.filter((t) => t.active),
    people: ctx.isHr ? all : all.filter((p) => ctx.reports.includes(p.id))
  };
}

// ─── Personaldokument ────────────────────────────────────────────────────

export interface SignatureView {
  name: string;
  at: string;
}

export interface DocumentView {
  id: string;
  userId: string;
  userName: string;
  mine: boolean;
  title: string;
  kindLabel: string;
  filename: string;
  sizeBytes: number;
  created: string;
  status: HrDocumentStatus;
  statusLabel: string;
  employeeSignature: SignatureView | null;
  employerSignature: SignatureView | null;
  requiresEmployeeSignature: boolean;
  requiresEmployerSignature: boolean;
  canSignAsEmployee: boolean;
  canSignAsEmployer: boolean;
  canDelete: boolean;
}

export interface DocumentsView {
  access: HrAccessView;
  documents: DocumentView[];
  people: PersonOption[];
  toSign: number;
}

export async function loadDocumentsView(ctx: HrContext): Promise<DocumentsView> {
  const docs = await loadDocuments(ctx);
  const views = docs.map((d): DocumentView => {
    const status = hrDocumentStatus(d);
    const mine = d.user === ctx.viewer.id;
    return {
      id: d.id,
      userId: d.user,
      userName: personName(ctx, d.user),
      mine,
      title: d.title,
      kindLabel: HR_DOCUMENT_KIND_LABELS[d.kind],
      filename: d.filename,
      sizeBytes: d.sizeBytes,
      created: d.created,
      status,
      statusLabel: HR_DOCUMENT_STATUS_LABELS[status],
      employeeSignature: d.employeeSignature ? { name: d.employeeSignature.name, at: d.employeeSignature.at } : null,
      employerSignature: d.employerSignature ? { name: d.employerSignature.name, at: d.employerSignature.at } : null,
      requiresEmployeeSignature: d.requiresEmployeeSignature,
      requiresEmployerSignature: d.requiresEmployerSignature,
      canSignAsEmployee: mine && d.requiresEmployeeSignature && !d.employeeSignature,
      canSignAsEmployer: ctx.isHr && !mine && d.requiresEmployerSignature && !d.employerSignature,
      canDelete: ctx.isHr && !d.employeeSignature && !d.employerSignature
    };
  });
  return {
    access: accessView(ctx),
    documents: views,
    people: ctx.isHr ? peopleOptions(ctx) : [],
    toSign: views.filter((d) => d.canSignAsEmployee || d.canSignAsEmployer).length
  };
}

// ─── Arbetsmiljö ─────────────────────────────────────────────────────────

export interface WorkEnvView {
  id: string;
  kind: WorkEnvKind;
  kindLabel: string;
  icon: string;
  severity: WorkEnvSeverity;
  severityLabel: string;
  status: WorkEnvStatus;
  statusLabel: string;
  occurredOn: string;
  location: string;
  title: string;
  description: string;
  immediateAction: string;
  investigation: string;
  actions: string;
  responsible: string;
  responsibleName: string;
  dueDate: string;
  overdue: boolean;
  authorityReported: boolean;
  authorityNote: string;
  authorityCheck: boolean;
  reporterName: string;
  mine: boolean;
  created: string;
}

export interface WorkEnvPageView {
  today: string;
  access: HrAccessView;
  canHandle: boolean;
  reports: WorkEnvView[];
  summary: WorkEnvSummary | null;
  people: PersonOption[];
}

function toWorkEnvView(ctx: HrContext, r: WorkEnvReport): WorkEnvView {
  const meta = WORK_ENV_KIND_META[r.kind];
  return {
    id: r.id,
    kind: r.kind,
    kindLabel: meta.label,
    icon: meta.icon,
    severity: r.severity,
    severityLabel: WORK_ENV_SEVERITY_LABELS[r.severity],
    status: r.status,
    statusLabel: WORK_ENV_STATUS_LABELS[r.status],
    occurredOn: r.occurredOn,
    location: r.location,
    title: r.title,
    description: r.description,
    immediateAction: r.immediateAction,
    investigation: r.investigation,
    actions: r.actions,
    responsible: r.responsible,
    responsibleName: r.responsible ? personName(ctx, r.responsible) : '',
    dueDate: r.dueDate,
    overdue: r.status !== 'closed' && !!r.dueDate && r.dueDate < ctx.today,
    authorityReported: r.authorityReported,
    authorityNote: r.authorityNote,
    authorityCheck: workEnvNeedsAuthorityCheck(r),
    reporterName: r.anonymous || !r.reporter ? 'Anonym' : personName(ctx, r.reporter),
    mine: !!r.reporter && r.reporter === ctx.viewer.id,
    created: r.created
  };
}

export async function loadWorkEnvView(ctx: HrContext): Promise<WorkEnvPageView> {
  const reports = await loadWorkEnvReports(ctx);
  const canHandle = canHandleWorkEnv(ctx);
  return {
    today: ctx.today,
    access: accessView(ctx),
    canHandle,
    reports: reports.map((r) => toWorkEnvView(ctx, r)),
    summary: canHandle ? summarizeWorkEnv(reports, Number(ctx.today.slice(0, 4)), ctx.today) : null,
    people: canHandle ? peopleOptions(ctx) : []
  };
}

// ─── Medarbetarsamtal ────────────────────────────────────────────────────

export interface ReviewView {
  id: string;
  role: 'employee' | 'manager';
  otherName: string;
  employeeName: string;
  managerName: string;
  title: string;
  scheduledOn: string;
  status: HrReviewStatus;
  statusLabel: string;
  questions: HrReviewQuestion[];
  answers: Record<string, string>;
  shared: boolean;
  managerNotes: string;
  summary: string;
  agreements: string;
  heldOn: string;
  confirmedOn: string;
  canConfirm: boolean;
}

export interface ReviewOverviewView extends HrReviewOverviewRow {
  name: string;
  managerName: string;
}

export interface ReviewsView {
  today: string;
  access: HrAccessView;
  reviews: ReviewView[];
  /** Personer den inloggade får boka samtal med. */
  people: PersonOption[];
  /** Bara HR: att och när — aldrig innehåll. */
  overview: ReviewOverviewView[];
}

function toReviewView(ctx: HrContext, r: HrReview): ReviewView | null {
  const role = reviewRole(r, ctx.viewer.id);
  if (role === 'none') return null;
  return {
    id: r.id,
    role,
    otherName: personName(ctx, role === 'employee' ? r.manager : r.user),
    employeeName: personName(ctx, r.user),
    managerName: personName(ctx, r.manager),
    title: r.title,
    scheduledOn: r.scheduledOn,
    status: r.status,
    statusLabel: HR_REVIEW_STATUS_LABELS[r.status],
    questions: r.questions,
    answers: r.employeeAnswers,
    shared: r.employeeShared,
    managerNotes: r.managerNotes,
    summary: r.summary,
    agreements: r.agreements,
    heldOn: r.heldAt.slice(0, 10),
    confirmedOn: r.employeeConfirmedAt.slice(0, 10),
    canConfirm: canConfirmReview(r, role)
  };
}

export async function loadReviewsView(ctx: HrContext): Promise<ReviewsView> {
  const [mine, meta] = await Promise.all([loadMyReviews(ctx), loadReviewMeta(ctx)]);
  const reviews = mine
    .map((r) => toReviewView(ctx, r))
    .filter((r): r is ReviewView => r !== null)
    .sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || b.scheduledOn.localeCompare(a.scheduledOn));
  const inRegister = peopleOptions(ctx).filter((p) => ctx.recordByUser.has(p.id) && p.id !== ctx.viewer.id);
  const overview = ctx.isHr
    ? reviewOverview(
        meta,
        ctx.records.map((r) => r.user)
      ).map((row) => ({
        ...row,
        name: personName(ctx, row.user),
        managerName: ctx.recordByUser.get(row.user)?.manager ? personName(ctx, ctx.recordByUser.get(row.user)!.manager) : ''
      }))
    : [];
  return {
    today: ctx.today,
    access: accessView(ctx),
    reviews,
    people: ctx.isHr ? inRegister : inRegister.filter((p) => ctx.reports.includes(p.id)),
    overview
  };
}

// ─── Löneunderlag ────────────────────────────────────────────────────────

export interface PayrollView {
  from: string;
  to: string;
  rows: PayrollRow[];
  summary: { people: number; absenceDays: number; wellnessSek: number };
  payrollSystem: string;
  error: string | null;
}

/** Föregående kalendermånad — den period lönen oftast gäller. */
export function defaultPayrollPeriod(today: string): { from: string; to: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const last = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  const mm = String(prevMonth).padStart(2, '0');
  return { from: `${prevYear}-${mm}-01`, to: `${prevYear}-${mm}-${String(last).padStart(2, '0')}` };
}

export async function loadPayrollView(ctx: HrContext, from?: string, to?: string): Promise<PayrollView | null> {
  if (!ctx.isHr) return null;
  const fallback = defaultPayrollPeriod(ctx.today);
  const period = { from: from || fallback.from, to: to || fallback.to };
  const result = await loadPayroll(ctx, period.from, period.to);
  const rows = result.ok ? result.value.rows : [];
  return {
    ...period,
    rows,
    summary: summarizePayrollRows(rows),
    payrollSystem: ctx.settings.payrollSystem,
    error: result.ok ? null : result.error
  };
}

// ─── Översiktens lägesrader ──────────────────────────────────────────────

export interface PartStatus {
  text: string;
  /** Antal saker som väntar på den inloggade. */
  todo: number;
}

/**
 * En rad per del för översiktens kort. Varje del läses för sig och ett fel i
 * en del ger bara en tom rad — översikten ska alltid gå att öppna.
 */
export async function loadPartStatuses(ctx: HrContext): Promise<Record<string, PartStatus>> {
  const out: Record<string, PartStatus> = {};
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const tasks: Array<Promise<void>> = [
    loadPoliciesView(ctx).then((v) => {
      const active = v.policies.filter((p) => p.active).length;
      out.policyer = {
        text: v.toAck > 0 ? `${plural(v.toAck, 'policy', 'policyer')} att bekräfta` : plural(active, 'policy', 'policyer'),
        todo: v.toAck
      };
    }),
    loadChecklistRuns(ctx).then((runs) => {
      const active = runs.filter((r) => r.status === 'active');
      let mine = 0;
      for (const run of active) {
        const owner = run.user === ctx.viewer.id ? 'employee' : ctx.reports.includes(run.user) ? 'manager' : ctx.isHr ? 'hr' : null;
        mine += run.items.filter((i) => !i.done && i.owner === owner).length;
      }
      out.introduktion = {
        text: mine > 0 ? `${plural(mine, 'punkt', 'punkter')} väntar på dig` : active.length > 0 ? `${active.length} pågår` : 'Inget pågår',
        todo: mine
      };
    }),
    loadDocumentsView(ctx).then((v) => {
      out.dokument = {
        text: v.toSign > 0 ? `${plural(v.toSign, 'dokument', 'dokument')} att signera` : plural(v.documents.length, 'dokument', 'dokument'),
        todo: v.toSign
      };
    }),
    loadWorkEnvReports(ctx).then((reports) => {
      const open = reports.filter((r) => r.status !== 'closed').length;
      const handle = canHandleWorkEnv(ctx);
      out.arbetsmiljo = {
        text: open > 0 ? `${plural(open, 'öppen rapport', 'öppna rapporter')}` : handle ? 'Inga öppna rapporter' : 'Rapportera tillbud och risker',
        todo: handle ? reports.filter((r) => r.status === 'reported').length : 0
      };
    }),
    loadMyReviews(ctx).then((reviews) => {
      const todo = reviews.filter((r) => {
        const role = reviewRole(r, ctx.viewer.id);
        return (role === 'employee' && (r.status === 'held' || (r.status === 'planned' && !r.employeeShared))) || false;
      }).length;
      const planned = reviews.filter((r) => r.status === 'planned').length;
      out.samtal = {
        text: todo > 0 ? `${plural(todo, 'samtal', 'samtal')} väntar på dig` : planned > 0 ? `${planned} planerade` : 'Inget samtal bokat',
        todo
      };
    })
  ];
  await Promise.all(tasks.map((t) => t.catch(() => undefined)));
  return out;
}
