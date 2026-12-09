import { NextResponse, type NextRequest } from 'next/server';
import PocketBase from 'pocketbase';
import { AUTH_COOKIE } from '@/lib/auth.server';
import { getServerPbUrl } from '@/lib/pb-url';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { clientIpFromRequest } from '@/lib/client-ip';
import {
  authCookieOptions,
  ENDED_SESSION_COOKIE,
  isEndedSession,
  parseAuthCookie,
  planSessionRenewal,
  secureCookieForProto,
  serializeAuthCookie,
  USERS_COLLECTION_NAME
} from '@/lib/session-token';

/**
 * Håller sessionen vid liv (CLAUDE.md § 68).
 *
 * PocketBase-tokenen har en fast livslängd och förnyades tidigare aldrig: den
 * som loggat in loggades ut när tokenen gick ut, hur aktiv hen än var.
 * `SessionKeepAlive` (root-layouten) anropar den här routen när appen öppnas,
 * när fliken blir synlig och med jämna mellanrum. Routen avgör själv om något
 * ska göras (`planSessionRenewal`):
 *
 *  - Tokenen är äldre än 12 timmar → en ny hämtas från PocketBase och cookien
 *    skrivs om. För "Kom ihåg mig" flyttas därmed cookiens utgång 30 dagar
 *    framåt varje gång.
 *  - Icke ihågkommen session → aktivitetsstämpeln skrivs om (inaktivitets-
 *    gränsen räknas från den).
 *
 * Två regler gör förnyelsen pålitlig:
 *
 *  1. **Routen tar aldrig bort en cookie.** En session som inte längre
 *     gäller (utgången token, passerad inaktivitetsgräns, 401 från
 *     PocketBase) får svaret 401 och lämnas i övrigt orörd —
 *     `getCurrentUser` avvisar den ändå vid nästa sidladdning.
 *     Åt andra hållet: ett svar som kommer fram EFTER en utloggning skriver
 *     tillbaka cookien (HTTP-cookies kan inte skrivas villkorat). Därför bär
 *     cookien ett sessions-id som utloggningen spärrar
 *     (`ENDED_SESSION_COOKIE`); en spärrad session avvisas överallt och
 *     förnyas aldrig.
 *  2. **Fel hos PocketBase är inte ett besked om sessionen.** Nätverksfel,
 *     tidsgräns, 5xx, 429 eller ett oväntat svar lämnar cookien som den är;
 *     nästa anrop försöker igen.
 *
 * PocketBase återkallar inte den gamla tokenen när en ny utfärdas, så två
 * flikar som förnyar samtidigt får var sin giltiga token och den sista
 * cookien gäller. Ingen ordning krävs.
 *
 * Routen är publik i middleware:n: utan cookie ska svaret vara 401 härifrån,
 * inte en omdirigering av ett POST-anrop till inloggningssidan.
 */

const REFRESH_TIMEOUT_MS = 6000;

// Cookien är osignerad, så vem som helst kan skicka en påhittad token och få
// routen att fråga PocketBase. Avvisade tokens räknas per IP; över gränsen
// frågas PocketBase inte alls. En giltig session avvisas aldrig av
// PocketBase och påverkas inte — som mest skjuts förnyelsen upp.
const INVALID_WINDOW_MS = 15 * 60 * 1000;
const INVALID_MAX_PER_IP = 30;

function json(body: Record<string, unknown>, status: number): NextResponse {
  const res = NextResponse.json(body, { status });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/** Sessionen gäller inte längre. Cookien lämnas orörd (regel 1 ovan). */
function inactive(reason: string): NextResponse {
  return json({ active: false, reason }, 401);
}

type RefreshOutcome =
  | { kind: 'refreshed'; token: string }
  | { kind: 'invalid' }
  | { kind: 'unavailable'; status: number };

async function refreshToken(token: string, userId: string): Promise<RefreshOutcome> {
  const pb = new PocketBase(getServerPbUrl());
  pb.autoCancellation(false);
  pb.authStore.save(token, { id: userId, collectionName: USERS_COLLECTION_NAME } as never);
  try {
    const auth = await pb
      .collection(USERS_COLLECTION_NAME)
      .authRefresh({ signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) });
    if (typeof auth?.token !== 'string' || !auth.token) return { kind: 'unavailable', status: 0 };
    return { kind: 'refreshed', token: auth.token };
  } catch (err) {
    const status = (err as { status?: number }).status ?? 0;
    // 401 = PocketBase godtar inte tokenen (återkallad vid lösenordsbyte,
    // raderat konto, förfalskad). Bara det avslutar sessionen.
    if (status === 401) return { kind: 'invalid' };
    return { kind: 'unavailable', status };
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const raw = req.cookies.get(AUTH_COOKIE)?.value;
  if (!raw) return inactive('no-session');

  const nowSeconds = Math.floor(Date.now() / 1000);
  const session = parseAuthCookie(raw, nowSeconds);
  // Utgången token, passerad inaktivitetsgräns eller en cookie som inte går
  // att tolka.
  if (!session) return inactive('expired');
  // Utloggad session (§ 68.2): förnyas inte och skrivs aldrig tillbaka.
  if (isEndedSession(session, req.cookies.get(ENDED_SESSION_COOKIE)?.value)) return inactive('ended');

  const plan = planSessionRenewal(session, nowSeconds);
  if (!plan.refreshToken && !plan.touch) return json({ active: true, refreshed: false }, 200);

  let token = session.token;
  let issuedAt = session.issuedAt;
  let refreshed = false;

  const limitKey = `auth-refresh:invalid:${clientIpFromRequest(req)}`;
  const limited = plan.refreshToken && (await checkRateLimit(limitKey, INVALID_MAX_PER_IP)).blocked;

  if (plan.refreshToken && !limited) {
    const outcome = await refreshToken(session.token, session.userId);
    if (outcome.kind === 'invalid') {
      await recordFailure(limitKey, INVALID_WINDOW_MS);
      return inactive('invalid');
    }
    if (outcome.kind === 'refreshed') {
      // Den nya tokenen måste vara en giltig auth-token för SAMMA användare.
      const check = parseAuthCookie(
        serializeAuthCookie({
          token: outcome.token,
          remember: true,
          issuedAt: nowSeconds,
          seenAt: nowSeconds,
          sessionId: session.sessionId
        }),
        nowSeconds
      );
      if (check && check.userId === session.userId) {
        token = outcome.token;
        issuedAt = nowSeconds;
        refreshed = true;
      } else {
        console.error('[auth] refreshed token rejected', { reason: check ? 'subject-mismatch' : 'unparseable' });
      }
    } else {
      // PocketBase gick inte att nå eller svarade oväntat. Sessionen är kvar;
      // nästa anrop försöker igen. Loggen bär bara status.
      console.error('[auth] token refresh unavailable', { status: outcome.status });
    }
  }

  // Inget nytt att skriva: tokenen kunde inte förnyas och ingen stämpel krävs.
  if (!refreshed && !plan.touch) return json({ active: true, refreshed: false }, 200);

  const res = json({ active: true, refreshed }, 200);
  res.cookies.set(
    AUTH_COOKIE,
    // Samma sessions-id genom alla förnyelser — det är det utloggningen spärrar.
    serializeAuthCookie({
      token,
      remember: session.remember,
      issuedAt,
      seenAt: nowSeconds,
      sessionId: session.sessionId
    }),
    authCookieOptions({
      remember: session.remember,
      secure: secureCookieForProto(req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', ''))
    })
  );
  return res;
}
