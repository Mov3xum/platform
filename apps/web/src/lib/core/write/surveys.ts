import 'server-only';
import type PocketBase from 'pocketbase';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { getSurvey, newPublicSlug } from '@/lib/surveys/store';
import { canCreateRecord } from './writable-fields';
import { logAgentAction } from './audit';
import { getRecordInTenant, writeWithFallback } from './helpers';
import { validateNonEmptyText, validateOptionalText } from './validators';
import type { Actor, WriteResult } from './types';
import { fail, ok } from './types';
import {
  SURVEY_KINDS,
  SURVEY_LINK_KINDS,
  SURVEY_QUESTION_TYPES,
  SURVEY_TEMPLATES,
  canManageSurveyAudience,
  getSurveyStarterTemplate,
  isSurveyKind,
  isSurveyLinkKind,
  mergeSurveyQuestions,
  normalizeSurveyAudience,
  normalizeSurveyQuestions,
  starterTemplateAudience,
  type SurveyAudience,
  type SurveyKind,
  type SurveyLinkKind,
  type SurveyQuestion
} from '@platform/shared';

/**
 * Delat skrivlager för Marknadsverktyget → Utvärdering (CLAUDE.md § 47):
 * digitala enkäter i kollektionen `surveys`. Låter chatt-agenten skapa en
 * enkät med SAMMA regler som UI:t (`lib/actions/surveys.ts`): rollpolicy
 * (admin/incubator_lead/coach), validering, tenant-stämpel från actorn och
 * audit i `agent_actions`.
 *
 * Människa-i-loopen (EU AI Act art. 14): en agent-skapad enkät landar ALLTID
 * som `is_active: false`. Att publicera den (så att /u/<slug> börjar ta emot
 * svar) och skicka ut den till deltagare gör en människa i byggaren.
 *
 * PII: enkätkonfiguration är verksamhetsmaterial; all fritext personnummer-
 * saneras på skrivvägen (§ 15.6). Svaren (`survey_responses`) rörs aldrig
 * härifrån och är denylistade för AI (§ 47.3).
 */

const COLLECTION = 'surveys';

/**
 * Källa → PB-kollektion + namnfält för `link_kind` (§ 47.4). Delas av
 * UI-actionen och agenten så att ingen av dem kan koppla en enkät till en
 * post i en annan tenant: uppslaget går alltid tenant-verifierat via
 * `getRecordInTenant`, och etiketten härleds server-side.
 */
export const SURVEY_LINK_SOURCE: Record<SurveyLinkKind, { collection: string; nameField: string }> = {
  annual_wheel: { collection: 'annual_wheel_items', nameField: 'title' },
  event: { collection: 'incubator_events', nameField: 'name' },
  workshop: { collection: 'workshops', nameField: 'title' },
  mission: { collection: 'missions', nameField: 'title' },
  startup: { collection: 'startups', nameField: 'name' },
  compass_module: { collection: 'compass_modules', nameField: 'name' }
};

export interface CreateSurveyParams {
  name: string;
  /** Mall/typ (`course` | `event` | `program` | `followup` | `custom`). Default custom. */
  kind?: string;
  description?: string;
  welcomeTitle?: string;
  welcomeBody?: string;
  thankYouMessage?: string;
  /** Egna frågor. Utelämnad → mallens frågor för `kind`. */
  questions?: unknown;
  /** Valfri källa enkäten följer upp (§ 47.4). */
  linkKind?: string;
  linkId?: string;
  /** Egen mall (§ 53.3) att utgå från i stället för den inbyggda för `kind`. */
  templateId?: string | null;
  /** Målgrupp (§ 72). `staff` = intern enkät — kräver ledningsroll. */
  audience?: string;
}

export interface CreatedSurveyResult {
  surveyId: string;
  name: string;
  kind: SurveyKind;
  audience: SurveyAudience;
  questionCount: number;
  /** Byggaren + resultatvyn — hit skickas personalen för att granska och publicera. */
  adminPath: string;
  /** Den publika länken. Tar emot svar först när enkäten publicerats. */
  publicPath: string;
  linkKind: SurveyLinkKind | null;
  linkLabel: string;
}

export function sanitizeQuestions(questions: SurveyQuestion[]): SurveyQuestion[] {
  return questions.map((q) => ({
    ...q,
    prompt: sanitizePersonnummer(q.prompt),
    ...(q.help ? { help: sanitizePersonnummer(q.help) } : {}),
    ...(q.low_label ? { low_label: sanitizePersonnummer(q.low_label) } : {}),
    ...(q.high_label ? { high_label: sanitizePersonnummer(q.high_label) } : {}),
    ...(q.rows ? { rows: q.rows.map((r) => ({ ...r, label: sanitizePersonnummer(r.label) })) } : {}),
    ...(q.choices ? { choices: q.choices.map((c) => sanitizePersonnummer(c)) } : {})
  }));
}

/** Felet när en intern enkät inte kunde märkas som intern (schemat saknar fältet). */
export const SURVEY_AUDIENCE_MIGRATION_HINT =
  'PocketBase saknar fältet för målgrupp (migration 1700000239). En intern enkät kan inte skapas förrän migrationen körts — annars hade den blivit läsbar för fler än ledningen.';

export function surveyPath(id: string): string {
  return `/inflode/utvardering/${id}`;
}

/** Utgångsinnehållet för en ny enkät — ur en egen mall eller en inbyggd. */
export interface SurveySeed {
  kind: SurveyKind;
  /** Mallens målgrupp (§ 72) — en intern mall ger alltid en intern enkät. */
  audience: SurveyAudience;
  /** Mallens namn — förval för en ny enkäts/mallens namn. */
  label: string;
  /** Eventtyper (bara standardmallar) — följer med när mallen kopieras som egen. */
  template_for: string[];
  description: string;
  welcome_title: string;
  welcome_body: string;
  thank_you_message: string;
  questions: SurveyQuestion[];
}

/**
 * Löser mallen en ny enkät utgår från (§ 53.3). En egen mall slås upp
 * tenant-verifierat och MÅSTE vara en mall (`is_template`) — ett id till en
 * vanlig enkät eller en annan tenants mall avvisas, aldrig en tyst fallback
 * till den inbyggda. `starter:<nyckel>` är en av Movexums standardmallar
 * (`SURVEY_STARTER_TEMPLATES`). Utan `templateId` används `SURVEY_TEMPLATES[kind]`.
 * Delas av UI-actionen, eventskapandet och chatt-agenten.
 */
export async function resolveSurveySeed(
  pb: PocketBase,
  actor: Actor,
  opts: { templateId?: string | null; kind: SurveyKind }
): Promise<WriteResult<SurveySeed>> {
  const templateId = String(opts.templateId ?? '').trim();
  if (!templateId) {
    const tpl = SURVEY_TEMPLATES[opts.kind];
    return ok({
      kind: opts.kind,
      audience: opts.kind === 'staff' ? 'staff' : 'external',
      label: tpl.label,
      template_for: [],
      description: tpl.description,
      welcome_title: tpl.welcome_title,
      welcome_body: tpl.welcome_body,
      thank_you_message: tpl.thank_you_message,
      questions: tpl.questions
    });
  }
  if (templateId.startsWith('starter:')) {
    const starter = getSurveyStarterTemplate(templateId);
    if (!starter) return fail('NOT_FOUND', 'Standardmallen finns inte.');
    return ok({
      kind: starter.kind,
      audience: starterTemplateAudience(starter),
      label: starter.name,
      template_for: [...starter.template_for],
      description: starter.description,
      welcome_title: starter.welcome_title,
      welcome_body: starter.welcome_body,
      thank_you_message: starter.thank_you_message,
      questions: starter.questions
    });
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(templateId)) return fail('INVALID_VALUE', 'Ogiltig mall.');
  const row = await getRecordInTenant<{
    id: string;
    tenant?: string;
    is_template?: boolean;
    name?: string;
    kind?: string;
    audience?: string;
    description?: string;
    welcome_title?: string;
    welcome_body?: string;
    thank_you_message?: string;
    questions?: unknown;
  }>(pb, actor, COLLECTION, templateId, 'id,tenant,is_template,name,kind,audience,description,welcome_title,welcome_body,thank_you_message,questions');
  if (!row || row.is_template !== true) {
    return fail('NOT_FOUND', 'Mallen hittades inte i er organisation.');
  }
  const questions = normalizeSurveyQuestions(row.questions);
  if (questions.length === 0) return fail('INVALID_VALUE', 'Mallen har inga frågor ännu — lägg till frågor i mallen först.');
  return ok({
    kind: isSurveyKind(row.kind) ? row.kind : 'custom',
    audience: normalizeSurveyAudience(row.audience),
    label: row.name || 'Mall',
    template_for: [],
    description: row.description || '',
    welcome_title: row.welcome_title || '',
    welcome_body: row.welcome_body || '',
    thank_you_message: row.thank_you_message || '',
    questions
  });
}

/**
 * Skapar en opublicerad enkät under Utvärdering. Returnerar id + adminlänk så
 * chatten kan skicka användaren vidare för att granska frågorna och publicera.
 */
export async function createSurvey(
  pb: PocketBase,
  actor: Actor,
  params: CreateSurveyParams
): Promise<WriteResult<CreatedSurveyResult>> {
  const policy = canCreateRecord(actor, COLLECTION);
  if (!policy.ok) {
    return fail(
      actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN',
      policy.reason ?? 'Skapande nekat.'
    );
  }

  const name = validateNonEmptyText(params.name, 'name', 160);
  if (!name.ok) return fail('INVALID_VALUE', name.error);

  const kindRaw = String(params.kind ?? '').trim() || 'custom';
  if (!isSurveyKind(kindRaw)) {
    return fail(
      'INVALID_VALUE',
      `Ogiltig enkättyp "${kindRaw}". Giltiga: ${SURVEY_KINDS.join(', ')}.`
    );
  }
  const seed = await resolveSurveySeed(pb, actor, { templateId: params.templateId, kind: kindRaw });
  if (!seed.ok) return seed;
  const tpl = seed.value;
  const kind: SurveyKind = tpl.kind;
  // Målgrupp: uttryckligt val ELLER mallens. En intern enkät byggs bara av
  // ledningen — agenten ärver den inloggades roller.
  const audienceRaw = String(params.audience ?? '').trim();
  if (audienceRaw && audienceRaw !== 'external' && audienceRaw !== 'staff') {
    return fail('INVALID_VALUE', 'Ogiltig målgrupp. Giltiga: external (deltagare och bolag), staff (personal).');
  }
  const audience: SurveyAudience = audienceRaw === 'staff' || tpl.audience === 'staff' ? 'staff' : 'external';
  if (!canManageSurveyAudience(actor.roles, audience)) {
    return fail(
      actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN',
      'Interna enkäter till personalen skapas av ledningen (admin eller inkubatorledare).'
    );
  }

  const description = validateOptionalText(params.description, 'description', 500);
  if (!description.ok) return fail('INVALID_VALUE', description.error);
  const welcomeTitle = validateOptionalText(params.welcomeTitle, 'welcome_title', 160);
  if (!welcomeTitle.ok) return fail('INVALID_VALUE', welcomeTitle.error);
  const welcomeBody = validateOptionalText(params.welcomeBody, 'welcome_body', 2000);
  if (!welcomeBody.ok) return fail('INVALID_VALUE', welcomeBody.error);
  const thankYou = validateOptionalText(params.thankYouMessage, 'thank_you_message', 500);
  if (!thankYou.ok) return fail('INVALID_VALUE', thankYou.error);

  // Frågor: egna om de angetts, annars mallens. Angivna men helt ogiltiga
  // frågor är ett fel — aldrig en tyst mall-ersättning (§ 33.4).
  let questions: SurveyQuestion[];
  if (Array.isArray(params.questions) && params.questions.length > 0) {
    questions = normalizeSurveyQuestions(params.questions);
    if (questions.length === 0) {
      return fail(
        'INVALID_VALUE',
        `Ingen av frågorna kunde tolkas. Varje fråga behöver \`type\` (${SURVEY_QUESTION_TYPES.join(', ')}) och \`prompt\`; choice/multi_choice behöver minst två \`choices\` och matrix minst en rad i \`rows\`.`
      );
    }
  } else {
    questions = tpl.questions;
  }
  questions = sanitizeQuestions(questions);

  // Valfri källa (§ 47.4) — tenant-verifierad; en referens som inte hittas
  // avvisas i stället för att tyst ge en fristående enkät.
  let linkKind: SurveyLinkKind | null = null;
  let linkId = '';
  let linkLabel = '';
  const linkKindRaw = String(params.linkKind ?? '').trim();
  const linkIdRaw = String(params.linkId ?? '').trim();
  if (linkKindRaw || linkIdRaw) {
    if (!isSurveyLinkKind(linkKindRaw)) {
      return fail(
        'INVALID_VALUE',
        `Ogiltig link_kind "${linkKindRaw}". Giltiga: ${SURVEY_LINK_KINDS.join(', ')}.`
      );
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(linkIdRaw)) {
      return fail('INVALID_VALUE', 'link_id måste vara ett post-id (slå upp det med search_records/query_collection).');
    }
    const src = SURVEY_LINK_SOURCE[linkKindRaw];
    const row = await getRecordInTenant<{ id: string; tenant?: string } & Record<string, unknown>>(
      pb,
      actor,
      src.collection,
      linkIdRaw,
      `id,tenant,${src.nameField}`
    );
    if (!row) {
      return fail('NOT_FOUND', `Det enkäten skulle följa upp (${linkKindRaw} ${linkIdRaw}) hittades inte i er organisation.`);
    }
    linkKind = linkKindRaw;
    linkId = row.id;
    linkLabel = sanitizePersonnummer(String(row[src.nameField] ?? '').trim().slice(0, 200)) || `${linkKindRaw} ${row.id}`;
  }

  const basePayload = {
    tenant: actor.tenant,
    name: sanitizePersonnummer(name.value),
    kind,
    audience,
    description: sanitizePersonnummer(description.value || tpl.description),
    welcome_title: sanitizePersonnummer(welcomeTitle.value || tpl.welcome_title),
    welcome_body: sanitizePersonnummer(welcomeBody.value || tpl.welcome_body),
    thank_you_message: sanitizePersonnummer(thankYou.value || tpl.thank_you_message),
    questions,
    // Alltid opublicerad: publicering är ett mänskligt beslut (art. 14).
    is_active: false,
    created_by: actor.id,
    link_kind: linkKind ?? '',
    link_id: linkId,
    link_label: linkLabel
  };

  // Den slumpade sluggen kolliderar i praktiken aldrig; ett unikt-index-fel
  // ger ett nytt försök i stället för ett hårt fel (samma som UI-actionen).
  let record: { id: string } | null = null;
  let slug = '';
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3 && !record; attempt++) {
    slug = newPublicSlug();
    try {
      record = await writeWithFallback(pb, (client) =>
        client.collection(COLLECTION).create<{ id: string }>({ ...basePayload, public_slug: slug })
      );
    } catch (err) {
      lastErr = err;
    }
  }
  if (!record) {
    console.error('[write:surveys] kunde inte skapa enkät', {
      tenant: actor.tenant,
      status: (lastErr as { status?: number })?.status,
      error: lastErr instanceof Error ? lastErr.message : 'okänt'
    });
    return fail('DB_ERROR', 'Kunde inte skapa enkäten. Har migration 1700000149 körts?');
  }
  // Schema-drift (§ 24.4): PocketBase släpper okända fält tyst. En intern
  // enkät som inte blev märkt som intern tas bort i stället för att ligga
  // kvar som en vanlig enkät.
  if (audience === 'staff') {
    const back = await getSurvey(pb, actor.tenant, String(record.id));
    if (!back || back.audience !== 'staff') {
      await writeWithFallback(pb, (client) => client.collection(COLLECTION).delete(String(record!.id))).catch(() => undefined);
      return fail('DB_ERROR', SURVEY_AUDIENCE_MIGRATION_HINT);
    }
  }

  await logAgentAction(pb, {
    actor,
    action_type: 'create',
    collection: COLLECTION,
    record_id: String(record.id),
    after_value: {
      name: basePayload.name,
      kind,
      audience,
      questions: questions.length,
      is_active: false,
      link_kind: linkKind ?? undefined,
      link_label: linkLabel || undefined
    }
  });

  return ok({
    surveyId: String(record.id),
    name: basePayload.name,
    kind,
    audience,
    questionCount: questions.length,
    adminPath: surveyPath(String(record.id)),
    publicPath: `/u/${slug}`,
    linkKind,
    linkLabel
  });
}

// ── Ändra en enkät från chatten (§ 65) ──────────────────────────────────────

export interface UpdateSurveyParams {
  name?: string;
  description?: string;
  welcomeTitle?: string;
  welcomeBody?: string;
  thankYouMessage?: string;
  /** Hela den nya frågelistan — frågornas id bevaras (`mergeSurveyQuestions`). */
  questions?: unknown;
}

export interface UpdatedSurveyResult {
  surveyId: string;
  name: string;
  questionCount: number;
  adminPath: string;
  changed: string[];
  /** Frågor som togs bort ur en enkät som redan tar emot svar. */
  removedQuestions: number;
  published: boolean;
}

/**
 * Ändrar texter och frågor. Publicering (`is_active`), utskick och mallflaggan
 * rörs aldrig härifrån — de är mänskliga beslut i byggaren (§ 47.5) — och en
 * agent ändrar bara en OPUBLICERAD enkät utan schemalagt utskick. En fråga
 * behåller sitt id så att redan inkomna svar inte tappar sin fråga.
 */
export async function updateSurveyContent(
  pb: PocketBase,
  actor: Actor,
  id: string,
  params: UpdateSurveyParams
): Promise<WriteResult<UpdatedSurveyResult>> {
  const policy = canCreateRecord(actor, COLLECTION);
  if (!policy.ok) return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', policy.reason ?? 'Ändring nekad.');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return fail('INVALID_VALUE', 'Ogiltigt enkät-id.');
  const current = await getSurvey(pb, actor.tenant, id);
  if (!current) return fail('NOT_FOUND', 'Enkäten hittades inte i din organisation.');
  if (!canManageSurveyAudience(actor.roles, current.audience)) {
    return fail(actor.kind === 'agent' ? 'FIELD_NOT_WRITABLE' : 'FORBIDDEN', 'Interna enkäter till personalen ändras av ledningen.');
  }
  // En publicerad enkät visas för svarande direkt, och en schemalagd går ut av
  // sig själv — en ändring från agenten skulle alltså nå externa personer utan
  // att en människa sett den (§ 10.1, § 65.2). Agenten ändrar bara utkast.
  if (actor.kind === 'agent') {
    if (current.is_active) {
      return fail('STATE_TRANSITION', 'Enkäten är publicerad och tar emot svar — ändringar görs av en människa i byggaren (eller avpublicera den först).');
    }
    if (current.send_at && !current.sent_at) {
      return fail('STATE_TRANSITION', 'Enkäten har ett schemalagt utskick — avbryt det eller ändra i byggaren.');
    }
  }

  const patch: Record<string, unknown> = {};
  const changed: string[] = [];
  const text = (value: string | undefined, field: string, max: number, label: string, required = false): WriteResult<null> => {
    if (value === undefined) return ok(null);
    const v = required ? validateNonEmptyText(value, field, max) : validateOptionalText(value, field, max);
    if (!v.ok) return fail('INVALID_VALUE', v.error);
    patch[field] = v.value ? sanitizePersonnummer(v.value) : '';
    changed.push(label);
    return ok(null);
  };
  for (const res of [
    text(params.name, 'name', 160, 'namn', true),
    text(params.description, 'description', 500, 'beskrivning'),
    text(params.welcomeTitle, 'welcome_title', 160, 'rubrik'),
    text(params.welcomeBody, 'welcome_body', 2000, 'ingress'),
    text(params.thankYouMessage, 'thank_you_message', 500, 'tacktext')
  ]) {
    if (!res.ok) return res;
  }

  let questions: SurveyQuestion[] = current.questions;
  let removedQuestions = 0;
  if (params.questions !== undefined) {
    if (!Array.isArray(params.questions)) return fail('INVALID_VALUE', 'questions måste vara en lista.');
    const incoming = mergeSurveyQuestions(current.questions, params.questions).map((q) => {
      if (!q || typeof q !== 'object') return q;
      const r = { ...(q as Record<string, unknown>) };
      if (typeof r.prompt === 'string') r.prompt = sanitizePersonnummer(r.prompt);
      if (Array.isArray(r.choices)) r.choices = r.choices.map((c) => (typeof c === 'string' ? sanitizePersonnummer(c) : c));
      return r;
    });
    questions = sanitizeQuestions(normalizeSurveyQuestions(incoming));
    if (params.questions.length > 0 && questions.length === 0) {
      return fail('INVALID_VALUE', 'Ingen av frågorna gick att tolka — varje fråga behöver type och prompt, och val-frågor minst två alternativ.');
    }
    if (questions.length < params.questions.length) {
      return fail(
        'INVALID_VALUE',
        `${params.questions.length - questions.length} av frågorna gick inte att tolka (saknad type/prompt, eller en val-fråga med färre än två alternativ). Inget sparades.`
      );
    }
    if (current.is_active && questions.length === 0) {
      return fail('INVALID_VALUE', 'En publicerad enkät måste ha minst en fråga.');
    }
    const kept = new Set(questions.map((q) => q.id));
    removedQuestions = current.questions.filter((q) => !kept.has(q.id)).length;
    patch.questions = questions;
    changed.push('frågor');
  }
  if (changed.length === 0) return fail('INVALID_VALUE', 'Inget att ändra angavs.');

  try {
    await writeWithFallback(pb, (client) => client.collection(COLLECTION).update(current.id, patch), { fallbackOn404: true });
  } catch {
    return fail('DB_ERROR', 'Kunde inte spara enkäten.');
  }
  const name = typeof patch.name === 'string' ? patch.name : current.name;
  await logAgentAction(pb, {
    actor,
    action_type: 'update',
    collection: COLLECTION,
    record_id: current.id,
    field: 'content',
    after_value: { name, changed, question_count: questions.length, ...(removedQuestions ? { removed_questions: removedQuestions } : {}) }
  });
  return ok({
    surveyId: current.id,
    name,
    questionCount: questions.length,
    adminPath: surveyPath(current.id),
    changed,
    removedQuestions,
    published: current.is_active
  });
}
