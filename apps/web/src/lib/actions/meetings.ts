'use server';

import { revalidatePath } from 'next/cache';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { escFilter } from '@/lib/pb-filter';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import { writeWithFallback } from '@/lib/core/write/helpers';
import {
  MEETING_COLLECTION,
  describeMeetingStoreError,
  loadOwnedMeeting,
  meetingWriteWithFallback,
  type MeetingRow
} from '@/lib/meetings/access';
import {
  generateMeetingProtocol,
  structureMeetingTranscript
} from '@/lib/ai/meeting-protocol';
import {
  findIntegrationRow,
  getActiveTokens,
  markExpired
} from '@/lib/app-integrations/storage';
import { outlookCalendarProvider } from '@/lib/app-integrations/providers/outlook_calendar/provider';
import { fetchCalendarEvents } from '@/lib/app-integrations/providers/outlook_calendar/calendar';
import {
  matchEventsToContacts,
  type EmailIndex
} from '@/lib/app-integrations/providers/outlook_calendar/match';
import {
  LEGACY_MEETING_TRANSCRIPT_CHARS,
  MAX_MEETING_ACTION_ITEMS,
  MAX_MEETING_NOTE_CHARS,
  MAX_MEETING_TRANSCRIPT_CHARS,
  capMeetingTranscript,
  MAX_MEETING_PEOPLE,
  MAX_MEETING_TITLE,
  MEETING_KIND_LABELS,
  MEETING_NOTE_TRANSCRIPT_HEADING,
  anonymizeMeetingSpeakers,
  assembleMeetingTranscript,
  buildMeetingPeople,
  formatMeetingDuration,
  isResumableMeetingStatus,
  meetingActionDueDate,
  meetingSegmentsDuration,
  meetingWallDuration,
  normalizeMeetingParticipants,
  isStaleMeeting,
  meetingProtocolFilename,
  meetingSubjectLabel,
  normalizeMeetingActionItem,
  normalizeMeetingCounterpart,
  normalizeMeetingKind,
  normalizeMeetingSegments,
  stockholmDateKey,
  type MeetingKind,
  type MeetingPersonOption,
  type MeetingSegment,
  type MeetingStatus
} from '@platform/shared';
import { createUserFileRecord } from '@/lib/user-files.server';
import { createTask } from '@/lib/core/write/tasks';
import type { Actor } from '@/lib/core/write/types';
import { LockTimeoutError, withDistributedLock } from '@/lib/distributed-lock';
import { indexUserFile } from '@/lib/ai/rag';
import { RAG_MAX_USER_FILE_CHARS } from '@/lib/user-files-index.server';
import { logIndexUsage } from '@/lib/ai/usage';
import type PocketBase from 'pocketbase';
import { getSuperuserPbOrNull } from '@/lib/integrations/credentials';

/**
 * Mötesläge i chatten (CLAUDE.md § 34) — server actions.
 *
 * Ljudet går ALDRIG genom dessa actions (segmenten laddas upp via route-
 * handlern /api/chat/meeting/segment, § 18.2-mönstret). Här hanteras
 * livscykeln: starta (efter samtyckesgrinden), avsluta, granska (AI-protokoll
 * + turindelning), spara på bolagskortet och purge.
 *
 * Säkerhet: `meeting_transcripts` är STRIKT ägaren-bara (RLS, migration
 * 1700000142) och alla läsningar går via användarens token; ägar-/tenant-
 * verifiering görs dessutom i koden (defense-in-depth, § 17.8-mönstret).
 * SPARANDET är en mänsklig knapptryckning — inte ett agent-skriv — därför får
 * coachen här välja `confidential`, vilket chatt-agentens `create_startup_note`
 * med rätta aldrig får (§ 33).
 */

const STAFF_ROLES = ['admin', 'incubator_lead', 'coach', 'mentor'] as const;
const COLLECTION = MEETING_COLLECTION;

async function requireStaff() {
  const user = await requireUser();
  if (!hasRole(user.roles, [...STAFF_ROLES])) {
    throw new Error('Åtkomst nekad.');
  }
  return user;
}

export interface MeetingStartupOption {
  id: string;
  name: string;
}

export interface MeetingDto {
  id: string;
  status: MeetingStatus;
  /** Mötestyp (startup/internal/external); saknat fält ⇒ startup. */
  kind: MeetingKind;
  /** Motpart för internt/externt möte (fritext). */
  counterpart: string;
  title: string;
  startupId: string;
  startupName: string;
  segments: MeetingSegment[];
  /** Transkriptet med tidsstämplar (`[12:30]`) per avsnitt/replik. */
  transcript: string;
  /** Deltagarnas namn som coachen angav (för att döpa talarna). */
  participants: string[];
  /** Mötets längd i sekunder (ur segmenten, annars väggklockan). */
  durationSeconds: number | null;
  startedAt?: string;
  endedAt?: string;
}

async function startupName(
  pb: PocketBase,
  tenant: string,
  startupId: string
): Promise<string> {
  if (!startupId) return '';
  try {
    const s = await pb
      .collection('startups')
      .getOne<{ id: string; tenant?: string; name?: string }>(startupId, {
        fields: 'id,tenant,name'
      });
    if (String(s.tenant ?? '') !== tenant) return '';
    return s.name || '';
  } catch {
    return '';
  }
}

function toDto(row: MeetingRow, resolvedStartupName: string): MeetingDto {
  return {
    id: row.id,
    status: row.status,
    kind: normalizeMeetingKind(row.kind),
    counterpart: normalizeMeetingCounterpart(row.counterpart),
    title: row.title || '',
    startupId: row.startup || '',
    startupName: resolvedStartupName,
    segments: normalizeMeetingSegments(row.segments),
    transcript: assembleMeetingTranscript(row.segments, { timestamps: true }),
    participants: normalizeMeetingParticipants(row.participants),
    durationSeconds:
      meetingSegmentsDuration(row.segments) ?? meetingWallDuration(row.started_at, row.ended_at),
    startedAt: row.started_at,
    endedAt: row.ended_at
  };
}

/**
 * Purgar ägarens gamla mötesrader (lagringsminimering, GDPR § 5): osparade
 * möten äldre än MEETING_STALE_DAYS och kastade möten raderas. SPARADE möten
 * (status `saved`) är arkivet i Mina möten (§ 34.6) och rörs inte — deras
 * råtranskript tömdes redan vid sparandet. Best-effort — får aldrig fälla
 * anropande flöde.
 */
async function purgeStaleMeetings(pb: PocketBase, userId: string): Promise<void> {
  try {
    const rows = await pb.collection(COLLECTION).getList<MeetingRow>(1, 50, {
      filter: `owner = "${escFilter(userId)}" && status != "saved"`,
      fields: 'id,status,updated',
      sort: 'updated'
    });
    for (const row of rows.items) {
      if (row.status === 'saved') continue;
      const stale = isStaleMeeting(row.updated);
      const leftover = row.status === 'discarded';
      if (stale || leftover) {
        await meetingWriteWithFallback(pb, (client) =>
          client.collection(COLLECTION).delete(row.id)
        ).catch(() => undefined);
      }
    }
  } catch {
    /* best-effort */
  }
}

/** Bolagslistan för mötespanelens väljare (tenant-scopad via RLS). */
export async function listMeetingStartupsAction(): Promise<{
  error?: string;
  startups?: MeetingStartupOption[];
}> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const res = await pb
      .collection('startups')
      .getList<{ id: string; name: string }>(1, 200, {
        filter: `tenant = "${escFilter(user.tenant)}"`,
        fields: 'id,name',
        sort: 'name'
      });
    return { startups: res.items.map((s) => ({ id: s.id, name: s.name })) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte hämta bolagen.' };
  }
}

/**
 * Plattformens användare som kan väljas som mötesdeltagare (§ 34.6): Movexums
 * personal och bolagens medlemmar i den inloggades tenant. Bara id,
 * visningsnamn, krets och bolagskoppling lämnar servern — aldrig e-post. Ett
 * val lägger NAMNET i mötets deltagarlista; inget användar-id sparas.
 */
export async function listMeetingPeopleAction(): Promise<{
  error?: string;
  people?: MeetingPersonOption[];
  meId?: string;
}> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    interface UserRow {
      id: string;
      display_name?: string;
      roles?: unknown;
      linked_startups?: unknown;
    }
    const read = async (client: PocketBase): Promise<UserRow[]> => {
      const rows: UserRow[] = [];
      const perPage = 200;
      for (let page = 1; rows.length < MAX_MEETING_PEOPLE; page += 1) {
        const res = await client.collection('users').getList<UserRow>(page, perPage, {
          filter: client.filter('tenant = {:tenant}', { tenant: user.tenant }),
          fields: 'id,display_name,roles,linked_startups',
          sort: 'display_name,id',
          skipTotal: true
        });
        rows.push(...res.items);
        if (res.items.length < perPage) break;
      }
      return rows;
    };

    let rows: UserRow[] = [];
    let failed = false;
    try {
      rows = await read(pb);
    } catch {
      failed = true;
    }
    // Den inloggade finns alltid i sin egen tenant — ett tomt svar betyder att
    // listregeln tyst nekade (§ 21.3), inte att tenanten saknar användare.
    // Rollen är redan prövad och tenant-filtret sätts här, så reserven ger
    // ingen ny åtkomst.
    if (failed || rows.length === 0) {
      const su = await getSuperuserPbOrNull();
      if (su) rows = await read(su);
      else if (failed) return { error: 'Kunde inte hämta användarna.' };
    }
    return { people: buildMeetingPeople(rows), meId: user.id };
  } catch (err) {
    console.warn('[meetings] list people failed', {
      status: (err as { status?: number } | null)?.status ?? null
    });
    return { error: 'Kunde inte hämta användarna.' };
  }
}

export interface StartMeetingInput {
  /** Mötestyp (default `startup`). */
  kind?: MeetingKind | null;
  startupId?: string | null;
  /** Motpart för internt/externt möte (fritext: organisation/forum, inga personnamn). */
  counterpart?: string | null;
  title?: string | null;
  /** Deltagarnas namn (valfritt) — bara för att döpa talarna i transkriptet. */
  participants?: string[] | string | null;
  /** Coachens bekräftelse av samtyckesgrinden (MEETING_CONSENT_TEXT). */
  consentConfirmed: boolean;
}

/**
 * Startar ett möte. Kräver att samtyckesgrinden är bekräftad (GDPR art. 7 —
 * mötet spelar in ANDRA människor än användaren själv); tidpunkten stämplas
 * som bevis. Själva ljudet hanteras aldrig här.
 */
export async function startMeetingAction(
  input: StartMeetingInput
): Promise<{ error?: string; meetingId?: string }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();

    if (!input.consentConfirmed) {
      return { error: 'Bekräfta att deltagarna är informerade innan mötet startas.' };
    }

    await purgeStaleMeetings(pb, user.id);

    const kind = normalizeMeetingKind(input.kind);
    const counterpart = kind === 'startup' ? '' : normalizeMeetingCounterpart(input.counterpart);
    // Bolag hör bara till bolagsmöten; internt/externt bär i stället en
    // motparts-etikett (fritext, cappad — ingen relation, ingen PII avsedd).
    const startupId = kind === 'startup' ? (input.startupId || '').trim() : '';
    if (startupId) {
      const name = await startupName(pb, user.tenant, startupId);
      if (!name) return { error: 'Bolaget hittades inte i din organisation.' };
    }

    const nowIso = new Date().toISOString();
    // Superuser-fallback vid PB v0.23.4:s tysta regel-nekande (§ 21.3) —
    // tenant/owner sätts explicit från den verifierade användaren, aldrig
    // från klienten, så fallbacken ändrar ingen behörighetsgräns.
    const created = await meetingWriteWithFallback(pb, (client) =>
      client.collection(COLLECTION).create<{ id: string; kind?: string }>({
        tenant: user.tenant,
        owner: user.id,
        startup: startupId || null,
        kind,
        counterpart,
        status: 'recording',
        title: String(input.title || '')
          .trim()
          .slice(0, MAX_MEETING_TITLE),
        segments: [],
        // Saknas fältet (migration 1700000226 ej körd) släpper PB det tyst —
        // deltagarna följer ändå med klienten till granskningen.
        participants: normalizeMeetingParticipants(input.participants).map((n) =>
          sanitizePersonnummer(n)
        ),
        consent_confirmed_at: nowIso,
        started_at: nowIso
      })
    );
    // Schema-drift (§ 30.4-invarianten): PB släpper okända fält TYST. Ett
    // internt/externt möte på en instans utan migration 1700000148 skulle då
    // tyst bli ett bolagsmöte utan bolag — säg det i stället.
    if (kind !== 'startup' && normalizeMeetingKind(created.kind) !== kind) {
      await meetingWriteWithFallback(pb, (client) =>
        client.collection(COLLECTION).delete(created.id)
      ).catch(() => undefined);
      return {
        error:
          'Mötestyper (internt/externt) kräver migration 1700000148 på PocketBase-instansen. ' +
          'Kör migrationerna/redeploya PB, eller starta mötet som bolagsmöte så länge.'
      };
    }
    return { meetingId: created.id };
  } catch (err) {
    return { error: describeMeetingStoreError(err, 'Kunde inte starta mötet.') };
  }
}

/** Avslutar inspelningen (transkriptet finns kvar för granskning). */
export async function endMeetingAction(
  meetingId: string
): Promise<{ error?: string; meeting?: MeetingDto }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return { error: 'Mötet hittades inte.' };
    if (row.status === 'recording') {
      await meetingWriteWithFallback(pb, (client) =>
        client.collection(COLLECTION).update(row.id, {
          status: 'ended',
          ended_at: new Date().toISOString()
        })
      );
      row.status = 'ended';
      row.ended_at = new Date().toISOString();
    }
    const name = row.startup ? await startupName(pb, user.tenant, row.startup) : '';
    return { meeting: toDto(row, name) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte avsluta mötet.' };
  }
}

/** Kastar mötet — transkriptet raderas permanent (inget sparas). */
export async function discardMeetingAction(meetingId: string): Promise<{ error?: string }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return {};
    await meetingWriteWithFallback(pb, (client) => client.collection(COLLECTION).delete(row.id));
    return {};
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte radera mötet.' };
  }
}

/** Hämtar ett möte (för återupptagen granskning). */
export async function getMeetingAction(
  meetingId: string
): Promise<{ error?: string; meeting?: MeetingDto }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return { error: 'Mötet hittades inte.' };
    const name = row.startup ? await startupName(pb, user.tenant, row.startup) : '';
    return { meeting: toDto(row, name) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte hämta mötet.' };
  }
}

export interface ResumableMeeting {
  id: string;
  status: MeetingStatus;
  title: string;
  startedAt?: string;
  segmentCount: number;
}

/**
 * Ägarens oavslutade möten (för "återuppta"-bannern i chatten). Purgar
 * samtidigt gamla rader (lagringsminimering).
 */
export async function listResumableMeetingsAction(): Promise<{
  meetings: ResumableMeeting[];
}> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    await purgeStaleMeetings(pb, user.id);
    const rows = await pb.collection(COLLECTION).getList<MeetingRow>(1, 10, {
      filter: `owner = "${escFilter(user.id)}" && (status = "recording" || status = "ended")`,
      sort: '-updated'
    });
    return {
      meetings: rows.items
        .filter((r) => isResumableMeetingStatus(r.status))
        .map((r) => ({
          id: r.id,
          status: r.status,
          title: r.title || 'Möte utan titel',
          startedAt: r.started_at,
          segmentCount: normalizeMeetingSegments(r.segments).length
        }))
    };
  } catch {
    return { meetings: [] };
  }
}

/** Genererar protokollutkast (Fas 2). Visas i granskningsvyn — sparas inte här. */
export async function generateMeetingProtocolAction(
  meetingId: string
): Promise<{ error?: string; protocol?: string }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return { error: 'Mötet hittades inte.' };
    const transcript = assembleMeetingTranscript(row.segments);
    const res = await generateMeetingProtocol(pb, user, transcript);
    if (!res.ok) return { error: res.error };
    return { protocol: res.text };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte generera protokollet.' };
  }
}

/**
 * Fas 2: LLM-gissad turindelning (anonyma "Talare 1/2"-etiketter, ren
 * textbearbetning — ingen röstanalys, § 31.4). Resultatet visas i
 * granskningsvyn där coachen redigerar och ev. döper talarna själv.
 */
export async function structureMeetingTranscriptAction(
  meetingId: string,
  options: { participants?: string[] } = {}
): Promise<{ error?: string; transcript?: string }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return { error: 'Mötet hittades inte.' };
    const transcript = assembleMeetingTranscript(row.segments, { timestamps: true });
    // Namnen används bara om det TYDLIGT framgår av samtalet vem som talar
    // (tilltal, presentation) — modellen gissar aldrig, och ingen röstanalys
    // görs (§ 34.4). De följer bara med till den isolerade turindelningen.
    const participants = normalizeMeetingParticipants(
      options.participants ?? row.participants
    ).map((n) => sanitizePersonnummer(n));
    const res = await structureMeetingTranscript(pb, user, transcript, { participants });
    if (!res.ok) return { error: res.error };
    return { transcript: res.text };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte dela upp transkriptet.' };
  }
}

export interface SaveMeetingInput {
  /** Krävs för bolagsmöten; ignoreras för interna/externa (de sparas i Filer). */
  startupId?: string;
  /** Konfidentiell anteckning — coachens MÄNSKLIGA val (agentvägen får aldrig). */
  confidential: boolean;
  /** Bifoga hela transkriptet i anteckningen (annars bara protokollet). */
  includeTranscript: boolean;
  /** Det granskade/redigerade protokollet. */
  protocolText: string;
  /** Ev. redigerat transkript (default: det sammansatta ur segmenten). */
  transcriptText?: string;
  /** Deltagarna (namn) — sparas med mötet i Mina möten, inte på bolagskortet. */
  participants?: string[];
  /**
   * Åtgärdspunkter som coachen valt i granskningen — blir kort i hens
   * Mina uppgifter (§ 44.3). Utelämnad/tom lista = inga kort.
   */
  actionItems?: string[];
}

/**
 * Sparar mötet som anteckning på bolagskortet + loggar i aktivitetsfeeden,
 * och PURGAR sedan råtranskriptet (lagringsminimering — anteckningen är
 * arkivet). Personnummer saneras på skrivvägen (§ 15.6-regexen) — folk säger
 * personnummer högt i möten.
 */
export interface SaveMeetingResult {
  error?: string;
  kind?: MeetingKind;
  /** Bolagsmöte: anteckningen på bolagskortet. */
  noteId?: string;
  startupId?: string;
  startupName?: string;
  /** Internt/externt möte: filen i Filer. */
  fileId?: string;
  filename?: string;
  /** Läsbar etikett för vem/vad mötet gällde. */
  subject?: string;
  /** Mötet i Mina möten (saknas när arkiveringen inte kunde göras). */
  meetingId?: string;
  /** Antal åtgärdspunkter som blev kort i Mina uppgifter. */
  tasksCreated?: number;
  /** Icke-blockerande varning (t.ex. schemadrift). */
  warning?: string;
}

/**
 * Åtgärdspunkterna från ett sparat möte → kort i coachens Mina uppgifter
 * (§ 44.3). Körs EFTER att anteckningen/filen sparats, på punkter coachen
 * själv valt i granskningen (människa-i-loopen, art. 14) — ingen AI-inferens
 * här. Går genom det delade skrivlagret (roll, personnummer-sanering, audit).
 *
 * `startupId` sätts bara för en icke-konfidentiell bolagsanteckning: korten
 * syns då även på bolagets tavla, och protokollet de kommer ur är redan
 * synligt där. Konfidentiella och interna/externa möten ger fristående kort.
 * Fail-soft: ett kort som inte kan skapas stoppar aldrig sparandet.
 */
async function createMeetingActionTasks(
  pb: PocketBase,
  user: { id: string; tenant: string; roles: string[] },
  input: { items: unknown; startupId?: string; origin: string }
): Promise<{ created: number; failed: number }> {
  if (!Array.isArray(input.items)) return { created: 0, failed: 0 };
  const titles: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.items) {
    const title = normalizeMeetingActionItem(raw);
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
    if (titles.length >= MAX_MEETING_ACTION_ITEMS) break;
  }
  if (titles.length === 0) return { created: 0, failed: 0 };

  const actor: Actor = {
    kind: 'user',
    id: user.id,
    tenant: user.tenant,
    roles: user.roles as Actor['roles']
  };
  const todayKey = stockholmDateKey(new Date());
  let created = 0;
  let failed = 0;
  // I tur och ordning: korten får samma ordning som protokollet i loggen.
  for (const title of titles) {
    const res = await createTask(pb, actor, {
      description: title,
      startupId: input.startupId || null,
      kind: 'followup',
      status: 'open',
      dueAt: meetingActionDueDate(title, todayKey),
      details: input.origin
    }).catch(() => null);
    if (res?.ok) created++;
    else failed++;
  }
  if (failed > 0) {
    console.error('[meetings] action tasks failed', { tenant: user.tenant, created, failed });
  }
  return { created, failed };
}

function actionTaskWarning(failed: number): string | undefined {
  if (failed <= 0) return undefined;
  return failed === 1
    ? 'En åtgärdspunkt kunde inte läggas i Mina uppgifter — lägg till den där för hand.'
    : `${failed} åtgärdspunkter kunde inte läggas i Mina uppgifter — lägg till dem där för hand.`;
}

/**
 * Sparar mötet — bolagsmöten som anteckning på bolagskortet (+ feed-rad),
 * interna/externa möten som Markdown-fil i coachens personliga Filer
 * (`user_files`, strikt ägaren-bara § 17.2 — `notes` kräver ett bolag och
 * ett internt protokoll ska inte ligga på något bolagskort). Därefter
 * PURGAS råtranskriptet (lagringsminimering — anteckningen/filen är
 * arkivet). Personnummer saneras på skrivvägen (§ 15.6-regexen) — folk
 * säger personnummer högt i möten.
 */
export async function saveMeetingToStartupAction(
  meetingId: string,
  input: SaveMeetingInput
): Promise<SaveMeetingResult> {
  // Lås per möte: två samtidiga sparanden (två flikar, dubbelklick) får inte
  // båda läsa `ended` och skapa två anteckningar/filer. Statusen läses om
  // INNE i låset (`status === 'saved'` ⇒ fel). Inbäddningen av en fil kan ta
  // tid, därav den längre TTL:en.
  if (!/^[a-z0-9]{1,30}$/i.test(meetingId)) return { error: 'Mötet hittades inte.' };
  try {
    return await withDistributedLock(
      `meeting-save:${meetingId}`,
      () => saveMeetingUnlocked(meetingId, input),
      { ttlMs: 120_000, waitMs: 5_000 }
    );
  } catch (err) {
    if (err instanceof LockTimeoutError) {
      return { error: 'Mötet sparas redan — vänta en stund och kontrollera Mina möten.' };
    }
    return { error: err instanceof Error ? err.message : 'Kunde inte spara mötet.' };
  }
}

/** Varningen när transkriptets slut inte rymdes — visas alltid för coachen. */
function transcriptCutWarning(dropped: number): string {
  return (
    `Transkriptet var för långt för att sparas helt — de sista ${dropped.toLocaleString('sv-SE')} ` +
    'tecknen saknas i det sparade mötet. Protokollet är sparat i sin helhet.'
  );
}

/** Avvisade PocketBase just det här fältet (valideringsfel)? */
function pbFieldRejected(err: unknown, field: string): boolean {
  const data = (err as { response?: { data?: Record<string, unknown> } } | null)?.response?.data;
  return Boolean(data && typeof data === 'object' && field in data);
}

async function saveMeetingUnlocked(
  meetingId: string,
  input: SaveMeetingInput
): Promise<SaveMeetingResult> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return { error: 'Mötet hittades inte.' };
    // Ett sparat möte ligger kvar i Mina möten — ett andra sparande skulle
    // skapa en dubblett av anteckningen/filen.
    if (row.status === 'saved') return { error: 'Mötet är redan sparat — se Mina möten.' };

    const kind = normalizeMeetingKind(row.kind);
    const counterpart = normalizeMeetingCounterpart(row.counterpart);

    const protocol = sanitizePersonnummer(String(input.protocolText || '').trim()).slice(
      0,
      MAX_MEETING_NOTE_CHARS
    );
    // Transkriptet kapas aldrig tyst (§ 34.7): taket rymmer ett möte på tre
    // timmar, och skulle något ändå kapas får coachen veta det — råtexten
    // töms när mötet sparats.
    const fullTranscript = input.includeTranscript
      ? sanitizePersonnummer(
          String(input.transcriptText ?? '').trim() ||
            assembleMeetingTranscript(row.segments, { timestamps: true })
        )
      : '';
    const capped = capMeetingTranscript(fullTranscript, MAX_MEETING_TRANSCRIPT_CHARS);
    const transcript = capped.text;
    let transcriptWarning = capped.cut ? transcriptCutWarning(capped.dropped) : undefined;
    const participants = normalizeMeetingParticipants(
      input.participants ?? row.participants
    ).map((n) => sanitizePersonnummer(n));
    const durationSeconds =
      meetingSegmentsDuration(row.segments) ??
      meetingWallDuration(row.started_at, row.ended_at || new Date().toISOString());
    const durationLabel = formatMeetingDuration(durationSeconds);
    if (!protocol && !transcript) {
      return { error: 'Det finns inget protokoll eller transkript att spara.' };
    }

    const title = (row.title || '').trim();
    const dateIso = row.started_at || new Date().toISOString();
    const dateLabel = dateIso.slice(0, 10);

    if (kind !== 'startup') {
      // ── Internt/externt: Markdown-fil i ägarens Filer ──────────────────
      const subject = meetingSubjectLabel({ kind, counterpart });
      const md: string[] = [];
      md.push(`# Mötesanteckning — ${subject}${title ? ` — ${title}` : ''}`);
      md.push([MEETING_KIND_LABELS[kind], dateLabel, durationLabel].filter(Boolean).join(' · '));
      // Filen är coachens egen (ägaren-bara) — deltagarna får stå här.
      if (participants.length > 0) md.push(`Deltagare: ${participants.join(', ')}`);
      if (protocol) md.push(protocol);
      if (transcript) md.push(`## Transkript (AI-transkriberat, Voxtral)\n\n${transcript}`);
      md.push('_Genererat med stöd av AI (Voxtral/Mistral, EU) – verifierat av coach före sparande._');
      // Protokoll och transkript har redan sina egna tak — filen kapas inte.
      const content = md.join('\n\n');
      const bytes = new TextEncoder().encode(content);
      const filename = meetingProtocolFilename({ kind, counterpart, title, dateIso });

      let file: { id: string };
      try {
        file = await createUserFileRecord(
          pb,
          { id: user.id, tenant: user.tenant },
          {
            file: new Blob([bytes], { type: 'text/markdown' }),
            filename,
            mime: 'text/markdown',
            sizeBytes: bytes.byteLength,
            // Protokollet är AI-utkast + mänsklig redigering — märks som
            // genererat (art. 50) och sorteras direkt under Rapporter &
            // uppföljning (§ 24) utan AI-klassning.
            source: 'agent_generated',
            docKind: 'other',
            extra: { topic: 'rapporter_uppfoljning', topic_status: 'confirmed' }
          }
        );
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Kunde inte spara filen i Filer.' };
      }

      // Gör protokollet sökbart i chatten direkt (`search_my_files`, § 27) —
      // texten är redan personnummer-sanerad. Best-effort: ett indexfel får
      // aldrig stoppa sparandet (filen finns; chatten indexerar den när den
      // läses via `read_my_file`).
      try {
        // Sökindexet har ett eget tak (fältet rymmer 320 000 tecken); filen
        // själv är hel.
        const searchable = content.slice(0, RAG_MAX_USER_FILE_CHARS);
        await pb.collection('user_files').update(file.id, { extracted_text: searchable });
        const idx = await indexUserFile(pb, {
          tenant: user.tenant,
          owner: user.id,
          sourceId: file.id,
          text: searchable
        });
        void logIndexUsage(pb, { tenant: user.tenant, userId: user.id }, idx.usage);
      } catch {
        /* fail-soft */
      }

      const archived = await archiveSavedMeeting(pb, row.id, {
        summary: protocol,
        participants,
        durationSeconds,
        savedFile: file.id
      });

      const tasks = await createMeetingActionTasks(pb, user, {
        items: input.actionItems,
        origin: `Från möte ${dateLabel}${title ? `: ${title}` : ''}`
      });

      revalidatePath('/filer');
      revalidatePath('/chatt');
      revalidatePath('/mina-moten');
      revalidatePath('/inkorg');
      return {
        kind,
        fileId: file.id,
        filename,
        subject,
        meetingId: archived.ok ? row.id : undefined,
        tasksCreated: tasks.created,
        warning:
          [transcriptWarning, archived.warning, actionTaskWarning(tasks.failed)]
            .filter(Boolean)
            .join(' ') || undefined
      };
    }

    // ── Bolagsmöte: anteckning på bolagskortet ───────────────────────────
    const startupId = (input.startupId || '').trim();
    if (!startupId) return { error: 'Välj vilket bolagskort mötet ska sparas på.' };
    const name = await startupName(pb, user.tenant, startupId);
    if (!name) return { error: 'Bolaget hittades inte i din organisation.' };

    // Protokollet i texten, transkriptet i ett eget fält (§ 34.6) så
    // bolagskortet kan fälla ihop det och så det aldrig hamnar i den kurerade
    // AI-kontexten (som bara läser `body`). Deltagarnas namn skrivs INTE i
    // texten — den når AI-kontexten; namnen finns bara i transkriptets
    // talaretiketter och i Mina möten.
    const disclaimer =
      'Genererat med stöd av AI (Voxtral/Mistral, EU) – verifierat av coach före sparande.';
    const header =
      `Mötesanteckning${title ? ` — ${title}` : ''} (${dateLabel}` +
      `${durationLabel ? `, ${durationLabel}` : ''})`;
    const body = [header, protocol, disclaimer].filter(Boolean).join('\n\n');
    let transcriptField = transcript;

    const createNote = (transcriptText: string) =>
      writeWithFallback(pb, (client) =>
        client.collection('notes').create<{ id: string; transcript?: unknown }>({
          startup: startupId,
          author: user.id,
          body,
          transcript: transcriptText,
          confidential: Boolean(input.confidential)
        })
      );

    let note: { id: string; transcript?: unknown };
    try {
      note = await createNote(transcriptField);
    } catch (err) {
      // Ett schema från före migration 1700000235 rymmer 150 000 tecken i
      // fältet och avvisar ett längre transkript. Spara då det som ryms och
      // säg det — hellre än att ett långt möte inte går att spara alls.
      if (
        transcriptField.length > LEGACY_MEETING_TRANSCRIPT_CHARS &&
        pbFieldRejected(err, 'transcript')
      ) {
        const legacy = capMeetingTranscript(transcriptField, LEGACY_MEETING_TRANSCRIPT_CHARS);
        try {
          note = await createNote(legacy.text);
        } catch (retryErr) {
          return {
            error: retryErr instanceof Error ? retryErr.message : 'Kunde inte spara anteckningen.'
          };
        }
        transcriptField = legacy.text;
        transcriptWarning =
          `${transcriptCutWarning(fullTranscript.length - legacy.text.length)} ` +
          'Databasen rymmer bara 150 000 tecken i fältet (kör migration 1700000235).';
      } else {
        return {
          error: err instanceof Error ? err.message : 'Kunde inte spara anteckningen.'
        };
      }
    }

    // Schemadrift (§ 24.4): utan `notes.transcript` släpper PB fältet tyst —
    // baka då in transkriptet i texten som förut så att inget går förlorat.
    let warning: string | undefined;
    if (transcriptField && typeof note.transcript !== 'string') {
      const legacyBody = [
        header,
        protocol,
        // Texten når AI-kontexten — talarnamnen anonymiseras här (§ 34.6).
        `${MEETING_NOTE_TRANSCRIPT_HEADING}\n\n${anonymizeMeetingSpeakers(transcriptField)}`,
        disclaimer
      ]
        .filter(Boolean)
        .join('\n\n');
      try {
        await writeWithFallback(pb, (client) =>
          client.collection('notes').update(note.id, { body: legacyBody })
        );
      } catch {
        /* protokollet är sparat; transkriptet kunde inte läggas till */
      }
      warning =
        'Transkriptet sparades i anteckningens text med anonyma talare (fältet för hopfällt transkript saknas — kör migration 1700000226).';
    }

    // Feed-rad (PII-fri: bolagsnamn + typ — aldrig protokolltext). Fail-soft:
    // en instans utan migration 1700000143 får anteckningen ändå.
    try {
      await writeWithFallback(pb, (client) =>
        client.collection('activities').create({
          startup: startupId,
          type: 'meeting',
          kind: 'meeting',
          title: title ? `Möte dokumenterat: ${title.slice(0, 150)}` : 'Möte dokumenterat via chatten',
          status: 'done',
          owner: user.id,
          completed_at: new Date().toISOString()
        })
      );
    } catch {
      /* fail-soft */
    }

    // Råtranskriptet töms (GDPR § 5 — anteckningen är arkivet); raden blir
    // kortet i Mina möten.
    const archived = await archiveSavedMeeting(pb, row.id, {
      summary: protocol,
      participants,
      durationSeconds,
      savedNote: note.id,
      startupId
    });

    // En konfidentiell anteckning ger fristående kort utan mötestitel — korten
    // ska inte peka ut bolaget eller mötet för andra än coachen själv.
    const confidential = Boolean(input.confidential);
    const tasks = await createMeetingActionTasks(pb, user, {
      items: input.actionItems,
      startupId: confidential ? undefined : startupId,
      origin: `Från möte ${dateLabel}${title && !confidential ? `: ${title}` : ''}`
    });

    revalidatePath(`/startups/${startupId}`);
    revalidatePath('/aktivitet');
    revalidatePath('/chatt');
    revalidatePath('/mina-moten');
    revalidatePath('/inkorg');
    return {
      kind,
      noteId: note.id,
      startupId,
      startupName: name,
      subject: name,
      meetingId: archived.ok ? row.id : undefined,
      tasksCreated: tasks.created,
      warning:
        [transcriptWarning, warning, archived.warning, actionTaskWarning(tasks.failed)]
          .filter(Boolean)
          .join(' ') || undefined
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte spara mötet.' };
  }
}

/**
 * Gör den sparade mötesraden till ett kort i Mina möten (§ 34.6): status
 * `saved`, protokollet som sammanfattning, länken till anteckningen/filen —
 * och TÖMMER råtranskriptet (det finns i anteckningen/filen, GDPR § 5).
 * Saknas arkivfälten (migration 1700000226 ej körd) raderas raden som förut,
 * så inget råtranskript blir liggande.
 */
async function archiveSavedMeeting(
  pb: PocketBase,
  meetingId: string,
  input: {
    summary: string;
    participants: string[];
    durationSeconds: number | null;
    savedNote?: string;
    savedFile?: string;
    startupId?: string;
  }
): Promise<{ ok: boolean; warning?: string }> {
  const nowIso = new Date().toISOString();
  try {
    const updated = await meetingWriteWithFallback(pb, (client) =>
      client.collection(COLLECTION).update<{ saved_at?: string }>(meetingId, {
        status: 'saved',
        segments: [],
        summary: input.summary.slice(0, 20000),
        participants: input.participants,
        duration_seconds: input.durationSeconds ?? null,
        saved_at: nowIso,
        saved_note: input.savedNote ?? null,
        saved_file: input.savedFile ?? null,
        ...(input.startupId ? { startup: input.startupId } : {}),
        ended_at: nowIso
      })
    );
    if (updated.saved_at) return { ok: true };
  } catch {
    /* faller igenom till radering nedan */
  }
  await meetingWriteWithFallback(pb, (client) =>
    client.collection(COLLECTION).delete(meetingId)
  ).catch(() => undefined);
  return {
    ok: false,
    warning: 'Mötet kunde inte läggas i Mina möten (kör migration 1700000226) — protokollet är sparat.'
  };
}

/**
 * Tar bort ett sparat möte ur Mina möten. Bara kortet raderas — anteckningen
 * på bolagskortet och filen i Filer finns kvar (de tas bort där).
 */
export async function deleteSavedMeetingAction(meetingId: string): Promise<{ error?: string }> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();
    const row = await loadOwnedMeeting(pb, meetingId, user);
    if (!row) return {};
    if (row.status !== 'saved') {
      return { error: 'Bara sparade möten kan tas bort här — granska eller kasta mötet i chatten.' };
    }
    await meetingWriteWithFallback(pb, (client) => client.collection(COLLECTION).delete(row.id));
    revalidatePath('/mina-moten');
    return {};
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Kunde inte ta bort mötet.' };
  }
}

export interface MeetingPrefill {
  title?: string;
  startupId?: string;
  startupName?: string;
}

/**
 * Fas 2: Outlook-förifyllnad. Pågår (eller strax börjar) ett kalendermöte
 * förifylls mötestitel — och bolag när deltagarna entydigt matchar ETT bolags
 * kontakter (§ 14.4: e-post läses transient, persisteras/loggas aldrig och
 * når aldrig AI-kontexten). Fail-soft: utan Outlook-koppling returneras {}.
 */
export async function getMeetingPrefillAction(): Promise<MeetingPrefill> {
  try {
    const user = await requireStaff();
    const pb = await getServerPb();

    const row = await findIntegrationRow(pb, user.id, 'outlook_calendar');
    if (!row || row.status !== 'active' || !row.auth_data) return {};

    let events: Awaited<ReturnType<typeof fetchCalendarEvents>> = [];
    try {
      const tokens = await getActiveTokens({ pb, row, provider: outlookCalendarProvider });
      const now = Date.now();
      events = await fetchCalendarEvents({
        tokens,
        from: new Date(now - 60 * 60 * 1000),
        to: new Date(now + 30 * 60 * 1000),
        timezone: 'Europe/Stockholm'
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Okänt fel mot Microsoft Graph.';
      await markExpired(pb, row.id, message).catch(() => undefined);
      return {};
    }

    // Välj eventet som pågår just nu (annars det som börjar inom 30 min).
    const nowTs = Date.now();
    const ongoing = events
      .filter((e) => !e.isAllDay)
      .map((e) => ({ e, start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }))
      .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end))
      .sort((a, b) => a.start - b.start)
      .find((x) => x.end > nowTs);
    if (!ongoing) return {};

    const prefill: MeetingPrefill = { title: ongoing.e.subject.slice(0, MAX_MEETING_TITLE) };

    // Transient e-postindex över tenantens bolagskontakter (aldrig sparat).
    try {
      const links = await pb
        .collection('startup_contacts')
        .getList<{
          id: string;
          startup: string;
          expand?: { contact?: { id: string; first_name?: string; last_name?: string; email?: string } };
        }>(1, 200, {
          filter: pb.filter('startup.tenant = {:t}', { t: user.tenant }),
          expand: 'contact'
        });
      const index: EmailIndex = new Map();
      for (const l of links.items) {
        const c = l.expand?.contact;
        const key = c?.email?.trim().toLowerCase();
        if (!c || !key) continue;
        const list = index.get(key) ?? [];
        list.push({
          kind: 'contact',
          refId: c.id,
          name: [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Kontakt',
          startupId: l.startup
        });
        index.set(key, list);
      }
      if (index.size > 0) {
        const [match] = matchEventsToContacts([ongoing.e], index);
        if (match && match.startupIds.length === 1) {
          const name = await startupName(pb, user.tenant, match.startupIds[0]);
          if (name) {
            prefill.startupId = match.startupIds[0];
            prefill.startupName = name;
          }
        }
      }
    } catch {
      /* matchning är best-effort */
    }

    return prefill;
  } catch {
    return {};
  }
}
