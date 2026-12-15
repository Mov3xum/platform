import 'server-only';
import {
  buildPayrollRows,
  canConfirmReview,
  isHrId,
  normalizeAbsence,
  normalizeHrReview,
  normalizeReviewAnswers,
  normalizeWellnessClaim,
  reviewForRole,
  reviewRole,
  validatePayrollPeriod,
  validateReviewCreate,
  validateReviewManagerUpdate,
  type HrReview,
  type PayrollRow
} from '@platform/shared';
import { withDistributedLock } from '@/lib/distributed-lock';
import {
  getTenantRow,
  hrAudit,
  hrDbError,
  hrFail,
  hrNotify,
  hrOk,
  listTenantRows,
  nowIso,
  pbDate,
  personName,
  type HrContext,
  type HrStoreResult
} from './core.server';

/**
 * Personal (CLAUDE.md § 72) — medarbetarsamtal och löneunderlag.
 *
 * Ett samtals innehåll läses bara av medarbetaren och chefen. HR ser att och
 * när ett samtal hållits (`loadReviewMeta`) — aldrig vad som sagts. Loggar
 * och audit bär status, aldrig text.
 */

// ─── Medarbetarsamtal ────────────────────────────────────────────────────

/** Samtal där den inloggade är medarbetare eller chef — redan tvättade för rollen. */
export async function loadMyReviews(ctx: HrContext): Promise<HrReview[]> {
  const rows = await listTenantRows(ctx, 'hr_reviews', {
    filter: 'user = {:me} || manager = {:me}',
    params: { me: ctx.viewer.id },
    max: 1000
  });
  const out: HrReview[] = [];
  for (const row of rows) {
    const review = normalizeHrReview(row);
    const visible = reviewForRole(review, reviewRole(review, ctx.viewer.id));
    if (visible) out.push(visible);
  }
  return out;
}

/** Bara det HR får se: vem, status och datum. Innehållet nollas här, inte i vyn. */
export async function loadReviewMeta(ctx: HrContext): Promise<HrReview[]> {
  if (!ctx.isHr) return [];
  const rows = await listTenantRows(ctx, 'hr_reviews', { max: 5000 });
  return rows.map((row) => ({
    ...normalizeHrReview(row),
    questions: [],
    employeeAnswers: {},
    managerNotes: '',
    summary: '',
    agreements: ''
  }));
}

export async function createReview(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<HrReview>> {
  const parsed = validateReviewCreate(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  const record = ctx.recordByUser.get(input.user);
  if (!record) return hrFail('Personen finns inte i personalregistret.');
  if (input.user === ctx.viewer.id) return hrFail('Du kan inte boka ett medarbetarsamtal med dig själv.');
  const isManager = ctx.reports.includes(input.user);
  if (!isManager && !ctx.isHr) return hrFail('Du kan bara boka samtal med dem du är chef för.', 403);
  // HR bokar åt chefen. Saknar personen chef i registret håller HR samtalet.
  const manager = isManager ? ctx.viewer.id : record.manager || ctx.viewer.id;
  try {
    const row = await ctx.pb.collection('hr_reviews').create<Record<string, unknown>>({
      tenant: ctx.viewer.tenant,
      user: input.user,
      manager,
      title: input.title,
      scheduled_on: pbDate(input.scheduledOn),
      status: 'planned',
      questions: input.questions,
      employee_answers: {},
      employee_shared: false,
      created_by: ctx.viewer.id
    });
    const review = normalizeHrReview(row);
    await hrAudit(ctx, 'create', 'hr_reviews', review.id, 'status', { status: 'planned' });
    await hrNotify(
      ctx,
      'hr_review',
      [input.user, manager],
      { title: 'Medarbetarsamtal bokat', snippet: 'Förbered dig genom att svara på frågorna.', href: '/personal/samtal' },
      { type: 'hr_reviews', id: review.id }
    );
    return hrOk(review);
  } catch (err) {
    return hrDbError('review create', err);
  }
}

async function withReview<T>(
  ctx: HrContext,
  id: unknown,
  fn: (review: HrReview, role: 'employee' | 'manager') => Promise<HrStoreResult<T>>
): Promise<HrStoreResult<T>> {
  if (!isHrId(id)) return hrFail('Samtalet finns inte.', 404);
  try {
    return await withDistributedLock(`hr:review:${id}`, async () => {
      const row = await getTenantRow(ctx, 'hr_reviews', id);
      if (!row) return hrFail<T>('Samtalet finns inte.', 404);
      const review = normalizeHrReview(row);
      const role = reviewRole(review, ctx.viewer.id);
      // Samma svar som för ett samtal som inte finns: ingen ska kunna se att det finns.
      if (role === 'none') return hrFail<T>('Samtalet finns inte.', 404);
      return fn(review, role);
    });
  } catch (err) {
    return hrDbError('review update', err);
  }
}

/** Medarbetarens förberedelse. Delas med chefen först när medarbetaren väljer det. */
export async function saveReviewAnswers(
  ctx: HrContext,
  raw: { id?: unknown; answers?: unknown; share?: unknown }
): Promise<HrStoreResult<null>> {
  return withReview(ctx, raw.id, async (review, role) => {
    if (role !== 'employee') return hrFail('Bara medarbetaren skriver sin förberedelse.', 403);
    if (review.status !== 'planned') return hrFail('Samtalet är redan genomfört.', 409);
    const answers = normalizeReviewAnswers(raw.answers, review.questions);
    const share = raw.share === true;
    await ctx.pb.collection('hr_reviews').update(review.id, { employee_answers: answers, employee_shared: share });
    if (share && !review.employeeShared) {
      await hrNotify(
        ctx,
        'hr_review',
        [review.manager],
        { title: `${personName(ctx, review.user)} har delat sin förberedelse`, href: '/personal/samtal' },
        { type: 'hr_reviews', id: review.id }
      );
    }
    return hrOk(null);
  });
}

export async function saveReviewManager(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<null>> {
  const parsed = validateReviewManagerUpdate(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  return withReview(ctx, raw.id, async (review, role) => {
    if (role !== 'manager') return hrFail('Bara chefen skriver sammanfattningen.', 403);
    if (review.status === 'completed') return hrFail('Samtalet är avslutat och kan inte ändras.', 409);
    const held = input.markHeld || review.status === 'held';
    await ctx.pb.collection('hr_reviews').update(review.id, {
      scheduled_on: pbDate(input.scheduledOn),
      manager_notes: input.managerNotes,
      summary: input.summary,
      agreements: input.agreements,
      status: held ? 'held' : 'planned',
      held_at: held ? review.heldAt || nowIso() : ''
    });
    if (input.markHeld && review.status === 'planned') {
      await hrAudit(ctx, 'update', 'hr_reviews', review.id, 'status', { status: 'held' });
      await hrNotify(
        ctx,
        'hr_review',
        [review.user],
        { title: 'Sammanfattningen av ditt medarbetarsamtal är klar', snippet: 'Läs igenom och bekräfta.', href: '/personal/samtal' },
        { type: 'hr_reviews', id: review.id }
      );
    }
    return hrOk(null);
  });
}

export async function confirmReview(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  return withReview(ctx, id, async (review, role) => {
    if (!canConfirmReview(review, role)) return hrFail('Samtalet kan inte bekräftas ännu.', 409);
    await ctx.pb.collection('hr_reviews').update(review.id, { status: 'completed', employee_confirmed_at: nowIso() });
    await hrAudit(ctx, 'update', 'hr_reviews', review.id, 'status', { status: 'completed' });
    await hrNotify(
      ctx,
      'hr_review',
      [review.manager],
      { title: `${personName(ctx, review.user)} har bekräftat sammanfattningen`, href: '/personal/samtal' },
      { type: 'hr_reviews', id: review.id }
    );
    return hrOk(null);
  });
}

/** Chefen kan ta bort ett samtal som inte hållits. */
export async function deleteReview(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  return withReview(ctx, id, async (review, role) => {
    if (role !== 'manager') return hrFail('Bara chefen tar bort samtalet.', 403);
    if (review.status !== 'planned') return hrFail('Ett genomfört samtal kan inte tas bort.', 409);
    await ctx.pb.collection('hr_reviews').delete(review.id);
    await hrAudit(ctx, 'update', 'hr_reviews', review.id, 'status', { deleted: true });
    return hrOk(null);
  });
}

// ─── Löneunderlag ────────────────────────────────────────────────────────

export interface PayrollResult {
  from: string;
  to: string;
  rows: PayrollRow[];
}

/**
 * Godkänd frånvaro och godkända friskvårdskvitton för en period — bara HR.
 * `audit` sätts när underlaget lämnar plattformen som fil.
 */
export async function loadPayroll(
  ctx: HrContext,
  fromRaw: unknown,
  toRaw: unknown,
  opts: { audit?: boolean } = {}
): Promise<HrStoreResult<PayrollResult>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga tar ut löneunderlag.', 403);
  const period = validatePayrollPeriod(fromRaw, toRaw);
  if (!period.ok) return hrFail(period.error);
  try {
    const [absenceRows, claimRows, users] = await Promise.all([
      listTenantRows(ctx, 'absence_requests', {
        filter: 'status = {:s} && start_date <= {:to}',
        params: { s: 'approved', to: `${period.to} 23:59:59.999Z` },
        max: 20000
      }),
      listTenantRows(ctx, 'wellness_claims', { filter: 'status = {:s}', params: { s: 'approved' }, max: 20000 }),
      ctx.pb.collection('users').getFullList<{ id: string; email?: string }>({
        filter: ctx.pb.filter('tenant = {:tenant}', { tenant: ctx.viewer.tenant }),
        fields: 'id,email',
        batch: 200
      })
    ]);
    const emails = new Map(users.map((u) => [u.id, u.email ?? '']));
    const people = new Map<string, { name: string; email: string }>();
    for (const record of ctx.records) {
      people.set(record.user, { name: personName(ctx, record.user), email: emails.get(record.user) ?? '' });
    }
    const rows = buildPayrollRows({
      from: period.from,
      to: period.to,
      today: ctx.today,
      absences: absenceRows.map(normalizeAbsence),
      claims: claimRows.map(normalizeWellnessClaim),
      people
    });
    if (opts.audit) {
      await hrAudit(ctx, 'update', 'hr_settings', ctx.settingsId ?? 'payroll', 'payroll_export', { rows: rows.length });
    }
    return hrOk({ from: period.from, to: period.to, rows });
  } catch (err) {
    return hrDbError('payroll', err);
  }
}
