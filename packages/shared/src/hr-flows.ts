/**
 * Personal (CLAUDE.md § 72) — policyer, checklistor för introduktion och
 * avslut, personaldokument med signering och arbetsmiljörapporter.
 *
 * REN domänlogik (vokabulär, validering, statusregler). Lagret i
 * `apps/web/src/lib/hr/flows.server.ts` är enda läs- och skrivvägen.
 */
import { addDaysToKey, isDateKey } from './hr-calendar';
import { cleanHrLine, cleanHrText, isHrId, type HrResult } from './hr';

function bool(v: unknown): boolean {
  return v === true || v === 'true' || v === '1' || v === 'on';
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function dateOf(v: unknown): string {
  const head = str(v).slice(0, 10);
  return isDateKey(head) ? head : '';
}

// ─── Policyer ────────────────────────────────────────────────────────────

export interface HrPolicy {
  id: string;
  title: string;
  summary: string;
  body: string;
  linkUrl: string;
  version: number;
  requiresAck: boolean;
  active: boolean;
  sortOrder: number;
  updated: string;
}

/** Länk i en policy: https eller en sökväg i plattformen. Allt annat släpps. */
export function safeHrLink(value: unknown): string {
  const v = str(value).trim();
  if (!v) return '';
  if (/^\/(?!\/)[^\s\\]*$/.test(v)) return v.slice(0, 500);
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    return u.toString().slice(0, 500);
  } catch {
    return '';
  }
}

export function normalizeHrPolicy(raw: Record<string, unknown>): HrPolicy {
  const version = Number(raw.version);
  const sort = Number(raw.sort_order);
  return {
    id: String(raw.id ?? ''),
    title: str(raw.title),
    summary: str(raw.summary),
    body: str(raw.body),
    linkUrl: safeHrLink(raw.link_url),
    version: Number.isFinite(version) && version >= 1 ? Math.trunc(version) : 1,
    requiresAck: raw.requires_ack === true,
    active: raw.active === true,
    sortOrder: Number.isFinite(sort) ? sort : 0,
    updated: str(raw.updated)
  };
}

export interface HrPolicyInput {
  title: string;
  summary: string;
  body: string;
  linkUrl: string;
  requiresAck: boolean;
  active: boolean;
  /** Ny version: alla får bekräfta igen. */
  newVersion: boolean;
}

export function validateHrPolicyInput(raw: Record<string, unknown>): HrResult<HrPolicyInput> {
  const title = cleanHrLine(raw.title, 160);
  if (title.length < 2) return { ok: false, error: 'Ge policyn en rubrik.' };
  const body = cleanHrText(raw.body, 20000);
  const rawLink = str(raw.linkUrl).trim();
  const linkUrl = safeHrLink(rawLink);
  if (rawLink && !linkUrl) return { ok: false, error: 'Länken ska börja med https:// eller vara en sida i plattformen.' };
  if (!body && !linkUrl) return { ok: false, error: 'Skriv policyns text eller länka till den.' };
  return {
    ok: true,
    value: {
      title,
      summary: cleanHrLine(raw.summary, 400),
      body,
      linkUrl,
      requiresAck: bool(raw.requiresAck),
      active: bool(raw.active),
      newVersion: bool(raw.newVersion)
    }
  };
}

export interface HrPolicyAck {
  policy: string;
  user: string;
  version: number;
  ackedAt: string;
}

export function normalizeHrPolicyAck(raw: Record<string, unknown>): HrPolicyAck {
  const version = Number(raw.version);
  return {
    policy: str(raw.policy),
    user: str(raw.user),
    version: Number.isFinite(version) ? Math.trunc(version) : 0,
    ackedAt: str(raw.acked_at)
  };
}

export type PolicyAckState = 'acked' | 'outdated' | 'missing' | 'not_required';

/** Har personen bekräftat den gällande versionen? `acks` = personens egna bekräftelser. */
export function policyAckState(policy: Pick<HrPolicy, 'id' | 'version' | 'requiresAck'>, acks: readonly HrPolicyAck[]): PolicyAckState {
  if (!policy.requiresAck) return 'not_required';
  const own = acks.filter((a) => a.policy === policy.id);
  if (own.some((a) => a.version === policy.version)) return 'acked';
  return own.length > 0 ? 'outdated' : 'missing';
}

// ─── Checklistor: introduktion och avslut ────────────────────────────────

export const HR_CHECKLIST_KINDS = ['onboarding', 'offboarding'] as const;
export type HrChecklistKind = (typeof HR_CHECKLIST_KINDS)[number];

export const HR_CHECKLIST_KIND_LABELS: Record<HrChecklistKind, string> = {
  onboarding: 'Introduktion',
  offboarding: 'Avslut'
};

export const HR_CHECKLIST_OWNERS = ['employee', 'manager', 'hr'] as const;
export type HrChecklistOwner = (typeof HR_CHECKLIST_OWNERS)[number];

export const HR_CHECKLIST_OWNER_LABELS: Record<HrChecklistOwner, string> = {
  employee: 'Medarbetaren',
  manager: 'Chefen',
  hr: 'HR'
};

export function isHrChecklistKind(v: unknown): v is HrChecklistKind {
  return typeof v === 'string' && (HR_CHECKLIST_KINDS as readonly string[]).includes(v);
}

export interface HrChecklistItem {
  id: string;
  title: string;
  description: string;
  owner: HrChecklistOwner;
  /** Dagar från startdagen (introduktion) eller sista dagen (avslut). null = ingen tid. */
  dueDays: number | null;
  done: boolean;
  doneBy: string;
  doneAt: string;
}

export const HR_CHECKLIST_MAX_ITEMS = 40;

/** Tvingar in punkterna i modellen. `withState` = behåll avbockningen (en körning), annars en mall. */
export function normalizeChecklistItems(raw: unknown, opts: { withState: boolean }): HrChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const out: HrChecklistItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const title = cleanHrLine(e.title, 160);
    if (!title) continue;
    let id = str(e.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    if (!id || seen.has(id)) id = `p${out.length + 1}_${Math.abs(hash(title)).toString(36).slice(0, 6)}`;
    seen.add(id);
    const due = e.dueDays === null || e.dueDays === '' || e.dueDays === undefined ? null : Number(e.dueDays);
    const owner = (HR_CHECKLIST_OWNERS as readonly string[]).includes(str(e.owner)) ? (e.owner as HrChecklistOwner) : 'hr';
    const done = opts.withState && e.done === true;
    out.push({
      id,
      title,
      description: cleanHrText(e.description, 500),
      owner,
      dueDays: due !== null && Number.isFinite(due) && due >= -60 && due <= 365 ? Math.round(due) : null,
      done,
      doneBy: done && isHrId(e.doneBy) ? e.doneBy : '',
      doneAt: done ? str(e.doneAt) : ''
    });
    if (out.length >= HR_CHECKLIST_MAX_ITEMS) break;
  }
  return out;
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

export interface HrChecklistTemplate {
  id: string;
  kind: HrChecklistKind;
  title: string;
  description: string;
  items: HrChecklistItem[];
  active: boolean;
}

export function normalizeChecklistTemplate(raw: Record<string, unknown>): HrChecklistTemplate {
  return {
    id: String(raw.id ?? ''),
    kind: isHrChecklistKind(raw.kind) ? raw.kind : 'onboarding',
    title: str(raw.title),
    description: str(raw.description),
    items: normalizeChecklistItems(raw.items, { withState: false }),
    active: raw.active === true
  };
}

export function validateChecklistTemplateInput(
  raw: Record<string, unknown>
): HrResult<{ kind: HrChecklistKind; title: string; description: string; items: HrChecklistItem[]; active: boolean }> {
  if (!isHrChecklistKind(raw.kind)) return { ok: false, error: 'Välj introduktion eller avslut.' };
  const title = cleanHrLine(raw.title, 160);
  if (title.length < 2) return { ok: false, error: 'Ge checklistan ett namn.' };
  const items = normalizeChecklistItems(raw.items, { withState: false });
  if (items.length === 0) return { ok: false, error: 'Lägg till minst en punkt.' };
  return {
    ok: true,
    value: { kind: raw.kind, title, description: cleanHrText(raw.description, 500), items, active: raw.active === undefined ? true : bool(raw.active) }
  };
}

export interface HrChecklistRun {
  id: string;
  user: string;
  template: string;
  kind: HrChecklistKind;
  title: string;
  items: HrChecklistItem[];
  anchorDate: string;
  status: 'active' | 'completed';
  startedBy: string;
  completedAt: string;
  created: string;
}

export function normalizeChecklistRun(raw: Record<string, unknown>): HrChecklistRun {
  return {
    id: String(raw.id ?? ''),
    user: str(raw.user),
    template: str(raw.template),
    kind: isHrChecklistKind(raw.kind) ? raw.kind : 'onboarding',
    title: str(raw.title),
    items: normalizeChecklistItems(raw.items, { withState: true }),
    anchorDate: dateOf(raw.anchor_date),
    status: raw.status === 'completed' ? 'completed' : 'active',
    startedBy: str(raw.started_by),
    completedAt: str(raw.completed_at),
    created: str(raw.created)
  };
}

export function checklistProgress(items: readonly HrChecklistItem[]): { done: number; total: number; pct: number } {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return { done, total, pct: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/** Dagen en punkt ska vara klar. */
export function checklistItemDue(anchorDate: string, dueDays: number | null): string {
  if (!anchorDate || dueDays === null) return '';
  return addDaysToKey(anchorDate, dueDays);
}

/** Vem får bocka av en punkt? Den som äger punkten; HR får bocka av allt. */
export function canTickChecklistItem(
  item: Pick<HrChecklistItem, 'owner'>,
  who: { isEmployee: boolean; isManager: boolean; isHr: boolean }
): boolean {
  if (who.isHr) return true;
  if (item.owner === 'employee') return who.isEmployee;
  if (item.owner === 'manager') return who.isManager;
  return false;
}

type TemplateSeed = { kind: HrChecklistKind; title: string; description: string; items: Array<[string, HrChecklistOwner, number | null, string?]> };

const SEEDS: TemplateSeed[] = [
  {
    kind: 'onboarding',
    title: 'Introduktion för ny medarbetare',
    description: 'Det som ska vara gjort före första dagen och under de första tre månaderna.',
    items: [
      ['Anställningsavtalet är signerat', 'hr', -7, 'Ladda upp avtalet under Dokument och be om signatur.'],
      ['Dator, telefon och konton är beställda', 'hr', -5],
      ['Konto i plattformen och rätt behörigheter', 'hr', -2],
      ['Välkomstsamtal med chefen', 'manager', 0, 'Gå igenom rollen, förväntningar och första veckorna.'],
      ['Genomgång av arbetsmiljö, brandskydd och lokaler', 'manager', 3],
      ['Läs och bekräfta policyerna', 'employee', 7, 'Du hittar dem under Policyer.'],
      ['Fyll i din kompetensprofil', 'employee', 14, 'Mina kompetenser i sidmenyn.'],
      ['Genomgång av friskvård och förmåner', 'hr', 14],
      ['Uppföljning efter en månad', 'manager', 30],
      ['Uppföljning inför provanställningens slut', 'manager', 150]
    ]
  },
  {
    kind: 'offboarding',
    title: 'Avslut av anställning',
    description: 'Det som ska vara gjort när någon slutar. Dagarna räknas från sista arbetsdagen.',
    items: [
      ['Slutdatum är inlagt i personalregistret', 'hr', -30],
      ['Överlämning av arbetsuppgifter är planerad', 'manager', -21],
      ['Avslutningssamtal', 'manager', -7],
      ['Lämna över pågående ärenden och dokument', 'employee', -3],
      ['Lämna tillbaka dator, telefon och nycklar', 'employee', 0],
      ['Stäng konton och behörigheter', 'hr', 0],
      ['Underlag för slutlön och semesterersättning är skickat till lön', 'hr', 5],
      ['Tjänstgöringsintyg är utfärdat', 'hr', 14]
    ]
  }
];

/** Movexums förslag till checklistor — läggs upp första gången HR öppnar sidan och kan ändras fritt. */
export const DEFAULT_HR_CHECKLISTS: ReadonlyArray<{
  kind: HrChecklistKind;
  title: string;
  description: string;
  items: HrChecklistItem[];
}> = SEEDS.map((s) => ({
  kind: s.kind,
  title: s.title,
  description: s.description,
  items: s.items.map(([title, owner, dueDays, description], i) => ({
    id: `${s.kind.slice(0, 3)}${i + 1}`,
    title,
    description: description ?? '',
    owner,
    dueDays,
    done: false,
    doneBy: '',
    doneAt: ''
  }))
}));

// ─── Personaldokument ────────────────────────────────────────────────────

export const HR_DOCUMENT_KINDS = ['anstallningsavtal', 'tillagg', 'intyg', 'policy', 'ovrigt'] as const;
export type HrDocumentKind = (typeof HR_DOCUMENT_KINDS)[number];

export const HR_DOCUMENT_KIND_LABELS: Record<HrDocumentKind, string> = {
  anstallningsavtal: 'Anställningsavtal',
  tillagg: 'Tillägg till avtal',
  intyg: 'Intyg',
  policy: 'Policy',
  ovrigt: 'Övrigt'
};

export const HR_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

export const HR_SIGN_INTENT_EMPLOYEE = 'Jag har läst dokumentet och undertecknar det elektroniskt.';
export const HR_SIGN_INTENT_EMPLOYER = 'Jag undertecknar dokumentet elektroniskt för arbetsgivarens räkning.';

export interface HrSignature {
  name: string;
  user: string;
  at: string;
  hash: string;
  intent: string;
}

function normalizeSignature(raw: unknown): HrSignature | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name);
  const at = str(r.at);
  if (!name || !at) return null;
  return { name, user: str(r.user), at, hash: str(r.hash), intent: str(r.intent) };
}

export interface HrDocument {
  id: string;
  user: string;
  title: string;
  kind: HrDocumentKind;
  filename: string;
  sizeBytes: number;
  documentHash: string;
  hasFile: boolean;
  requiresEmployeeSignature: boolean;
  requiresEmployerSignature: boolean;
  employeeSignature: HrSignature | null;
  employerSignature: HrSignature | null;
  uploadedBy: string;
  created: string;
}

export function normalizeHrDocument(raw: Record<string, unknown>): HrDocument {
  const kind = str(raw.kind);
  const size = Number(raw.size_bytes);
  return {
    id: String(raw.id ?? ''),
    user: str(raw.user),
    title: str(raw.title),
    kind: (HR_DOCUMENT_KINDS as readonly string[]).includes(kind) ? (kind as HrDocumentKind) : 'ovrigt',
    filename: str(raw.filename),
    sizeBytes: Number.isFinite(size) ? size : 0,
    documentHash: str(raw.document_hash),
    hasFile: str(raw.file) !== '',
    requiresEmployeeSignature: raw.requires_employee_signature === true,
    requiresEmployerSignature: raw.requires_employer_signature === true,
    employeeSignature: normalizeSignature(raw.employee_signature),
    employerSignature: normalizeSignature(raw.employer_signature),
    uploadedBy: str(raw.uploaded_by),
    created: str(raw.created)
  };
}

export type HrDocumentStatus = 'no_signature' | 'awaiting_employee' | 'awaiting_employer' | 'signed';

export const HR_DOCUMENT_STATUS_LABELS: Record<HrDocumentStatus, string> = {
  no_signature: 'Ingen signatur krävs',
  awaiting_employee: 'Väntar på medarbetaren',
  awaiting_employer: 'Väntar på arbetsgivaren',
  signed: 'Signerat'
};

export function hrDocumentStatus(
  doc: Pick<HrDocument, 'requiresEmployeeSignature' | 'requiresEmployerSignature' | 'employeeSignature' | 'employerSignature'>
): HrDocumentStatus {
  if (!doc.requiresEmployeeSignature && !doc.requiresEmployerSignature) return 'no_signature';
  if (doc.requiresEmployeeSignature && !doc.employeeSignature) return 'awaiting_employee';
  if (doc.requiresEmployerSignature && !doc.employerSignature) return 'awaiting_employer';
  return 'signed';
}

export function hasAnySignature(doc: Pick<HrDocument, 'employeeSignature' | 'employerSignature'>): boolean {
  return !!doc.employeeSignature || !!doc.employerSignature;
}

export function validateHrDocumentInput(raw: Record<string, unknown>): HrResult<{
  user: string;
  title: string;
  kind: HrDocumentKind;
  requiresEmployeeSignature: boolean;
  requiresEmployerSignature: boolean;
}> {
  if (!isHrId(raw.user)) return { ok: false, error: 'Välj vem dokumentet gäller.' };
  const title = cleanHrLine(raw.title, 200);
  if (title.length < 2) return { ok: false, error: 'Ge dokumentet en rubrik.' };
  const kind = str(raw.kind);
  if (!(HR_DOCUMENT_KINDS as readonly string[]).includes(kind)) return { ok: false, error: 'Välj typ av dokument.' };
  return {
    ok: true,
    value: {
      user: raw.user,
      title,
      kind: kind as HrDocumentKind,
      requiresEmployeeSignature: bool(raw.requiresEmployeeSignature),
      requiresEmployerSignature: bool(raw.requiresEmployerSignature)
    }
  };
}

/** Namnteckningen: för- och efternamn, inga siffror. */
export function validateSignerName(value: unknown): HrResult<string> {
  const name = cleanHrLine(value, 120);
  if (name.length < 4 || !/\s/.test(name) || /\d/.test(name)) {
    return { ok: false, error: 'Skriv ditt för- och efternamn.' };
  }
  return { ok: true, value: name };
}

// ─── Arbetsmiljö ─────────────────────────────────────────────────────────

export const WORK_ENV_KINDS = ['tillbud', 'olycka', 'risk', 'forbattring'] as const;
export type WorkEnvKind = (typeof WORK_ENV_KINDS)[number];

export const WORK_ENV_KIND_META: Record<WorkEnvKind, { label: string; description: string; icon: string }> = {
  tillbud: { label: 'Tillbud', description: 'Något hände som kunde ha lett till skada eller ohälsa.', icon: 'alert' },
  olycka: { label: 'Olycka eller skada', description: 'Någon skadades eller blev sjuk av arbetet.', icon: 'helmet' },
  risk: { label: 'Risk', description: 'Något som kan bli farligt om det inte åtgärdas.', icon: 'eye' },
  forbattring: { label: 'Förbättringsförslag', description: 'En idé som gör arbetsmiljön bättre.', icon: 'sparkle' }
};

export const WORK_ENV_SEVERITIES = ['lag', 'medel', 'hog'] as const;
export type WorkEnvSeverity = (typeof WORK_ENV_SEVERITIES)[number];
export const WORK_ENV_SEVERITY_LABELS: Record<WorkEnvSeverity, string> = { lag: 'Lindrigt', medel: 'Måttligt', hog: 'Allvarligt' };

export const WORK_ENV_STATUSES = ['reported', 'investigating', 'action', 'closed'] as const;
export type WorkEnvStatus = (typeof WORK_ENV_STATUSES)[number];
export const WORK_ENV_STATUS_LABELS: Record<WorkEnvStatus, string> = {
  reported: 'Rapporterad',
  investigating: 'Utreds',
  action: 'Åtgärd pågår',
  closed: 'Avslutad'
};

export interface WorkEnvReport {
  id: string;
  reporter: string;
  anonymous: boolean;
  kind: WorkEnvKind;
  severity: WorkEnvSeverity;
  occurredOn: string;
  location: string;
  title: string;
  description: string;
  immediateAction: string;
  status: WorkEnvStatus;
  investigation: string;
  actions: string;
  responsible: string;
  dueDate: string;
  authorityReported: boolean;
  authorityNote: string;
  closedAt: string;
  created: string;
}

export function normalizeWorkEnvReport(raw: Record<string, unknown>): WorkEnvReport {
  const kind = str(raw.kind);
  const severity = str(raw.severity);
  const status = str(raw.status);
  return {
    id: String(raw.id ?? ''),
    reporter: str(raw.reporter),
    anonymous: raw.anonymous === true,
    kind: (WORK_ENV_KINDS as readonly string[]).includes(kind) ? (kind as WorkEnvKind) : 'tillbud',
    severity: (WORK_ENV_SEVERITIES as readonly string[]).includes(severity) ? (severity as WorkEnvSeverity) : 'lag',
    occurredOn: dateOf(raw.occurred_on),
    location: str(raw.location),
    title: str(raw.title),
    description: str(raw.description),
    immediateAction: str(raw.immediate_action),
    status: (WORK_ENV_STATUSES as readonly string[]).includes(status) ? (status as WorkEnvStatus) : 'reported',
    investigation: str(raw.investigation),
    actions: str(raw.actions),
    responsible: str(raw.responsible),
    dueDate: dateOf(raw.due_date),
    authorityReported: raw.authority_reported === true,
    authorityNote: str(raw.authority_note),
    closedAt: str(raw.closed_at),
    created: str(raw.created)
  };
}

export interface WorkEnvInput {
  kind: WorkEnvKind;
  severity: WorkEnvSeverity;
  occurredOn: string;
  location: string;
  title: string;
  description: string;
  immediateAction: string;
  anonymous: boolean;
}

export function validateWorkEnvInput(raw: Record<string, unknown>, ctx: { today: string }): HrResult<WorkEnvInput> {
  const kind = str(raw.kind);
  if (!(WORK_ENV_KINDS as readonly string[]).includes(kind)) return { ok: false, error: 'Välj vad rapporten gäller.' };
  const severity = str(raw.severity) || 'lag';
  if (!(WORK_ENV_SEVERITIES as readonly string[]).includes(severity)) return { ok: false, error: 'Välj hur allvarligt det var.' };
  const occurredOn = str(raw.occurredOn).trim() || ctx.today;
  if (!isDateKey(occurredOn)) return { ok: false, error: 'Ange när det hände.' };
  if (occurredOn > ctx.today) return { ok: false, error: 'Datumet kan inte ligga framåt i tiden.' };
  const title = cleanHrLine(raw.title, 160);
  if (title.length < 3) return { ok: false, error: 'Beskriv kort vad som hände.' };
  const description = cleanHrText(raw.description, 4000);
  if (description.length < 10) return { ok: false, error: 'Beskriv händelsen med några meningar.' };
  return {
    ok: true,
    value: {
      kind: kind as WorkEnvKind,
      severity: severity as WorkEnvSeverity,
      occurredOn,
      location: cleanHrLine(raw.location, 200),
      title,
      description,
      immediateAction: cleanHrText(raw.immediateAction, 2000),
      anonymous: bool(raw.anonymous)
    }
  };
}

export interface WorkEnvHandling {
  status: WorkEnvStatus;
  investigation: string;
  actions: string;
  responsible: string;
  dueDate: string;
  authorityReported: boolean;
  authorityNote: string;
}

export function validateWorkEnvHandling(raw: Record<string, unknown>): HrResult<WorkEnvHandling> {
  const status = str(raw.status);
  if (!(WORK_ENV_STATUSES as readonly string[]).includes(status)) return { ok: false, error: 'Välj status.' };
  const dueDate = str(raw.dueDate).trim();
  if (dueDate && !isDateKey(dueDate)) return { ok: false, error: 'Datumet för åtgärden är ogiltigt.' };
  const responsible = raw.responsible === '' || raw.responsible == null ? '' : raw.responsible;
  if (responsible !== '' && !isHrId(responsible)) return { ok: false, error: 'Ogiltig ansvarig.' };
  const investigation = cleanHrText(raw.investigation, 4000);
  const actions = cleanHrText(raw.actions, 4000);
  if (status === 'closed' && !investigation && !actions) {
    return { ok: false, error: 'Skriv vad utredningen kom fram till eller vad som gjorts innan rapporten avslutas.' };
  }
  return {
    ok: true,
    value: {
      status: status as WorkEnvStatus,
      investigation,
      actions,
      responsible: responsible as string,
      dueDate,
      authorityReported: bool(raw.authorityReported),
      authorityNote: cleanHrLine(raw.authorityNote, 500)
    }
  };
}

/**
 * Arbetsmiljöförordningen 2 §: dödsfall, svårare personskada och allvarliga
 * tillbud ska anmälas till Arbetsmiljöverket utan dröjsmål. Arbetsskador
 * anmäls till Försäkringskassan. Plattformen påminner — anmälan görs på
 * anmalarbetsskada.se.
 */
export function workEnvNeedsAuthorityCheck(r: Pick<WorkEnvReport, 'kind' | 'severity'>): boolean {
  return r.kind === 'olycka' || (r.kind === 'tillbud' && r.severity === 'hog');
}

export interface WorkEnvSummary {
  year: number;
  total: number;
  open: number;
  byKind: Record<WorkEnvKind, number>;
  overdue: number;
}

export function summarizeWorkEnv(reports: readonly WorkEnvReport[], year: number, today: string): WorkEnvSummary {
  const byKind: Record<WorkEnvKind, number> = { tillbud: 0, olycka: 0, risk: 0, forbattring: 0 };
  let total = 0;
  let open = 0;
  let overdue = 0;
  for (const r of reports) {
    if (r.status !== 'closed') {
      open++;
      if (r.dueDate && r.dueDate < today) overdue++;
    }
    if (Number(r.occurredOn.slice(0, 4)) !== year) continue;
    total++;
    byKind[r.kind]++;
  }
  return { year, total, open, byKind, overdue };
}
