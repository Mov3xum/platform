import { NextResponse } from 'next/server';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { speechCostUsd, transcribeSpeech, VoiceError, voiceModel } from '@/lib/ai/voice';
import {
  MEETING_CONTEXT_VOCABULARY,
  buildContextBias,
  isDiarizationEnabled
} from '@/lib/ai/voice-transcription';
import { logAiUsage } from '@/lib/ai/usage';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { LockTimeoutError, withDistributedLock } from '@/lib/distributed-lock';
import { sanitizePersonnummer } from '@/lib/import/crm-excel';
import {
  MEETING_COLLECTION,
  loadOwnedMeeting,
  meetingWriteWithFallback
} from '@/lib/meetings/access';
import {
  MAX_MEETING_SEGMENTS,
  MAX_VOICE_BYTES,
  formatAudioLevel,
  isEffectivelySilent,
  measureWavLevel,
  meetingAcceptsSegments,
  mergeMeetingSegment,
  normalizeMeetingSegments,
  validateVoiceClip,
  type AudioLevel,
  type MeetingSegment
} from '@platform/shared';
import type { Role } from '@platform/shared';

/**
 * Mötesläge (CLAUDE.md § 34): tar emot ETT inspelat mötessegment (~90 s),
 * transkriberar det med Voxtral 3 (Mistral, EU) och appendar TEXTEN på det
 * pågående mötets `meeting_transcripts`-rad. Ljudet är transient — det lagras
 * aldrig, varken här eller hos Mistral (§ 31-principen oförändrad).
 *
 * Route handler (inte server action) → inte bunden av serverActions.
 * bodySizeLimit (§ 18.2-mönstret). Auth-cookien är SameSite=Lax → cross-site
 * POST saknar cookie (CSRF-skydd, § 17.8). Ägar-verifiering i kod ovanpå
 * kollektionens strikt ägaren-bara RLS (defense-in-depth).
 *
 * Personnummer saneras INNAN texten lagras (§ 15.6-regexen) — deltagare säger
 * personnummer högt i möten.
 *
 * Tomt resultat är ALDRIG tyst: segmentets ljudnivå mäts (WAV-PCM,
 * `@platform/shared` audio-level.ts) så svaret kan säga om segmentet var
 * TYST (`silent: true` — Voxtral anropas inte alls, ingen kostnad) eller om
 * det fanns ljud som AI-tjänsten inte kunde tolka (`warning`). Utan den
 * skillnaden slutar en avstängd mikrofon som ett oförklarat tomt transkript.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

// Sekventiell klient laddar upp ~1 segment/90 s; 40/5 min lämnar rejäl
// marginal för retries men stoppar en skenande klient (kostnadstak, § 10).
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_PER_USER = 40;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Ej inloggad.' }, { status: 401 });
  if (!hasRole(user.roles, STAFF_ROLES)) {
    return NextResponse.json({ error: 'Åtkomst nekad.' }, { status: 403 });
  }

  const rateKey = `meeting-segment:${user.id}`;
  const limited = await checkRateLimit(rateKey, RATE_MAX_PER_USER);
  if (limited.blocked) {
    return NextResponse.json(
      { error: 'För många segment just nu. Vänta en stund och försök igen.' },
      { status: 429, headers: { 'retry-after': String(limited.retryAfterSec) } }
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Kunde inte läsa segmentet.' }, { status: 400 });
  }

  const meetingId = String(form.get('meetingId') || '').trim();
  const segmentIndex = Number(form.get('segmentIndex'));
  const entry = form.get('audio');
  // Klienten mätte segmentet som effektivt tyst och skickar det UTAN ljud —
  // det registreras som ett tomt segment (index-kontinuiteten bevaras så
  // luck-markören inte felaktigt sätts) utan Voxtral-anrop. Ett falskt
  // "tyst" från en klient ger bara ett tomt segment — ingen behörighetsväg.
  const clientSilent = String(form.get('silent') || '') === '1';
  // Segmentets plats i mötet (sekunder sedan start, räknat på ljudsamples i
  // klienten) — bara för tidsstämplarna i transkriptet. Orimliga värden
  // släpps av normalizeMeetingSegments.
  // Saknat fält (en flik från före tidsstämplingen) ⇒ ingen tid, aldrig 0.
  const readSeconds = (key: string): number => {
    const raw = form.get(key);
    return typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  };
  const startSeconds = readSeconds('startSeconds');
  const durationSeconds = readSeconds('durationSeconds');
  if (!meetingId) {
    return NextResponse.json({ error: 'meetingId saknas.' }, { status: 400 });
  }
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= MAX_MEETING_SEGMENTS) {
    return NextResponse.json({ error: 'Ogiltigt segmentindex.' }, { status: 400 });
  }
  const hasAudio = entry instanceof File && entry.size > 0;
  if (!hasAudio && !clientSilent) {
    return NextResponse.json({ error: 'Ingen inspelning skickades.' }, { status: 400 });
  }
  if (hasAudio && entry.size > MAX_VOICE_BYTES) {
    return NextResponse.json({ error: 'Segmentet är för stort.' }, { status: 413 });
  }
  const validation = hasAudio
    ? validateVoiceClip(entry.type, entry.size)
    : ({ ok: true, mime: 'audio/wav' } as const);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const pb = await getServerPb();

  // Ägar-verifierad läsning med superuser-fallback (§ 21.3 — PB v0.23.4 kan
  // tyst neka en behörig ägare även på view-regeln; ägar-/tenant-checken i
  // loadOwnedMeeting är den hårda gränsen).
  const meeting = await loadOwnedMeeting(pb, meetingId, user);
  if (!meeting) {
    return NextResponse.json({ error: 'Mötet hittades inte.' }, { status: 404 });
  }
  // Avsnitt tas emot även efter att mötet avslutats (men aldrig efter att det
  // sparats eller kastats): ett avsnitt som fortfarande transkriberades när
  // coachen gick till granskningen ska inte gå förlorat.
  if (!meetingAcceptsSegments(meeting.status)) {
    return NextResponse.json(
      { error: 'Mötet är redan sparat eller kastat och tar inte emot fler avsnitt.' },
      { status: 409 }
    );
  }

  const existing = normalizeMeetingSegments(meeting.segments);
  if (existing.length >= MAX_MEETING_SEGMENTS) {
    return NextResponse.json({ error: 'Mötet har nått maxlängden.' }, { status: 409 });
  }

  // Varje anrop räknas mot fönstret — det är kostnaden vi skyddar.
  await recordFailure(rateKey, RATE_WINDOW_MS);

  const buffer = hasAudio ? Buffer.from(await entry.arrayBuffer()) : Buffer.alloc(0);

  // Ljudnivå (bara mätbar för PCM-WAV — klienten konverterar alltid dit när
  // webbläsaren kan avkoda klippet). null = okänd nivå (annat format).
  const measured = hasAudio
    ? measureWavLevel(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength))
    : null;
  const level: AudioLevel | null = measured ? { peak: measured.peak, rms: measured.rms } : null;
  const silent = !hasAudio || (level ? isEffectivelySilent(level) : false);

  let text = '';
  let warning: string | undefined;
  let language: string | undefined;
  let turns: MeetingSegment['turns'];
  let model = voiceModel();
  if (silent) {
    // Effektivt tyst (avstängd/frånkopplad mikrofon eller ingen som pratar):
    // skicka inte tystnad till Voxtral — tomt segment, ingen kostnad.
    text = '';
  } else {
    try {
      // Kontext-bias ("egen ordlista"): bolagets namn först, sedan den fasta
      // domänordlistan. Bara verksamhetstermer — mötestiteln utelämnas
      // medvetet (kan innehålla personnamn; GDPR § 5).
      const contextBias = buildContextBias([
        await meetingStartupName(pb, meeting.startup, user.tenant),
        ...MEETING_CONTEXT_VOCABULARY
      ]);
      const result = await transcribeSpeech(buffer, validation.mime, {
        contextBias,
        diarize: isDiarizationEnabled(process.env)
      });
      text = sanitizePersonnummer(result.text);
      language = result.language;
      // Talarturer (diarisering på): personnummer-saneras per tur, som texten.
      if (result.turns && result.turns.length > 1) {
        turns = result.turns.map((t) => ({
          speaker: t.speaker,
          text: sanitizePersonnummer(t.text),
          ...(t.start !== undefined ? { start: t.start } : {})
        }));
      }
      model = result.model || model;
      await logAiUsage(pb, {
        tenant: user.tenant,
        userId: user.id,
        surface: 'dashboard_chat',
        model,
        tokensIn: result.usage.tokensIn,
        tokensOut: result.usage.tokensOut,
        // Debiteras per ljudminut, inte per token (§ 31.4).
        costUsd: speechCostUsd(result, measured?.seconds)
      });
    } catch (err) {
      if (err instanceof VoiceError && err.status === 422) {
        // Ingen text trots ljud (eller okänd nivå). Tomt segment så luck-
        // detekteringen inte felmarkerar det som bortfall — men ALDRIG tyst:
        // klienten får en varning och loggen en PII-fri nivåetikett.
        // Anropen nådde Voxtral och kostar (ljudingången debiteras) → bokför.
        if (err.usage && (err.usage.tokensIn > 0 || err.usage.tokensOut > 0)) {
          await logAiUsage(pb, {
            tenant: user.tenant,
            userId: user.id,
            surface: 'dashboard_chat',
            model: err.model || model,
            tokensIn: err.usage.tokensIn,
            tokensOut: err.usage.tokensOut,
            costUsd: speechCostUsd(err, measured?.seconds)
          });
        }
        text = '';
        warning = level
          ? 'Segmentet innehöll ljud men AI-tjänsten kunde inte tolka något tal.'
          : 'AI-tjänsten hörde ingen text i segmentet.';
        console.warn('[meeting-segment] tomt transkript', {
          userId: user.id,
          segmentIndex,
          mime: validation.mime,
          seconds: measured ? Math.round(measured.seconds) : undefined,
          level: level ? formatAudioLevel(level) : 'okänd'
        });
      } else if (err instanceof VoiceError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      } else {
        console.error('[meeting-segment] oväntat fel', {
          userId: user.id,
          error: err instanceof Error ? err.message : 'okänt'
        });
        return NextResponse.json({ error: 'Kunde inte transkribera segmentet.' }, { status: 500 });
      }
    }
  }

  const segment: MeetingSegment = {
    index: segmentIndex,
    text,
    at: new Date().toISOString()
  };
  if (language) segment.language = language;
  if (turns) segment.turns = turns;
  if (Number.isFinite(startSeconds) && startSeconds >= 0) segment.start = startSeconds;
  if (Number.isFinite(durationSeconds) && durationSeconds > 0) segment.duration = durationSeconds;
  // Listan läses om HÄR, efter transkriberingen, och skrivs under ett lås per
  // möte. Transkriberingen kan ta lång tid, och två anrop kan överlappa (ett
  // långsamt avsnitt och nästa, eller klientens nya försök efter en tidsgräns).
  // Med listan som lästes före transkriberingen skrev det sist färdiga anropet
  // över de avsnitt som hunnit sparas däremellan.
  const store = async (): Promise<'stored' | 'closed' | 'gone'> => {
    const fresh = await loadOwnedMeeting(pb, meetingId, user);
    if (!fresh) return 'gone';
    if (!meetingAcceptsSegments(fresh.status)) return 'closed';
    const updated = mergeMeetingSegment(fresh.segments, segment);
    // Superuser-fallback vid tyst regel-nekande (400/403/404, § 21.3) — utan
    // den transkriberas segmentet hos Voxtral men kan inte sparas, och mötet
    // slutar som ett tomt transkript. Ägaren är redan verifierad ovan.
    await meetingWriteWithFallback(pb, (client) =>
      client.collection(MEETING_COLLECTION).update(meetingId, { segments: updated })
    );
    return 'stored';
  };

  let outcome: 'stored' | 'closed' | 'gone';
  try {
    try {
      outcome = await withDistributedLock(`meeting-segments:${meetingId}`, store, {
        ttlMs: 15_000,
        waitMs: 10_000
      });
    } catch (err) {
      if (!(err instanceof LockTimeoutError)) throw err;
      // Låset hålls av ett annat anrop längre än väntetiden. Avsnittet är
      // redan transkriberat (och betalt) — spara det ändå, med nyläst lista.
      outcome = await store();
    }
  } catch (err) {
    console.error('[meeting-segment] kunde inte spara segmentet', {
      userId: user.id,
      segmentIndex,
      status: (err as { status?: number } | null)?.status ?? null,
      error: err instanceof Error ? err.message : 'okänt'
    });
    return NextResponse.json({ error: 'Kunde inte spara segmentet.' }, { status: 500 });
  }
  if (outcome !== 'stored') {
    return NextResponse.json(
      {
        error:
          outcome === 'gone'
            ? 'Mötet hittades inte.'
            : 'Mötet är redan sparat eller kastat och tar inte emot fler avsnitt.'
      },
      { status: outcome === 'gone' ? 404 : 409 }
    );
  }

  return NextResponse.json({ text, segmentIndex, silent, warning, level, language });
}

/**
 * Bolagets namn (whitelistat fält, § 9.3) för kontext-biasen — läses med
 * användarens token (RLS) och tenant-verifieras. Fail-soft: tomt vid fel.
 */
async function meetingStartupName(
  pb: Awaited<ReturnType<typeof getServerPb>>,
  startupId: string | undefined,
  tenant: string
): Promise<string> {
  if (!startupId) return '';
  try {
    const s = await pb
      .collection('startups')
      .getOne<{ tenant?: string; name?: string }>(startupId, { fields: 'id,tenant,name' });
    if (String(s.tenant ?? '') !== tenant) return '';
    return typeof s.name === 'string' ? s.name : '';
  } catch {
    return '';
  }
}
