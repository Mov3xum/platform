import 'server-only';
import { createHash } from 'node:crypto';
import {
  DEFAULT_HR_CHECKLISTS,
  HR_CHECKLIST_KIND_LABELS,
  HR_DOCUMENT_MAX_BYTES,
  HR_SIGN_INTENT_EMPLOYEE,
  HR_SIGN_INTENT_EMPLOYER,
  WORK_ENV_KIND_META,
  canTickChecklistItem,
  hasAnySignature,
  isDateKey,
  isHrId,
  normalizeChecklistRun,
  normalizeChecklistTemplate,
  normalizeHrDocument,
  normalizeHrPolicy,
  normalizeHrPolicyAck,
  normalizeWorkEnvReport,
  validateChecklistTemplateInput,
  validateHrDocumentInput,
  validateHrPolicyInput,
  validateHrUpload,
  validateSignerName,
  validateWorkEnvHandling,
  validateWorkEnvInput,
  type HrChecklistRun,
  type HrChecklistTemplate,
  type HrDocument,
  type HrPolicy,
  type HrPolicyAck,
  type WorkEnvReport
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
  statusOf,
  type HrContext,
  type HrStoreResult
} from './core.server';
import { fetchProtectedHrFile, safeFilename, type OpenedFile, type UploadedFile } from './wellness.server';

/**
 * Personal (CLAUDE.md § 72) — policyer, checklistor, personaldokument och
 * arbetsmiljörapporter. Åtkomsten prövas här; kollektionernas regler är null.
 */

// ─── Policyer ────────────────────────────────────────────────────────────

export async function loadPolicies(ctx: HrContext): Promise<HrPolicy[]> {
  const rows = await listTenantRows(ctx, 'hr_policies', { sort: 'sort_order', max: 300 });
  const all = rows.map(normalizeHrPolicy).sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'sv'));
  return ctx.isHr ? all : all.filter((p) => p.active);
}

/** Egna bekräftelser — eller allas, för HR:s överblick. */
export async function loadPolicyAcks(ctx: HrContext, scope: 'own' | 'all'): Promise<HrPolicyAck[]> {
  const rows =
    scope === 'all' && ctx.isHr
      ? await listTenantRows(ctx, 'hr_policy_acks', { max: 5000 })
      : await listTenantRows(ctx, 'hr_policy_acks', { filter: 'user = {:user}', params: { user: ctx.viewer.id }, max: 1000 });
  return rows.map(normalizeHrPolicyAck);
}

export async function savePolicy(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<HrPolicy>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga ändrar policyer.', 403);
  const parsed = validateHrPolicyInput(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  try {
    const existingRow = raw.id ? await getTenantRow(ctx, 'hr_policies', raw.id) : null;
    if (raw.id && !existingRow) return hrFail('Policyn finns inte.', 404);
    const existing = existingRow ? normalizeHrPolicy(existingRow) : null;
    const version = existing ? existing.version + (input.newVersion ? 1 : 0) : 1;
    const payload = {
      tenant: ctx.viewer.tenant,
      title: input.title,
      summary: input.summary,
      body: input.body,
      link_url: input.linkUrl,
      requires_ack: input.requiresAck,
      active: input.active,
      version,
      updated_by: ctx.viewer.id
    };
    const row = existing
      ? await ctx.pb.collection('hr_policies').update<Record<string, unknown>>(existing.id, payload)
      : await ctx.pb
          .collection('hr_policies')
          .create<Record<string, unknown>>({ ...payload, sort_order: Date.now() % 1_000_000_000, created_by: ctx.viewer.id });
    const policy = normalizeHrPolicy(row);
    await hrAudit(ctx, existing ? 'update' : 'create', 'hr_policies', policy.id, 'policy', {
      title: policy.title,
      version,
      requires_ack: policy.requiresAck,
      active: policy.active
    });
    const becameActive = policy.active && (!existing || !existing.active || version !== existing.version);
    if (becameActive && policy.requiresAck) {
      await hrNotify(
        ctx,
        'hr_task',
        ctx.records.map((r) => r.user),
        { title: `Policy att läsa och bekräfta: ${policy.title}`, href: '/personal/policyer' },
        { type: 'hr_policies', id: policy.id }
      );
    }
    return hrOk(policy);
  } catch (err) {
    return hrDbError('policy save', err);
  }
}

export async function deletePolicy(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga ändrar policyer.', 403);
  try {
    const row = await getTenantRow(ctx, 'hr_policies', id);
    if (!row) return hrFail('Policyn finns inte.', 404);
    await ctx.pb.collection('hr_policies').delete(String(row.id));
    await hrAudit(ctx, 'update', 'hr_policies', String(row.id), 'policy', { deleted: true });
    return hrOk(null);
  } catch (err) {
    return hrDbError('policy delete', err);
  }
}

export async function ackPolicy(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  try {
    const row = await getTenantRow(ctx, 'hr_policies', id);
    if (!row) return hrFail('Policyn finns inte.', 404);
    const policy = normalizeHrPolicy(row);
    if (!policy.active) return hrFail('Policyn är inte publicerad.', 409);
    try {
      await ctx.pb.collection('hr_policy_acks').create({
        tenant: ctx.viewer.tenant,
        policy: policy.id,
        user: ctx.viewer.id,
        version: policy.version,
        acked_at: nowIso()
      });
    } catch (err) {
      // Det unika indexet (policy, user, version): redan bekräftad är inget fel.
      if (statusOf(err) !== 400) throw err;
    }
    return hrOk(null);
  } catch (err) {
    return hrDbError('policy ack', err);
  }
}

// ─── Checklistor ─────────────────────────────────────────────────────────

/** Mallarna. Första gången HR öppnar sidan läggs Movexums förslag upp (bara efter en lyckad tom läsning). */
export async function loadChecklistTemplates(ctx: HrContext): Promise<HrChecklistTemplate[]> {
  let rows = await listTenantRows(ctx, 'hr_checklists', { sort: 'created', max: 100 });
  if (rows.length === 0 && ctx.isHr) {
    for (const seed of DEFAULT_HR_CHECKLISTS) {
      await ctx.pb.collection('hr_checklists').create({
        tenant: ctx.viewer.tenant,
        kind: seed.kind,
        title: seed.title,
        description: seed.description,
        items: seed.items,
        active: true,
        created_by: ctx.viewer.id
      });
    }
    rows = await listTenantRows(ctx, 'hr_checklists', { sort: 'created', max: 100 });
  }
  return rows.map(normalizeChecklistTemplate);
}

export async function saveChecklistTemplate(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<HrChecklistTemplate>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga ändrar checklistorna.', 403);
  const parsed = validateChecklistTemplateInput(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  try {
    const existing = raw.id ? await getTenantRow(ctx, 'hr_checklists', raw.id) : null;
    if (raw.id && !existing) return hrFail('Checklistan finns inte.', 404);
    const payload = { tenant: ctx.viewer.tenant, ...parsed.value };
    const row = existing
      ? await ctx.pb.collection('hr_checklists').update<Record<string, unknown>>(String(existing.id), payload)
      : await ctx.pb.collection('hr_checklists').create<Record<string, unknown>>({ ...payload, created_by: ctx.viewer.id });
    await hrAudit(ctx, existing ? 'update' : 'create', 'hr_checklists', String(row.id), 'template', {
      kind: parsed.value.kind,
      items: parsed.value.items.length
    });
    return hrOk(normalizeChecklistTemplate(row));
  } catch (err) {
    return hrDbError('checklist template save', err);
  }
}

/** Körningar den inloggade får se: egna, sina medarbetares, eller alla (HR). */
export async function loadChecklistRuns(ctx: HrContext): Promise<HrChecklistRun[]> {
  const rows = await listTenantRows(ctx, 'hr_checklist_runs', { max: 1000 });
  return rows
    .map(normalizeChecklistRun)
    .filter((r) => ctx.isHr || r.user === ctx.viewer.id || ctx.reports.includes(r.user));
}

export async function startChecklist(
  ctx: HrContext,
  raw: { user?: unknown; template?: unknown; anchorDate?: unknown }
): Promise<HrStoreResult<HrChecklistRun>> {
  if (!isHrId(raw.user) || !ctx.recordByUser.has(raw.user)) return hrFail('Välj en person i personalregistret.');
  const userId = raw.user;
  if (!(ctx.isHr || ctx.reports.includes(userId))) return hrFail('Du kan bara starta en checklista för dem du är chef för.', 403);
  const anchor = typeof raw.anchorDate === 'string' && raw.anchorDate.trim() ? raw.anchorDate.trim() : ctx.today;
  if (!isDateKey(anchor)) return hrFail('Datumet är ogiltigt.');
  try {
    const templateRow = await getTenantRow(ctx, 'hr_checklists', raw.template);
    if (!templateRow) return hrFail('Checklistan finns inte.', 404);
    const template = normalizeChecklistTemplate(templateRow);
    const row = await ctx.pb.collection('hr_checklist_runs').create<Record<string, unknown>>({
      tenant: ctx.viewer.tenant,
      user: userId,
      template: template.id,
      kind: template.kind,
      title: template.title,
      items: template.items,
      anchor_date: pbDate(anchor),
      status: 'active',
      started_by: ctx.viewer.id
    });
    const run = normalizeChecklistRun(row);
    await hrAudit(ctx, 'create', 'hr_checklist_runs', run.id, 'status', { kind: run.kind, items: run.items.length });
    const manager = ctx.recordByUser.get(userId)?.manager ?? '';
    await hrNotify(
      ctx,
      'hr_task',
      [userId, manager].filter(Boolean),
      {
        title: `${HR_CHECKLIST_KIND_LABELS[run.kind]}: ${run.title}`,
        snippet: `Gäller ${personName(ctx, userId)}`,
        href: '/personal/introduktion'
      },
      { type: 'hr_checklist_runs', id: run.id }
    );
    return hrOk(run);
  } catch (err) {
    return hrDbError('checklist start', err);
  }
}

export async function tickChecklistItem(
  ctx: HrContext,
  raw: { run?: unknown; item?: unknown; done?: unknown }
): Promise<HrStoreResult<HrChecklistRun>> {
  if (!isHrId(raw.run) || typeof raw.item !== 'string') return hrFail('Punkten finns inte.', 404);
  const done = raw.done === true;
  try {
    return await withDistributedLock(`hr:checklist:${raw.run}`, async () => {
      const row = await getTenantRow(ctx, 'hr_checklist_runs', raw.run);
      if (!row) return hrFail<HrChecklistRun>('Checklistan finns inte.', 404);
      const run = normalizeChecklistRun(row);
      const who = {
        isEmployee: run.user === ctx.viewer.id,
        isManager: ctx.reports.includes(run.user),
        isHr: ctx.isHr
      };
      if (!who.isEmployee && !who.isManager && !who.isHr) return hrFail<HrChecklistRun>('Åtkomst nekad.', 403);
      const item = run.items.find((i) => i.id === raw.item);
      if (!item) return hrFail<HrChecklistRun>('Punkten finns inte.', 404);
      if (!canTickChecklistItem(item, who)) return hrFail<HrChecklistRun>('Den här punkten bockas av av någon annan.', 403);
      const items = run.items.map((i) =>
        i.id === item.id ? { ...i, done, doneBy: done ? ctx.viewer.id : '', doneAt: done ? nowIso() : '' } : i
      );
      const allDone = items.every((i) => i.done);
      const updated = await ctx.pb.collection('hr_checklist_runs').update<Record<string, unknown>>(run.id, {
        items,
        status: allDone ? 'completed' : 'active',
        completed_at: allDone ? nowIso() : ''
      });
      if (allDone && run.status !== 'completed') {
        await hrAudit(ctx, 'update', 'hr_checklist_runs', run.id, 'status', { status: 'completed' });
      }
      return hrOk(normalizeChecklistRun(updated));
    });
  } catch (err) {
    return hrDbError('checklist tick', err);
  }
}

export async function deleteChecklistRun(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga tar bort checklistor.', 403);
  try {
    const row = await getTenantRow(ctx, 'hr_checklist_runs', id);
    if (!row) return hrFail('Checklistan finns inte.', 404);
    await ctx.pb.collection('hr_checklist_runs').delete(String(row.id));
    await hrAudit(ctx, 'update', 'hr_checklist_runs', String(row.id), 'status', { deleted: true });
    return hrOk(null);
  } catch (err) {
    return hrDbError('checklist delete', err);
  }
}

// ─── Personaldokument ────────────────────────────────────────────────────

/** Egna dokument, eller allas för HR. Chefer ser inte medarbetarnas dokument. */
export async function loadDocuments(ctx: HrContext): Promise<HrDocument[]> {
  const rows = ctx.isHr
    ? await listTenantRows(ctx, 'hr_documents', { max: 3000 })
    : await listTenantRows(ctx, 'hr_documents', { filter: 'user = {:user}', params: { user: ctx.viewer.id }, max: 500 });
  return rows.map(normalizeHrDocument);
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export async function createDocument(
  ctx: HrContext,
  raw: Record<string, unknown>,
  file: UploadedFile | null
): Promise<HrStoreResult<HrDocument>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga laddar upp personaldokument.', 403);
  const parsed = validateHrDocumentInput(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  if (!ctx.people.has(input.user)) return hrFail('Personen finns inte bland Movexums personal.');
  if (!file) return hrFail('Bifoga dokumentet.');
  const upload = validateHrUpload(file, { maxBytes: HR_DOCUMENT_MAX_BYTES, allowOffice: true });
  if (!upload.ok) return hrFail(upload.error);
  const signable = input.requiresEmployeeSignature || input.requiresEmployerSignature;
  if (signable && upload.value.mime !== 'application/pdf') {
    return hrFail('Ett dokument som ska signeras måste vara en PDF.');
  }
  try {
    const bytes = Buffer.from(await file.blob.arrayBuffer());
    const stored = safeFilename(file.name, upload.value.mime);
    const form = new FormData();
    form.set('tenant', ctx.viewer.tenant);
    form.set('user', input.user);
    form.set('title', input.title);
    form.set('kind', input.kind);
    form.set('filename', stored);
    form.set('size_bytes', String(bytes.length));
    form.set('document_hash', sha256(bytes));
    form.set('requires_employee_signature', String(input.requiresEmployeeSignature));
    form.set('requires_employer_signature', String(input.requiresEmployerSignature));
    form.set('uploaded_by', ctx.viewer.id);
    form.set('file', new File([bytes], stored, { type: upload.value.mime }));
    const row = await ctx.pb.collection('hr_documents').create<Record<string, unknown>>(form);
    const doc = normalizeHrDocument(row);
    await hrAudit(ctx, 'create', 'hr_documents', doc.id, 'document', { kind: doc.kind, signable });
    await hrNotify(
      ctx,
      'hr_task',
      [input.user],
      {
        title: input.requiresEmployeeSignature ? 'Ett dokument väntar på din signatur' : 'Du har fått ett nytt dokument',
        href: '/personal/dokument'
      },
      { type: 'hr_documents', id: doc.id }
    );
    return hrOk(doc);
  } catch (err) {
    return hrDbError('document create', err);
  }
}

function canSeeDocument(ctx: HrContext, doc: HrDocument): boolean {
  return ctx.isHr || doc.user === ctx.viewer.id;
}

export async function openDocument(ctx: HrContext, id: unknown): Promise<HrStoreResult<OpenedFile>> {
  try {
    const row = await getTenantRow(ctx, 'hr_documents', id);
    if (!row) return hrFail('Dokumentet finns inte.', 404);
    const doc = normalizeHrDocument(row);
    if (!canSeeDocument(ctx, doc)) return hrFail('Åtkomst nekad.', 403);
    const filename = typeof row.file === 'string' ? row.file : '';
    if (!filename) return hrFail('Dokumentet saknar fil.', 404);
    const response = await fetchProtectedHrFile(ctx, 'hr_documents', doc.id, filename);
    if (!response.ok || !response.body) return hrFail('Filen kunde inte hämtas.', 502);
    return hrOk({
      response,
      filename: doc.filename || filename,
      mime: response.headers.get('content-type') || 'application/octet-stream'
    });
  } catch (err) {
    return hrDbError('document open', err);
  }
}

/**
 * Signering (samma bevismodell som avtal, § 19): namnteckning, avsiktstext,
 * tid, hash av filen och hash av IP-adressen. Filen hämtas på nytt och
 * hashen räknas om — avviker den från den som sparades vid uppladdningen
 * vägras signeringen.
 */
export async function signDocument(
  ctx: HrContext,
  raw: { id?: unknown; name?: unknown; party?: unknown },
  clientIp: string
): Promise<HrStoreResult<HrDocument>> {
  if (raw.party !== 'employee' && raw.party !== 'employer') return hrFail('Ogiltig part.');
  const party = raw.party;
  const name = validateSignerName(raw.name);
  if (!name.ok) return hrFail(name.error);
  if (!isHrId(raw.id)) return hrFail('Dokumentet finns inte.', 404);
  try {
    return await withDistributedLock(`hr:document:${raw.id}`, async () => {
      const row = await getTenantRow(ctx, 'hr_documents', raw.id);
      if (!row) return hrFail<HrDocument>('Dokumentet finns inte.', 404);
      const doc = normalizeHrDocument(row);
      if (party === 'employee') {
        if (doc.user !== ctx.viewer.id) return hrFail<HrDocument>('Bara den dokumentet gäller kan signera som medarbetare.', 403);
        if (!doc.requiresEmployeeSignature) return hrFail<HrDocument>('Dokumentet ska inte signeras av medarbetaren.', 409);
        if (doc.employeeSignature) return hrFail<HrDocument>('Dokumentet är redan signerat.', 409);
      } else {
        if (!(ctx.isHr || ctx.isLead)) return hrFail<HrDocument>('Bara HR-ansvariga och ledningen signerar för arbetsgivaren.', 403);
        if (!ctx.isHr && !doc.requiresEmployerSignature) return hrFail<HrDocument>('Åtkomst nekad.', 403);
        if (doc.user === ctx.viewer.id) return hrFail<HrDocument>('Du kan inte signera ditt eget dokument för arbetsgivaren.', 403);
        if (!doc.requiresEmployerSignature) return hrFail<HrDocument>('Dokumentet ska inte signeras av arbetsgivaren.', 409);
        if (doc.employerSignature) return hrFail<HrDocument>('Dokumentet är redan signerat.', 409);
      }
      const filename = typeof row.file === 'string' ? row.file : '';
      const response = filename ? await fetchProtectedHrFile(ctx, 'hr_documents', doc.id, filename) : null;
      if (!response || !response.ok) return hrFail<HrDocument>('Filen kunde inte hämtas. Försök igen.', 502);
      const hash = sha256(Buffer.from(await response.arrayBuffer()));
      if (doc.documentHash && hash !== doc.documentHash) {
        console.error('[hr] document hash mismatch', { id: doc.id });
        return hrFail<HrDocument>('Filen har ändrats sedan den laddades upp och kan inte signeras. Kontakta HR.', 409);
      }
      const signature = {
        name: name.value,
        user: ctx.viewer.id,
        at: nowIso(),
        hash,
        intent: party === 'employee' ? HR_SIGN_INTENT_EMPLOYEE : HR_SIGN_INTENT_EMPLOYER,
        ip_hash: createHash('sha256').update(clientIp || 'okänd').digest('hex')
      };
      const updated = await ctx.pb
        .collection('hr_documents')
        .update<Record<string, unknown>>(doc.id, party === 'employee' ? { employee_signature: signature } : { employer_signature: signature });
      const next = normalizeHrDocument(updated);
      await hrAudit(ctx, 'update', 'hr_documents', doc.id, `${party}_signature`, { signed: true });
      if (party === 'employee') {
        await hrNotify(ctx, 'hr_task', ctx.settings.hrManagers, {
          title: `${personName(ctx, doc.user)} har signerat ett dokument`,
          href: '/personal/dokument'
        });
      } else {
        await hrNotify(ctx, 'hr_task', [doc.user], { title: 'Arbetsgivaren har signerat ditt dokument', href: '/personal/dokument' });
      }
      return hrOk(next);
    });
  } catch (err) {
    return hrDbError('document sign', err);
  }
}

export async function deleteDocument(ctx: HrContext, id: unknown): Promise<HrStoreResult<null>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga tar bort personaldokument.', 403);
  try {
    const row = await getTenantRow(ctx, 'hr_documents', id);
    if (!row) return hrFail('Dokumentet finns inte.', 404);
    const doc = normalizeHrDocument(row);
    if (hasAnySignature(doc)) return hrFail('Ett signerat dokument kan inte tas bort.', 409);
    await ctx.pb.collection('hr_documents').delete(doc.id);
    await hrAudit(ctx, 'update', 'hr_documents', doc.id, 'document', { deleted: true });
    return hrOk(null);
  } catch (err) {
    return hrDbError('document delete', err);
  }
}

// ─── Arbetsmiljö ─────────────────────────────────────────────────────────

/** HR-ansvariga och ledningen (arbetsgivarens ansvar) hanterar rapporterna. */
export function canHandleWorkEnv(ctx: HrContext): boolean {
  return ctx.isHr || ctx.isLead;
}

function workEnvHandlers(ctx: HrContext): string[] {
  return Array.from(new Set([...ctx.settings.hrManagers, ...ctx.leadIds]));
}

/** Alla rapporter för den som hanterar dem, annars bara egna. */
export async function loadWorkEnvReports(ctx: HrContext): Promise<WorkEnvReport[]> {
  const rows = canHandleWorkEnv(ctx)
    ? await listTenantRows(ctx, 'work_env_reports', { max: 3000 })
    : await listTenantRows(ctx, 'work_env_reports', { filter: 'reporter = {:user}', params: { user: ctx.viewer.id }, max: 500 });
  return rows.map(normalizeWorkEnvReport);
}

export async function createWorkEnvReport(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<WorkEnvReport>> {
  const parsed = validateWorkEnvInput(raw, { today: ctx.today });
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  try {
    const row = await ctx.pb.collection('work_env_reports').create<Record<string, unknown>>({
      tenant: ctx.viewer.tenant,
      // En anonym rapport bär ingen avsändare — den går inte att spåra i efterhand.
      reporter: input.anonymous ? '' : ctx.viewer.id,
      anonymous: input.anonymous,
      kind: input.kind,
      severity: input.severity,
      occurred_on: pbDate(input.occurredOn),
      location: input.location,
      title: input.title,
      description: input.description,
      immediate_action: input.immediateAction,
      status: 'reported'
    });
    const report = normalizeWorkEnvReport(row);
    // Audit utan aktör för anonyma rapporter vore missvisande: loggen bär aktören.
    if (!input.anonymous) {
      await hrAudit(ctx, 'create', 'work_env_reports', report.id, 'status', { kind: input.kind, severity: input.severity });
    }
    await hrNotify(
      ctx,
      'hr_work_env',
      workEnvHandlers(ctx),
      { title: `Ny arbetsmiljörapport: ${WORK_ENV_KIND_META[input.kind].label}`, snippet: input.title, href: '/personal/arbetsmiljo' },
      { type: 'work_env_reports', id: report.id },
      { anonymous: input.anonymous }
    );
    return hrOk(report);
  } catch (err) {
    return hrDbError('work env create', err);
  }
}

export async function handleWorkEnvReport(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<WorkEnvReport>> {
  if (!canHandleWorkEnv(ctx)) return hrFail('Bara HR-ansvariga och ledningen hanterar rapporterna.', 403);
  const parsed = validateWorkEnvHandling(raw);
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  if (input.responsible && !ctx.people.has(input.responsible)) return hrFail('Den ansvariga måste vara Movexum-personal.');
  try {
    const row = await getTenantRow(ctx, 'work_env_reports', raw.id);
    if (!row) return hrFail('Rapporten finns inte.', 404);
    const before = normalizeWorkEnvReport(row);
    const closing = input.status === 'closed' && before.status !== 'closed';
    const updated = await ctx.pb.collection('work_env_reports').update<Record<string, unknown>>(before.id, {
      status: input.status,
      investigation: input.investigation,
      actions: input.actions,
      responsible: input.responsible,
      due_date: pbDate(input.dueDate),
      authority_reported: input.authorityReported,
      authority_note: input.authorityNote,
      handled_by: ctx.viewer.id,
      closed_at: input.status === 'closed' ? (before.closedAt || nowIso()) : '',
      closed_by: input.status === 'closed' ? ctx.viewer.id : ''
    });
    await hrAudit(ctx, 'update', 'work_env_reports', before.id, 'status', {
      status: input.status,
      authority_reported: input.authorityReported
    });
    if (before.reporter && before.status !== input.status) {
      await hrNotify(
        ctx,
        'hr_work_env',
        [before.reporter],
        { title: closing ? 'Din arbetsmiljörapport är avslutad' : 'Din arbetsmiljörapport hanteras', snippet: before.title, href: '/personal/arbetsmiljo' },
        { type: 'work_env_reports', id: before.id }
      );
    }
    if (input.responsible && input.responsible !== before.responsible) {
      await hrNotify(
        ctx,
        'hr_work_env',
        [input.responsible],
        { title: 'Du ansvarar för en åtgärd i en arbetsmiljörapport', snippet: before.title, href: '/personal/arbetsmiljo' },
        { type: 'work_env_reports', id: before.id }
      );
    }
    return hrOk(normalizeWorkEnvReport(updated));
  } catch (err) {
    return hrDbError('work env handle', err);
  }
}
