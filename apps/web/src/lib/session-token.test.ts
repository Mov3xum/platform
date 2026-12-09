import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  authCookieOptions,
  ENDED_SESSION_MAX_AGE_S,
  endedSessionCookieOptions,
  isEndedSession,
  newSessionId,
  parseAuthCookie,
  planSessionRenewal,
  REMEMBER_MAX_AGE_S,
  secureCookieForProto,
  serializeAuthCookie,
  SESSION_IDLE_MAX_S,
  SESSION_TOUCH_AFTER_S,
  TOKEN_REFRESH_AFTER_S
} from './session-token';

// Låser att sessionens identitet kommer ur TOKENEN, aldrig ur cookiens
// redigerbara `model` (incident 2026-09-30).

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.signaturdummy`;
}
const future = Math.floor(Date.now() / 1000) + 3600;
const past = Math.floor(Date.now() / 1000) - 3600;

function cookie(obj: unknown, encode = true): string {
  const json = JSON.stringify(obj);
  return encode ? encodeURIComponent(json) : json;
}

test('giltig auth-token → id ur payloaden, inte ur model', () => {
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  const parsed = parseAuthCookie(cookie({ token, model: { id: 'admin_b', roles: ['admin'] } }));
  assert.ok(parsed);
  assert.equal(parsed.userId, 'user_a');
  assert.equal(parsed.token, token);
});

test('rå (okodad) JSON-cookie stöds bakåtkompatibelt', () => {
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  assert.equal(parseAuthCookie(cookie({ token, model: null }, false))?.userId, 'user_a');
});

test('utgången token, fel typ, saknat id eller trasig cookie → null', () => {
  assert.equal(parseAuthCookie(undefined), null);
  assert.equal(parseAuthCookie(''), null);
  assert.equal(parseAuthCookie('not-json'), null);
  assert.equal(parseAuthCookie(cookie({ model: { id: 'x' } })), null);
  assert.equal(parseAuthCookie(cookie({ token: 'abc', model: null })), null);
  assert.equal(parseAuthCookie(cookie({ token: jwt({ id: 'u', type: 'auth', exp: past }) })), null);
  assert.equal(parseAuthCookie(cookie({ token: jwt({ id: 'u', type: 'file', exp: future }) })), null);
  assert.equal(parseAuthCookie(cookie({ token: jwt({ type: 'auth', exp: future }) })), null);
  assert.equal(parseAuthCookie(cookie({ token: jwt({ id: 'a"b', type: 'auth', exp: future }) })), null);
});

// ── "Kom ihåg mig" (§ 68) ────────────────────────────────────────────

const NOW = Math.floor(Date.now() / 1000);
const SID = 'a'.repeat(32);

function v2(fields: { remember: unknown; iat?: unknown; seen?: unknown }, exp = future): string {
  return cookie({ v: 2, token: jwt({ id: 'user_a', type: 'auth', exp }), ...fields });
}

test('äldre cookie (utan v) räknas som ihågkommen och ska förnyas direkt', () => {
  const parsed = parseAuthCookie(cookie({ token: jwt({ id: 'user_a', type: 'auth', exp: future }), model: {} }), NOW);
  assert.ok(parsed);
  assert.equal(parsed.legacy, true);
  assert.equal(parsed.remember, true);
  assert.deepEqual(planSessionRenewal(parsed, NOW), { refreshToken: true, touch: false });
});

test('serializeAuthCookie → parseAuthCookie bevarar valet och stämplarna, utan model', () => {
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  for (const remember of [true, false]) {
    const raw = serializeAuthCookie({ token, remember, issuedAt: NOW - 10, seenAt: NOW - 5, sessionId: SID });
    const parsed = parseAuthCookie(raw, NOW);
    assert.ok(parsed);
    assert.equal(parsed.remember, remember);
    assert.equal(parsed.issuedAt, NOW - 10);
    assert.equal(parsed.seenAt, NOW - 5);
    assert.equal(parsed.legacy, false);
    assert.equal(parsed.expiresAt, future);
    assert.equal(parsed.sessionId, SID);
    assert.equal(decodeURIComponent(raw).includes('model'), false);
  }
});

test('bara ett uttryckligt true räknas som ihågkommen', () => {
  for (const remember of ['true', 1, null, undefined, {}, 'on']) {
    const parsed = parseAuthCookie(v2({ remember, iat: NOW, seen: NOW }), NOW);
    assert.equal(parsed?.remember, false, String(remember));
  }
});

test('icke ihågkommen session avslutas efter inaktivitetsgränsen — ihågkommen gör det inte', () => {
  const justInside = NOW - SESSION_IDLE_MAX_S;
  const justOutside = NOW - SESSION_IDLE_MAX_S - 1;
  assert.ok(parseAuthCookie(v2({ remember: false, iat: NOW, seen: justInside }), NOW));
  assert.equal(parseAuthCookie(v2({ remember: false, iat: NOW, seen: justOutside }), NOW), null);
  // Saknad eller trasig stämpel går inte att pröva → ingen session.
  assert.equal(parseAuthCookie(v2({ remember: false, iat: NOW }), NOW), null);
  assert.equal(parseAuthCookie(v2({ remember: false, iat: NOW, seen: 'nyss' }), NOW), null);
  assert.equal(parseAuthCookie(v2({ remember: false, iat: NOW, seen: -1 }), NOW), null);
  // Ihågkommen: stämpeln spelar ingen roll, bara tokenens utgång.
  assert.ok(parseAuthCookie(v2({ remember: true, iat: 1, seen: 1 }), NOW));
  assert.ok(parseAuthCookie(v2({ remember: true }), NOW));
  assert.equal(parseAuthCookie(v2({ remember: true, iat: NOW, seen: NOW }, past), NOW), null);
});

test('cookiens livslängd: sparad i 30 dagar när ihågkommen, annars sessionscookie', () => {
  const remembered = authCookieOptions({ remember: true, secure: true });
  assert.equal(remembered.maxAge, REMEMBER_MAX_AGE_S);
  assert.equal(REMEMBER_MAX_AGE_S, 30 * 24 * 60 * 60);
  const session = authCookieOptions({ remember: false, secure: true });
  assert.equal('maxAge' in session, false);
  for (const o of [remembered, session]) {
    assert.equal(o.httpOnly, true);
    assert.equal(o.sameSite, 'lax');
    assert.equal(o.path, '/');
    assert.equal(o.secure, true);
  }
  assert.equal(authCookieOptions({ remember: true, secure: false }).secure, false);
});

test('planSessionRenewal: token förnyas efter 12 h, aktivitet stämplas bara utan "kom ihåg mig"', () => {
  const base = { legacy: false };
  assert.deepEqual(planSessionRenewal({ ...base, remember: true, issuedAt: NOW - 60, seenAt: NOW - 60 }, NOW), {
    refreshToken: false,
    touch: false
  });
  assert.deepEqual(
    planSessionRenewal({ ...base, remember: true, issuedAt: NOW - TOKEN_REFRESH_AFTER_S, seenAt: NOW }, NOW),
    { refreshToken: true, touch: false }
  );
  // Ihågkommen session stämplas aldrig — den har ingen inaktivitetsgräns.
  assert.equal(planSessionRenewal({ ...base, remember: true, issuedAt: NOW, seenAt: 0 }, NOW).touch, false);
  assert.deepEqual(
    planSessionRenewal({ ...base, remember: false, issuedAt: NOW - 60, seenAt: NOW - SESSION_TOUCH_AFTER_S }, NOW),
    { refreshToken: false, touch: true }
  );
  assert.deepEqual(
    planSessionRenewal({ ...base, remember: false, issuedAt: NOW - 60, seenAt: NOW - SESSION_TOUCH_AFTER_S + 1 }, NOW),
    { refreshToken: false, touch: false }
  );
  // Okänd utfärdandetid (0) → förnya.
  assert.equal(planSessionRenewal({ ...base, remember: true, issuedAt: 0, seenAt: NOW }, NOW).refreshToken, true);
});

test('stämplingen hinner alltid före inaktivitetsgränsen, och förnyelsen före cookiens utgång', () => {
  assert.ok(SESSION_TOUCH_AFTER_S * 10 < SESSION_IDLE_MAX_S);
  assert.ok(TOKEN_REFRESH_AFTER_S * 10 < REMEMBER_MAX_AGE_S);
});

test('secureCookieForProto: https → Secure, första värdet i en kedja gäller, escape-hatch vinner', () => {
  const before = process.env.MOVEXUM_ALLOW_INSECURE_COOKIES;
  delete process.env.MOVEXUM_ALLOW_INSECURE_COOKIES;
  try {
    assert.equal(secureCookieForProto('https'), true);
    assert.equal(secureCookieForProto('HTTPS, http'), true);
    assert.equal(secureCookieForProto('http, https'), false);
    assert.equal(secureCookieForProto('http'), false);
    assert.equal(secureCookieForProto(null), false);
    process.env.MOVEXUM_ALLOW_INSECURE_COOKIES = 'true';
    assert.equal(secureCookieForProto('https'), false);
  } finally {
    if (before === undefined) delete process.env.MOVEXUM_ALLOW_INSECURE_COOKIES;
    else process.env.MOVEXUM_ALLOW_INSECURE_COOKIES = before;
  }
});

// ── Utloggning spärrar sessionens id (§ 68.2) ────────────────────────

test('sessions-id: slumpat per inloggning, oförändrat genom en förnyelse', () => {
  const a = newSessionId();
  const b = newSessionId();
  assert.match(a, /^[a-f0-9]{32}$/);
  assert.notEqual(a, b);
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  const first = parseAuthCookie(serializeAuthCookie({ token, remember: true, issuedAt: 1, seenAt: 1, sessionId: a }), NOW);
  // Förnyelsen byter token men behåller id:t.
  const newer = jwt({ id: 'user_a', type: 'auth', exp: future + 10 });
  const second = parseAuthCookie(
    serializeAuthCookie({ token: newer, remember: true, issuedAt: NOW, seenAt: NOW, sessionId: first!.sessionId }),
    NOW
  );
  assert.equal(second?.sessionId, a);
});

test('äldre cookie och cookie med trasigt id får ett id som räknas ur tokenen', () => {
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  const legacy = parseAuthCookie(cookie({ token, model: {} }), NOW);
  const again = parseAuthCookie(cookie({ token }), NOW);
  assert.match(legacy!.sessionId, /^[a-f0-9]{32}$/);
  assert.equal(legacy!.sessionId, again!.sessionId);
  // Tokenen själv hamnar aldrig i id:t.
  assert.equal(token.includes(legacy!.sessionId), false);
  for (const sid of [undefined, '', 'kort', 'A'.repeat(32), 42, '../x']) {
    const parsed = parseAuthCookie(cookie({ v: 2, token, sid, remember: true, iat: NOW, seen: NOW }), NOW);
    assert.equal(parsed?.sessionId, legacy!.sessionId, String(sid));
  }
  const other = parseAuthCookie(cookie({ token: jwt({ id: 'user_b', type: 'auth', exp: future }) }), NOW);
  assert.notEqual(other!.sessionId, legacy!.sessionId);
});

test('en utloggad session är spärrad — även efter att ett sent förnyelsesvar skrivit tillbaka cookien', () => {
  const token = jwt({ id: 'user_a', type: 'auth', exp: future });
  const session = parseAuthCookie(
    serializeAuthCookie({ token, remember: true, issuedAt: NOW, seenAt: NOW, sessionId: SID }),
    NOW
  )!;
  assert.equal(isEndedSession(session, SID), true);
  // Det sena svaret bär en NY token men SAMMA id.
  const resurrected = parseAuthCookie(
    serializeAuthCookie({
      token: jwt({ id: 'user_a', type: 'auth', exp: future + 99 }),
      remember: true,
      issuedAt: NOW,
      seenAt: NOW,
      sessionId: session.sessionId
    }),
    NOW
  )!;
  assert.equal(isEndedSession(resurrected, SID), true);
  // En ny inloggning har ett nytt id och berörs inte av spärren.
  assert.equal(isEndedSession({ sessionId: newSessionId() }, SID), false);
  // Ingen spärr, tom spärr eller skräp spärrar ingenting.
  for (const ended of [undefined, null, '', 'skräp', SID.toUpperCase(), SID + 'a']) {
    assert.equal(isEndedSession(session, ended), false, String(ended));
  }
});

test('spärren lever längre än en sparad cookie', () => {
  assert.ok(ENDED_SESSION_MAX_AGE_S > REMEMBER_MAX_AGE_S);
  const o = endedSessionCookieOptions(true);
  assert.equal(o.httpOnly, true);
  assert.equal(o.path, '/');
  assert.equal(o.sameSite, 'lax');
  assert.equal(o.maxAge, ENDED_SESSION_MAX_AGE_S);
});
