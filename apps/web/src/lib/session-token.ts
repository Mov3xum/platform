import { createHash, randomBytes } from 'node:crypto';
import { getTokenPayload, isTokenExpired } from 'pocketbase';

/**
 * Tolkning av auth-cookien (`pb_auth`) — REN modul, enhetstestad.
 *
 * Cookien bär tokenen och sessionens inställningar (`remember`, `iat`,
 * `seen` — "Kom ihåg mig", § 68). Äldre cookies bär dessutom `model`, en
 * kopia av användarposten från inloggningen. Inget i cookien är signerat och
 * allt kan redigeras av den som har webbläsaren (DevTools → Application →
 * Cookies; httpOnly hindrar bara JS). Därför:
 *
 *  - Identiteten (användar-id) tas ALLTID ur tokenens payload — det är den
 *    PocketBase verifierar signaturen på vid varje anrop. Cookiens `model.id`
 *    används aldrig (incident 2026-09-30: `users.viewRule` låter alla i
 *    tenanten läsa varandra, så ett redigerat `model.id` + egen giltig token
 *    gav en annan användares roller i sessionen).
 *  - Roller/tenant/moduler läses ALLTID färskt från PocketBase i
 *    `getCurrentUser` (fail-closed) — aldrig ur cookien.
 *
 * Modulen gör ingen IO och verifierar INTE signaturen (det kan bara PB som
 * har nyckeln); den avgör bara om cookien över huvud taget är värd ett
 * PB-anrop och vilket id anropet ska verifiera.
 */

export interface ParsedAuthCookie {
  token: string;
  /** Användar-id ur tokenens payload (`id`-claim). */
  userId: string;
  /** "Kom ihåg mig" valdes vid inloggningen (äldre cookies: true). */
  remember: boolean;
  /** När tokenen utfärdades/förnyades senast (epoksekunder; 0 = okänt). */
  issuedAt: number;
  /** Senaste aktivitet (epoksekunder) — styr inaktivitetsgränsen. */
  seenAt: number;
  /** Tokenens utgångstid (epoksekunder). */
  expiresAt: number;
  /** Cookie i formatet före "Kom ihåg mig" (saknar `v`). */
  legacy: boolean;
  /**
   * Sessionens id — slumpat vid inloggningen och oförändrat genom alla
   * förnyelser. Utloggningen spärrar det (`ENDED_SESSION_COOKIE`).
   */
  sessionId: string;
}

export const USERS_COLLECTION_NAME = 'users';

/**
 * "Kom ihåg mig" (CLAUDE.md § 68).
 *
 *  - Ikryssad: cookien sparas på enheten i `REMEMBER_MAX_AGE_S` och förlängs
 *    varje gång tokenen förnyas — den som använder plattformen minst en gång
 *    under perioden loggas aldrig ut.
 *  - Inte ikryssad: sessionscookie (försvinner när webbläsaren stängs).
 *    Webbläsare som återställer flikar behåller sessionscookies, så servern
 *    avslutar dessutom sessionen efter `SESSION_IDLE_MAX_S` utan aktivitet.
 *
 * Fälten `remember`/`iat`/`seen` är osignerade, som resten av cookien. Den som
 * kan ändra dem har redan tokenen; de styr bekvämlighet, inte behörighet.
 */
export const REMEMBER_MAX_AGE_S = 60 * 60 * 24 * 30;
export const SESSION_IDLE_MAX_S = 60 * 60 * 12;
/** Tokenen förnyas när den är äldre än så (alla sessioner). */
export const TOKEN_REFRESH_AFTER_S = 60 * 60 * 12;
/** Så ofta en icke ihågkommen session stämplar ny aktivitet i cookien. */
export const SESSION_TOUCH_AFTER_S = 60 * 5;

/**
 * Spärr för en avslutad session (§ 68.2). Utloggningen skriver den
 * utloggade sessionens id hit. Ett förnyelsesvar som kommer fram EFTER
 * utloggningen kan skriva tillbaka `pb_auth` — HTTP-cookies kan inte skrivas
 * villkorat — men cookien bär då ett spärrat id och avvisas överallt där
 * sessionen läses. Lever längre än en sparad cookie kan göra.
 */
export const ENDED_SESSION_COOKIE = 'mx_session_ended';
export const ENDED_SESSION_MAX_AGE_S = REMEMBER_MAX_AGE_S + 60 * 60 * 24 * 5;

const SESSION_ID_RE = /^[a-f0-9]{32}$/;

export function newSessionId(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Äldre cookies saknar id. De får ett som räknas ur tokenen, så att
 * utloggningen och ett samtidigt förnyelseanrop kommer fram till samma id.
 */
function legacySessionId(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 32);
}

/** `true` när sessionen är den som senast loggades ut i webbläsaren. */
export function isEndedSession(
  session: Pick<ParsedAuthCookie, 'sessionId'>,
  endedRaw: string | undefined | null
): boolean {
  return typeof endedRaw === 'string' && SESSION_ID_RE.test(endedRaw) && endedRaw === session.sessionId;
}

export interface EndedSessionCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
}

export function endedSessionCookieOptions(secure: boolean): EndedSessionCookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: ENDED_SESSION_MAX_AGE_S };
}

function epochSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/**
 * Tolkar cookievärdet. `null` = ingen session (saknad, ogiltig JSON, ingen
 * token, utgången token, fel token-typ, token utan id eller en icke
 * ihågkommen session som varit inaktiv för länge).
 */
export function parseAuthCookie(
  raw: string | undefined | null,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): ParsedAuthCookie | null {
  if (!raw) return null;
  let value = raw;
  try {
    // Payloaden URL-kodas innan den skrivs till cookien. Behåll bakåtkompat
    // med gamla, råa JSON-cookies.
    if (value.startsWith('%7B')) value = decodeURIComponent(value);
    const parsed = JSON.parse(value) as {
      token?: unknown;
      v?: unknown;
      remember?: unknown;
      iat?: unknown;
      seen?: unknown;
      sid?: unknown;
    };
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
    const token = parsed.token;
    if (isTokenExpired(token)) return null;
    const payload = getTokenPayload(token) as { id?: unknown; type?: unknown; exp?: unknown };
    // PB:s record-auth-tokens har `type: "auth"`; en fil-/verifierings-/
    // lösenordsåterställnings-token ska aldrig kunna öppna en session.
    if (payload.type !== 'auth') return null;
    if (typeof payload.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(payload.id)) return null;
    const expiresAt = epochSeconds(payload.exp) ?? 0;
    const base = { token, userId: payload.id, expiresAt };

    // Cookies skrivna före "Kom ihåg mig" saknar `v`. De sattes som sparade
    // cookies (14 dagar) och behandlas därför som ihågkomna; `issuedAt: 0`
    // gör att tokenen förnyas och cookien skrivs om vid första tillfälle.
    if (parsed.v !== 2) {
      return {
        ...base,
        remember: true,
        issuedAt: 0,
        seenAt: nowSeconds,
        legacy: true,
        sessionId: legacySessionId(token)
      };
    }

    // Ett id som saknas eller har fel form ersätts av ett som räknas ur
    // tokenen — sessionen ska alltid gå att spärra vid utloggning.
    const sessionId =
      typeof parsed.sid === 'string' && SESSION_ID_RE.test(parsed.sid) ? parsed.sid : legacySessionId(token);

    const remember = parsed.remember === true;
    const issuedAt = epochSeconds(parsed.iat) ?? 0;
    const seen = epochSeconds(parsed.seen);
    if (!remember) {
      // Utan giltig aktivitetsstämpel går gränsen inte att pröva — avsluta.
      if (seen === null) return null;
      if (nowSeconds - seen > SESSION_IDLE_MAX_S) return null;
    }
    return { ...base, remember, issuedAt, seenAt: seen ?? nowSeconds, legacy: false, sessionId };
  } catch {
    return null;
  }
}

/**
 * Cookievärdet. Bara tokenen och sessionens inställningar — ingen kopia av
 * användarposten (den lästes aldrig; e-post och roller hör inte hemma i en
 * cookie, GDPR § 5).
 */
export function serializeAuthCookie(input: {
  token: string;
  remember: boolean;
  issuedAt: number;
  seenAt: number;
  sessionId: string;
}): string {
  return encodeURIComponent(
    JSON.stringify({
      v: 2,
      token: input.token,
      sid: input.sessionId,
      remember: input.remember,
      iat: Math.floor(input.issuedAt),
      seen: Math.floor(input.seenAt)
    })
  );
}

export interface AuthCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  /** Utelämnad = sessionscookie. */
  maxAge?: number;
}

export function authCookieOptions(input: { remember: boolean; secure: boolean }): AuthCookieOptions {
  const base: AuthCookieOptions = { httpOnly: true, secure: input.secure, sameSite: 'lax', path: '/' };
  return input.remember ? { ...base, maxAge: REMEMBER_MAX_AGE_S } : base;
}

/**
 * `Secure` följer requestens faktiska protokoll (§ 10.3): https → Secure.
 * Kedjade proxies ger "https, http" — första värdet är klientens.
 */
export function secureCookieForProto(rawProto: string | null | undefined): boolean {
  if (process.env.MOVEXUM_ALLOW_INSECURE_COOKIES === 'true') return false;
  return String(rawProto || '').split(',')[0]!.trim().toLowerCase() === 'https';
}

export interface SessionRenewalPlan {
  /** Hämta en ny token från PocketBase. */
  refreshToken: boolean;
  /** Skriv om cookien även om tokenen inte förnyas (ny aktivitetsstämpel). */
  touch: boolean;
}

/** Vad förnyelse-endpointen ska göra för en giltig session. */
export function planSessionRenewal(
  session: Pick<ParsedAuthCookie, 'remember' | 'issuedAt' | 'seenAt' | 'legacy'>,
  nowSeconds: number
): SessionRenewalPlan {
  const refreshToken = session.legacy || nowSeconds - session.issuedAt >= TOKEN_REFRESH_AFTER_S;
  const touch = !session.remember && nowSeconds - session.seenAt >= SESSION_TOUCH_AFTER_S;
  return { refreshToken, touch };
}
