import { getCurrentUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import {
  discardMeetingAction,
  endMeetingAction,
  generateMeetingProtocolAction,
  getMeetingAction,
  getMeetingPrefillAction,
  listMeetingPeopleAction,
  listMeetingStartupsAction,
  saveMeetingToStartupAction,
  startMeetingAction,
  structureMeetingTranscriptAction
} from '@/lib/actions/meetings';
import { normalizeMeetingClientStats, type Role } from '@platform/shared';

/**
 * Mötesläget (CLAUDE.md § 34.7): mötespanelens anrop till servern.
 *
 * Route handler, inte server actions. Ett möte hålls öppet i en flik i en
 * halvtimme eller mer, och server actions byter id vid varje deploy (§ 17.8):
 * en deploy under mötet gjorde att "Avsluta mötet" och "Spara" kastade ett fel
 * som panelen inte fångade, och mötet såg ut att ha försvunnit. Server actions
 * körs dessutom en i taget per flik, så ett långsamt protokoll för ett långt
 * möte höll sparandet i kö.
 *
 * Logiken är oförändrad — varje operation anropar samma funktion som förut
 * (`lib/actions/meetings.ts`), med samma roll- och ägarkontroll. Ljudet går
 * aldrig hit; avsnitten laddas upp via `/api/chat/meeting/segment`.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Protokollet för ett tretimmarsmöte summeras i flera steg.
export const maxDuration = 300;

const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];
const ID_RE = /^[a-z0-9]{1,30}$/i;
// Transkriptet (upp till 300 000 tecken för ett möte på tre timmar) och
// protokollet följer med när mötet sparas.
const MAX_BODY_CHARS = 1_000_000;

// AI-stegen kostar: ett tak per användare utöver månadstaket (§ 9.6).
const AI_WINDOW_MS = 10 * 60 * 1000;
const AI_MAX_PER_USER = 30;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function textList(value: unknown, maxItems: number, maxChars: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    out.push(item.slice(0, maxChars));
    if (out.length >= maxItems) break;
  }
  return out;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ op: string }> }
): Promise<Response> {
  // Bara anrop från appen själv (inloggningscookien är SameSite=Lax).
  if (req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Åtkomst nekad.' }, 403);
  const user = await getCurrentUser();
  if (!user) return json({ error: 'Ej inloggad.' }, 401);
  if (!hasRole(user.roles, STAFF_ROLES)) return json({ error: 'Åtkomst nekad.' }, 403);

  const { op } = await context.params;

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_CHARS) return json({ error: 'För stor begäran.' }, 413);
    if (raw.trim()) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return json({ error: 'Body måste vara ett JSON-objekt.' }, 400);
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return json({ error: 'Body måste vara JSON.' }, 400);
  }

  const meetingId = text(body.meetingId, 40).trim();
  const needsMeeting = ['end', 'get', 'protocol', 'turns', 'save', 'discard'].includes(op);
  if (needsMeeting && !ID_RE.test(meetingId)) return json({ error: 'Mötet hittades inte.' }, 400);

  if (op === 'protocol' || op === 'turns') {
    const key = `meeting-ai:${user.id}`;
    const limited = await checkRateLimit(key, AI_MAX_PER_USER);
    if (limited.blocked) {
      return json({ error: 'För många AI-körningar just nu. Vänta en stund och försök igen.' }, 429);
    }
    await recordFailure(key, AI_WINDOW_MS);
  }

  try {
    switch (op) {
      case 'startups':
        return json(await listMeetingStartupsAction());
      case 'people':
        return json(await listMeetingPeopleAction());
      case 'prefill':
        return json(await getMeetingPrefillAction());
      case 'start': {
        const kind = text(body.kind, 20);
        return json(
          await startMeetingAction({
            kind: kind === 'internal' || kind === 'external' || kind === 'startup' ? kind : null,
            startupId: text(body.startupId, 40) || null,
            counterpart: text(body.counterpart, 300) || null,
            title: text(body.title, 300) || null,
            participants: textList(body.participants, 20, 120) ?? null,
            consentConfirmed: body.consentConfirmed === true
          })
        );
      }
      case 'end': {
        const res = await endMeetingAction(meetingId);
        // Hur inspelningen gick, utan text ur mötet — så att ett möte som blev
        // tomt går att förklara i efterhand ur loggen.
        const stats = normalizeMeetingClientStats(body.stats);
        console.info('[meeting] avslutat', {
          userId: user.id,
          ok: !res.error,
          storedSegments: res.meeting?.segments.length ?? null,
          transcriptChars: res.meeting?.transcript.length ?? null,
          client: stats
        });
        return json(res);
      }
      case 'get':
        return json(await getMeetingAction(meetingId));
      case 'protocol':
        return json(await generateMeetingProtocolAction(meetingId));
      case 'turns':
        return json(
          await structureMeetingTranscriptAction(meetingId, {
            participants: textList(body.participants, 20, 120)
          })
        );
      case 'save':
        return json(
          await saveMeetingToStartupAction(meetingId, {
            startupId: text(body.startupId, 40) || undefined,
            confidential: body.confidential === true,
            includeTranscript: body.includeTranscript !== false,
            protocolText: text(body.protocolText, 60_000),
            // Kapas inte här: sparfunktionen har taket och SÄGER när något
            // inte rymdes (ett transkript får aldrig kortas tyst, § 34.7).
            transcriptText: typeof body.transcriptText === 'string' ? body.transcriptText : undefined,
            participants: textList(body.participants, 20, 120),
            actionItems: textList(body.actionItems, 20, 800)
          })
        );
      case 'discard':
        return json(await discardMeetingAction(meetingId));
      default:
        return json({ error: 'Okänd operation.' }, 404);
    }
  } catch (err) {
    console.error('[meeting] operationen misslyckades', {
      op,
      userId: user.id,
      status: (err as { status?: number } | null)?.status ?? null
    });
    return json({ error: 'Något gick fel på servern. Mötet finns kvar — försök igen.' }, 500);
  }
}
