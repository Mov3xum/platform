import { NextResponse, type NextRequest } from 'next/server';
import PocketBase from 'pocketbase';
import { pbAuthGateHeaders } from '@/lib/pb-auth-gate';
import { AUTH_COOKIE } from '@/lib/auth.server';
import { ROLE_VIEW_COOKIE, roleViewCookieOptions } from '@/lib/role-switch';
import { getServerPbUrl } from '@/lib/pb-url';
import { describeLoginInfraError, probePocketBase, probeSummary } from '@/lib/pb-health';
import { checkRateLimit, clearFailures, recordFailure } from '@/lib/rate-limit';
import { clientIpFromRequest } from '@/lib/client-ip';
import { sanitizeAppPath } from '@/lib/relative-redirect';
import { recordLogin } from '@/lib/user-activity/record.server';
import { authCookieOptions, newSessionId, secureCookieForProto, serializeAuthCookie } from '@/lib/session-token';
import { LOGIN_HINT_COOKIE, loginHintCookieOptions, serializeLoginHint } from '@/lib/login-hint';

type PbError = {
  status?: number;
  message?: string;
  data?: { data?: Record<string, { message?: string }>; message?: string };
};

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_PER_ACCOUNT = 8;
const LOGIN_MAX_PER_IP = 40;
const LOGIN_MAX_PER_EMAIL = 20;

function shouldUseSecureCookie(req: NextRequest): boolean {
  return secureCookieForProto(req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', ''));
}

// Öppen-redirect-skydd: delad sanering (kontrolltecken/backslash/tab-bypass,
// origin-kontroll) — inte bara en prefixkontroll.
function sanitizeNextPath(nextPath: string): string {
  return sanitizeAppPath(nextPath, '/dashboard');
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: { email?: string; password?: string; next?: string; remember?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Ogiltig request-body.' }, { status: 400 });
  }

  const email = String(body.email || '').trim();
  const password = String(body.password || '');
  const nextPath = sanitizeNextPath(String(body.next || '/dashboard'));
  // "Kom ihåg mig" (§ 68): bara ett uttryckligt `true` räknas.
  const remember = body.remember === true;

  if (!email || !password) {
    return NextResponse.json({ error: 'E-post och lösenord krävs.' }, { status: 400 });
  }

  const ip = clientIpFromRequest(req);
  const emailKey = email.toLowerCase();
  const accountKey = `login:acct:${ip}:${emailKey}`;
  const ipKey = `login:ip:${ip}`;
  // Per e-post OAVSETT IP — annars nollställs kontospärren genom att rotera
  // adressen (distribuerad brute force mot ett konto).
  const emailOnlyKey = `login:email:${emailKey}`;

  const [acctLimit, ipLimit, emailLimit] = await Promise.all([
    checkRateLimit(accountKey, LOGIN_MAX_PER_ACCOUNT),
    checkRateLimit(ipKey, LOGIN_MAX_PER_IP),
    checkRateLimit(emailOnlyKey, LOGIN_MAX_PER_EMAIL)
  ]);
  if (acctLimit.blocked || ipLimit.blocked || emailLimit.blocked) {
    const retryMin = Math.ceil(
      Math.max(acctLimit.retryAfterSec, ipLimit.retryAfterSec, emailLimit.retryAfterSec) / 60
    );
    return NextResponse.json(
      { error: `För många inloggningsförsök. Försök igen om ca ${retryMin} min.` },
      { status: 429 }
    );
  }

  const pbUrl = getServerPbUrl();
  const pb = new PocketBase(pbUrl);

  try {
    await pb.collection('users').authWithPassword(email, password, { expand: 'tenant', headers: pbAuthGateHeaders() });
  } catch (err: unknown) {
    const e = err as PbError;
    console.error('[api/auth/login] PocketBase auth failed', {
      status: e.status,
      message: e.message,
      data: e.data
    });

    if (e.status === 400 || e.status === 403) {
      await Promise.all([
        recordFailure(accountKey, LOGIN_WINDOW_MS),
        recordFailure(ipKey, LOGIN_WINDOW_MS),
        recordFailure(emailOnlyKey, LOGIN_WINDOW_MS)
      ]);
    }

    if (e.status === 400) {
      return NextResponse.json({ error: 'Fel e-post eller lösenord.' }, { status: 400 });
    }
    if (e.status === 403) {
      return NextResponse.json({ error: 'Kontot är ej verifierat eller saknar behörighet.' }, { status: 403 });
    }
    // 404 betyder INTE nödvändigtvis att `users` saknas (den är PB:s inbyggda
    // auth-kollektion): Coolifys proxy svarar 404 för en host utan router och
    // web-appen svarar 404 på /api/collections/… om domänen pekar fel. Proba
    // /api/health och säg vad adressen faktiskt är (lib/pb-health.ts).
    if (e.status === 404 || !e.status || e.status >= 500) {
      const probe = await probePocketBase(pbUrl);
      console.error('[api/auth/login] PocketBase probe', { pbUrl, kind: probe.kind, summary: probeSummary(probe) });
      return NextResponse.json(
        { error: describeLoginInfraError(pbUrl, probe) },
        { status: probe.kind === 'pocketbase' && e.status === 404 ? 500 : 503 }
      );
    }
    return NextResponse.json(
      { error: e.data?.message || e.message || 'Inloggning misslyckades. Försök igen.' },
      { status: 500 }
    );
  }

  await Promise.all([clearFailures(accountKey), clearFailures(ipKey), clearFailures(emailOnlyKey)]);

  const model = pb.authStore.model as Record<string, unknown> | null;
  // Användaraktivitet (§ 57): senaste inloggning — best-effort, blockerar aldrig.
  if (model && typeof model.id === 'string' && typeof model.tenant === 'string') {
    void recordLogin(model.id, model.tenant);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const secure = shouldUseSecureCookie(req);

  const res = NextResponse.json({ success: true, redirectTo: nextPath });
  // Ikryssad: sparad cookie som förlängs medan plattformen används.
  // Inte ikryssad: sessionscookie + inaktivitetsgräns på servern.
  res.cookies.set(
    AUTH_COOKIE,
    serializeAuthCookie({
        token: pb.authStore.token,
        remember,
        issuedAt: nowSeconds,
        seenAt: nowSeconds,
        sessionId: newSessionId()
      }),
    authCookieOptions({ remember, secure })
  );
  // Inför nästa inloggning: valet, och e-postadressen när rutan var ikryssad.
  res.cookies.set(LOGIN_HINT_COOKIE, serializeLoginHint({ remember, email }), loginHintCookieOptions(secure));
  // En ny inloggning börjar alltid i kontots egna roller (rollväxlaren, § 72).
  res.cookies.set(ROLE_VIEW_COOKIE, '', roleViewCookieOptions(secure, 0));

  return res;
}
