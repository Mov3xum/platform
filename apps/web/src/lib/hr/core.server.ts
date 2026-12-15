import 'server-only';
import type PocketBase from 'pocketbase';
import {
  HR_LEAD_ROLES,
  HR_STAFF_ROLES,
  canUseHr,
  isHrId,
  isHrLead,
  isHrManager,
  normalizeEmployeeRecord,
  normalizeHrSettings,
  stockholmDateKey,
  validateEmployeeInput,
  validateHrSettingsInput,
  type EmployeeRecord,
  type HrSettings,
  type NotificationKind,
  type Role
} from '@platform/shared';
import { getSuperuserPb } from '@/lib/integrations/credentials';
import { logAgentAction } from '@/lib/core/write/audit';
import { emitNotification } from '@/lib/notifications-server';
import { describePbError } from '@/lib/pb-error';

/**
 * Personal (CLAUDE.md § 72) — kärnan i lagret.
 *
 * Kollektionernas ALLA API-regler är null. Allt läses och skrivs med den
 * cachade superusern EFTER att åtkomsten prövats här: personen själv,
 * närmaste chef (`employee_records.manager`) eller en utpekad HR-ansvarig
 * (`hr_settings.hr_managers`). Rollen admin ger INTE åtkomst till
 * personaldata — ledningen utser HR-ansvariga, och det loggas.
 *
 * Loggar och audit-rader bär id, status och antal — aldrig namn, typ av
 * frånvaro, datum, belopp eller fritext.
 */

export const HR_MIGRATION_HINT =
  'Personalmodulen saknas i databasen — kör migration 1700000239 (eller workflowen "Sync PocketBase").';
const NO_SUPERUSER =
  'Servern kan inte hantera personaldata: POCKETBASE_SUPERUSER_EMAIL/PASSWORD saknas på web-appen.';
const SUPERUSER_DENIED =
  'Servern kunde inte logga in mot databasen just nu. Försök igen om en minut.';

export type HrStoreResult<T> = { ok: true; value: T } | { ok: false; error: string; status: number };

export function hrOk<T>(value: T): HrStoreResult<T> {
  return { ok: true, value };
}

export function hrFail<T = never>(error: string, status = 400): HrStoreResult<T> {
  return { ok: false, error, status };
}

export interface HrViewer {
  id: string;
  tenant: string;
  roles: Role[];
}

/** En kollega så som modulen visar den: aldrig e-post. */
export interface HrPerson {
  id: string;
  name: string;
  title: string;
  isLead: boolean;
}

export interface HrContext {
  pb: PocketBase;
  viewer: HrViewer;
  /** Dagens datum i svensk tid. */
  today: string;
  settings: HrSettings;
  settingsId: string | null;
  /** Movexums personal i tenanten. */
  people: Map<string, HrPerson>;
  records: EmployeeRecord[];
  recordByUser: Map<string, EmployeeRecord>;
  /** Den inloggades egen rad i registret (null = inte upplagd). */
  me: EmployeeRecord | null;
  isHr: boolean;
  isLead: boolean;
  /** Användar-id för dem den inloggade är närmaste chef för. */
  reports: string[];
  /** Ledningen (admin/incubator_lead) — sista utväg när ingen annan kan besluta. */
  leadIds: string[];
}

export function statusOf(err: unknown): number {
  const s = (err as { status?: unknown })?.status;
  return typeof s === 'number' ? s : 0;
}

/** PocketBase-datum för en datumnyckel. */
export function pbDate(key: string): string {
  return key ? `${key} 00:00:00.000Z` : '';
}

export function nowIso(): string {
  return new Date().toISOString().replace('T', ' ');
}

/** Fel från PocketBase → ett besked till användaren. Loggen bär status och fältnycklar. */
export function hrDbError(where: string, err: unknown): HrStoreResult<never> {
  const status = statusOf(err);
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  console.error(`[hr] ${where} failed`, { status, fields: data ? Object.keys(data) : [] });
  if (status === 404) return hrFail(HR_MIGRATION_HINT, 503);
  return hrFail(describePbError(err, 'Det gick inte att spara. Försök igen.'), 500);
}

async function loadPeople(pb: PocketBase, tenant: string): Promise<{ people: Map<string, HrPerson>; leadIds: string[] }> {
  const rows = await pb.collection('users').getFullList<{
    id: string;
    display_name?: string;
    email?: string;
    title?: string;
    roles?: Role[];
  }>({
    filter: pb.filter('tenant = {:tenant}', { tenant }),
    fields: 'id,display_name,email,title,roles',
    sort: 'display_name',
    batch: 200
  });
  const people = new Map<string, HrPerson>();
  const leadIds: string[] = [];
  for (const u of rows) {
    const roles = Array.isArray(u.roles) ? u.roles : [];
    if (!roles.some((r) => HR_STAFF_ROLES.includes(r))) continue;
    const isLead = roles.some((r) => HR_LEAD_ROLES.includes(r));
    people.set(u.id, {
      id: u.id,
      name: (u.display_name || '').trim() || (u.email ? u.email.split('@')[0] : 'Kollega'),
      title: (u.title || '').trim(),
      isLead
    });
    if (isLead) leadIds.push(u.id);
  }
  return { people, leadIds };
}

async function loadSettingsRow(pb: PocketBase, tenant: string): Promise<{ settings: HrSettings; id: string | null }> {
  try {
    const row = await pb
      .collection('hr_settings')
      .getFirstListItem<Record<string, unknown>>(pb.filter('tenant = {:tenant}', { tenant }));
    return { settings: normalizeHrSettings(row), id: String(row.id) };
  } catch (err) {
    if (statusOf(err) === 404) return { settings: normalizeHrSettings(null), id: null };
    throw err;
  }
}

/**
 * Läser det som varje sida och åtgärd behöver. Returnerar ett fel i stället
 * för att kasta: saknad superuser (503), saknad roll (403), saknat schema (503).
 */
export async function loadHrContext(viewer: HrViewer): Promise<HrStoreResult<HrContext>> {
  if (!viewer.tenant || !canUseHr(viewer.roles)) return hrFail('Åtkomst nekad.', 403);
  const su = await getSuperuserPb();
  if (!su.ok) return hrFail(su.reason === 'missing_credentials' ? NO_SUPERUSER : SUPERUSER_DENIED, 503);
  const pb = su.pb;
  try {
    const [{ people, leadIds }, settingsRow, recordRows] = await Promise.all([
      loadPeople(pb, viewer.tenant),
      loadSettingsRow(pb, viewer.tenant),
      pb.collection('employee_records').getFullList<Record<string, unknown>>({
        filter: pb.filter('tenant = {:tenant}', { tenant: viewer.tenant }),
        batch: 200
      })
    ]);
    // Bara personer som fortfarande är personal i tenanten.
    const records = recordRows.map(normalizeEmployeeRecord).filter((r) => people.has(r.user));
    const recordByUser = new Map(records.map((r) => [r.user, r]));
    // HR-ansvariga som inte längre är personal räknas inte.
    const settings: HrSettings = {
      ...settingsRow.settings,
      hrManagers: settingsRow.settings.hrManagers.filter((id) => people.has(id))
    };
    return hrOk({
      pb,
      viewer,
      today: stockholmDateKey(new Date()),
      settings,
      settingsId: settingsRow.id,
      people,
      records,
      recordByUser,
      me: recordByUser.get(viewer.id) ?? null,
      isHr: isHrManager(settings, viewer.id),
      isLead: isHrLead(viewer.roles),
      reports: records.filter((r) => r.manager === viewer.id).map((r) => r.user),
      leadIds
    });
  } catch (err) {
    const status = statusOf(err);
    console.error('[hr] context failed', { status });
    if (status === 404) return hrFail(HR_MIGRATION_HINT, 503);
    return hrFail('Personaldata kunde inte läsas just nu. Försök igen.', 503);
  }
}

/** Får den inloggade se personens uppgifter? Personen själv, närmaste chef eller HR. */
export function canSeePerson(ctx: HrContext, userId: string): boolean {
  return ctx.isHr || userId === ctx.viewer.id || ctx.reports.includes(userId);
}

export function personName(ctx: HrContext, userId: string): string {
  return ctx.people.get(userId)?.name ?? 'Tidigare kollega';
}

/** PII-fri audit-rad. `after` får bara bära status, antal och fältnycklar. */
export async function hrAudit(
  ctx: HrContext,
  action: 'create' | 'update',
  collection: string,
  recordId: string,
  field?: string,
  after?: Record<string, unknown>
): Promise<void> {
  await logAgentAction(ctx.pb, {
    actor: { kind: 'user', id: ctx.viewer.id, tenant: ctx.viewer.tenant, roles: ctx.viewer.roles },
    action_type: action,
    collection,
    record_id: recordId,
    field,
    after_value: after
  });
}

/** Notis till kollegor. Kastar aldrig; den som utförde handlingen får ingen. */
export async function hrNotify(
  ctx: HrContext,
  kind: NotificationKind,
  recipients: string[],
  payload: { title: string; snippet?: string; href: string },
  entity?: { type: string; id: string },
  /** Anonym avsändare: notisen bär inte vem som utlöste den. */
  opts: { anonymous?: boolean } = {}
): Promise<void> {
  if (recipients.length === 0) return;
  try {
    await emitNotification({
      tenant: ctx.viewer.tenant,
      recipients,
      kind,
      actorId: opts.anonymous ? undefined : ctx.viewer.id,
      entity: entity ?? null,
      payload
    });
  } catch (err) {
    console.error('[hr] notify failed', { kind, status: statusOf(err) });
  }
}

// ─── Inställningar ───────────────────────────────────────────────────────

/** HR-ansvariga och ledningen får ändra inställningarna. */
export function canManageHrSettings(ctx: HrContext): boolean {
  return ctx.isHr || ctx.isLead;
}

export async function saveHrSettings(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<HrSettings>> {
  if (!canManageHrSettings(ctx)) return hrFail('Bara HR-ansvariga och ledningen får ändra inställningarna.', 403);
  const parsed = validateHrSettingsInput(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const next = parsed.value;
  const unknown = next.hrManagers.filter((id) => !ctx.people.has(id));
  if (unknown.length > 0) return hrFail('En HR-ansvarig måste vara Movexum-personal i organisationen.');
  const payload = {
    tenant: ctx.viewer.tenant,
    hr_managers: next.hrManagers,
    vacation_days_default: next.vacationDaysDefault,
    vacation_year_start_month: next.vacationYearStartMonth,
    wellness_amount_sek: next.wellnessAmountSek,
    wellness_info: next.wellnessInfo,
    payroll_system: next.payrollSystem,
    updated_by: ctx.viewer.id
  };
  try {
    const row = ctx.settingsId
      ? await ctx.pb.collection('hr_settings').update(ctx.settingsId, payload)
      : await ctx.pb.collection('hr_settings').create(payload);
    const before = [...ctx.settings.hrManagers].sort().join(',');
    const after = [...next.hrManagers].sort().join(',');
    await hrAudit(ctx, ctx.settingsId ? 'update' : 'create', 'hr_settings', String(row.id), 'settings', {
      hr_managers: next.hrManagers.length,
      hr_managers_changed: before !== after,
      vacation_days_default: next.vacationDaysDefault,
      vacation_year_start_month: next.vacationYearStartMonth,
      wellness_amount_sek: next.wellnessAmountSek
    });
    return hrOk(next);
  } catch (err) {
    return hrDbError('settings save', err);
  }
}

// ─── Personalregistret ───────────────────────────────────────────────────

export async function saveEmployee(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<EmployeeRecord>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga får ändra personalregistret.', 403);
  const parsed = validateEmployeeInput(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  if (!ctx.people.has(input.user)) return hrFail('Personen finns inte bland Movexums personal i plattformen.');
  if (input.manager && !ctx.people.has(input.manager)) return hrFail('Chefen finns inte bland Movexums personal.');
  // En kedja av chefer får inte gå runt i en cirkel.
  let hop = input.manager;
  for (let i = 0; i < 20 && hop; i++) {
    if (hop === input.user) return hrFail('Chefskedjan går i en cirkel. Välj en annan chef.');
    hop = ctx.recordByUser.get(hop)?.manager ?? '';
  }
  const existing = ctx.recordByUser.get(input.user) ?? null;
  const payload = {
    tenant: ctx.viewer.tenant,
    user: input.user,
    employment_type: input.employmentType,
    start_date: pbDate(input.startDate),
    end_date: pbDate(input.endDate),
    employment_pct: input.employmentPct,
    manager: input.manager,
    vacation_days_per_year: input.vacationDaysPerYear,
    vacation_years: input.vacationYears
  };
  try {
    const row = existing
      ? await ctx.pb.collection('employee_records').update<Record<string, unknown>>(existing.id, payload)
      : await ctx.pb
          .collection('employee_records')
          .create<Record<string, unknown>>({ ...payload, created_by: ctx.viewer.id });
    await hrAudit(ctx, existing ? 'update' : 'create', 'employee_records', String(row.id), 'record', {
      has_manager: !!input.manager,
      vacation_years: Object.keys(input.vacationYears).length
    });
    return hrOk(normalizeEmployeeRecord(row));
  } catch (err) {
    return hrDbError('employee save', err);
  }
}

/** Tar bort en felaktigt upplagd person ur registret. Frånvaro och kvitton måste vara tomma. */
export async function removeEmployee(ctx: HrContext, userId: unknown): Promise<HrStoreResult<null>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga får ändra personalregistret.', 403);
  if (!isHrId(userId)) return hrFail('Ogiltig person.');
  const record = ctx.recordByUser.get(userId);
  if (!record) return hrFail('Personen finns inte i registret.', 404);
  try {
    const filter = ctx.pb.filter('tenant = {:tenant} && user = {:user}', { tenant: ctx.viewer.tenant, user: userId });
    const [abs, claims] = await Promise.all([
      ctx.pb.collection('absence_requests').getList(1, 1, { filter, fields: 'id' }),
      ctx.pb.collection('wellness_claims').getList(1, 1, { filter, fields: 'id' })
    ]);
    if (abs.totalItems > 0 || claims.totalItems > 0) {
      return hrFail('Personen har registrerad frånvaro eller friskvård. Sätt ett slutdatum i stället för att ta bort.');
    }
    if (ctx.records.some((r) => r.manager === userId)) {
      return hrFail('Personen är chef för andra. Byt chef på dem först.');
    }
    await ctx.pb.collection('employee_records').delete(record.id);
    await hrAudit(ctx, 'update', 'employee_records', record.id, 'record', { deleted: true });
    return hrOk(null);
  } catch (err) {
    return hrDbError('employee remove', err);
  }
}

/** Läser alla rader i en kollektion för tenanten (med tak). */
export async function listTenantRows(
  ctx: HrContext,
  collection: string,
  opts: { filter?: string; params?: Record<string, unknown>; sort?: string; max?: number } = {}
): Promise<Record<string, unknown>[]> {
  const max = opts.max ?? 5000;
  const filter = opts.filter
    ? ctx.pb.filter(`tenant = {:tenant} && (${opts.filter})`, { tenant: ctx.viewer.tenant, ...(opts.params ?? {}) })
    : ctx.pb.filter('tenant = {:tenant}', { tenant: ctx.viewer.tenant });
  const out: Record<string, unknown>[] = [];
  for (let page = 1; out.length < max; page++) {
    const res = await ctx.pb
      .collection(collection)
      .getList<Record<string, unknown>>(page, 500, { filter, sort: opts.sort ?? '-created', skipTotal: true });
    out.push(...res.items);
    if (res.items.length < 500) break;
  }
  return out.slice(0, max);
}

/** Läser en rad och kontrollerar att den hör till tenanten. */
export async function getTenantRow(
  ctx: HrContext,
  collection: string,
  id: unknown
): Promise<Record<string, unknown> | null> {
  if (!isHrId(id)) return null;
  try {
    const row = await ctx.pb.collection(collection).getOne<Record<string, unknown>>(id);
    return String(row.tenant) === ctx.viewer.tenant ? row : null;
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
}
