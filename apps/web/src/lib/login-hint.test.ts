import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanHintEmail,
  LOGIN_HINT_MAX_AGE_S,
  LOGIN_HINT_PATH,
  loginHintCookieOptions,
  NO_LOGIN_HINT,
  parseLoginHint,
  serializeLoginHint
} from './login-hint';

// "Kom ihåg mig" inför nästa inloggning (§ 68).

test('ikryssad: valet och e-postadressen finns kvar till nästa inloggning', () => {
  const raw = serializeLoginHint({ remember: true, email: '  Anna.Berg@movexum.se ' });
  assert.deepEqual(parseLoginHint(raw), { remember: true, email: 'Anna.Berg@movexum.se' });
});

test('inte ikryssad: ingen adress sparas, och rutan förblir urkryssad', () => {
  const raw = serializeLoginHint({ remember: false, email: 'anna@movexum.se' });
  assert.equal(decodeURIComponent(raw).includes('anna'), false);
  assert.deepEqual(parseLoginHint(raw), { remember: false, email: '' });
});

test('ingen cookie eller en trasig cookie → inget val gjort', () => {
  for (const raw of [undefined, null, '', 'skräp', '%7Btrasig', encodeURIComponent('[]'), encodeURIComponent('null')]) {
    assert.deepEqual(parseLoginHint(raw), NO_LOGIN_HINT);
  }
  // Okänd version läses inte.
  assert.deepEqual(parseLoginHint(encodeURIComponent(JSON.stringify({ v: 9, remember: true, email: 'a@b.se' }))), NO_LOGIN_HINT);
});

test('en redigerad cookie kan aldrig lägga något annat än en e-postadress i fältet', () => {
  const bad = ['<script>alert(1)</script>@x.se', 'a b@x.se', 'utan-snabel-a', 'a@b.se\nBcc: x', '"a"@b.se', 'x'.repeat(250) + '@b.se', 42, {}];
  for (const email of bad) {
    assert.equal(cleanHintEmail(email), '');
    const raw = encodeURIComponent(JSON.stringify({ v: 1, remember: true, email }));
    assert.deepEqual(parseLoginHint(raw), { remember: true, email: '' });
  }
  // Bara ett uttryckligt true räknas.
  const raw = encodeURIComponent(JSON.stringify({ v: 1, remember: 'true', email: 'a@b.se' }));
  assert.deepEqual(parseLoginHint(raw), { remember: false, email: '' });
});

test('ikryssad utan användbar adress sparas som urkryssad', () => {
  assert.deepEqual(parseLoginHint(serializeLoginHint({ remember: true, email: '' })), { remember: false, email: '' });
});

test('cookien skickas bara till inloggningssidan och är httpOnly', () => {
  const o = loginHintCookieOptions(true);
  assert.equal(o.path, LOGIN_HINT_PATH);
  assert.equal(o.path, '/login');
  assert.equal(o.httpOnly, true);
  assert.equal(o.sameSite, 'lax');
  assert.equal(o.secure, true);
  assert.equal(o.maxAge, LOGIN_HINT_MAX_AGE_S);
  assert.equal(loginHintCookieOptions(false).secure, false);
});
