/**
 * "Kom ihåg mig" inför nästa inloggning (CLAUDE.md § 68) — REN modul,
 * enhetstestad.
 *
 * Cookien `mx_login_hint` bär användarens val och, när rutan var ikryssad,
 * e-postadressen. Inloggningssidan läser den på servern och fyller i
 * formuläret, så adressen står där redan vid första renderingen (utan
 * JavaScript och utan att fältet blinkar till).
 *
 *  - Ikryssad: `{ remember: true, email }` — adressen fylls i nästa gång,
 *    även efter utloggning eller en utgången session.
 *  - Inte ikryssad: `{ remember: false }` — ingen adress sparas, och rutan
 *    är fortsatt urkryssad nästa gång (en delad dator kommer inte ihåg
 *    den som loggade in sist).
 *
 * Cookien är httpOnly och skickas bara till `/login`. Den ger ingen
 * behörighet: den fyller i ett fält. Rättslig grund: användarens eget,
 * uttryckliga val på den egna enheten.
 */

export const LOGIN_HINT_COOKIE = 'mx_login_hint';
export const LOGIN_HINT_MAX_AGE_S = 60 * 60 * 24 * 365;
/** Sökvägen cookien skickas till — inloggningssidan och inget annat. */
export const LOGIN_HINT_PATH = '/login';

const EMAIL_MAX = 254;

export interface LoginHint {
  /** Användarens senaste val. `null` = inget val gjort på enheten. */
  remember: boolean | null;
  /** Ihågkommen e-postadress, tom när ingen sparats. */
  email: string;
}

export const NO_LOGIN_HINT: LoginHint = { remember: null, email: '' };

/** Adressen som den får stå i ett formulärfält — annars tom sträng. */
export function cleanHintEmail(value: unknown): string {
  if (typeof value !== 'string') return '';
  const email = value.trim();
  if (!email || email.length > EMAIL_MAX) return '';
  // Inga blanksteg, kontrolltecken eller vinkelparenteser; ett @ med något
  // på båda sidor. Formuläret validerar adressen på riktigt vid inloggning.
  if (!/^[^\s<>"'\\\u0000-\u001f\u007f]+@[^\s<>"'\\\u0000-\u001f\u007f]+$/.test(email)) return '';
  return email;
}

export function serializeLoginHint(input: { remember: boolean; email: string }): string {
  const email = input.remember ? cleanHintEmail(input.email) : '';
  // Utan en adress att fylla i finns inget att komma ihåg.
  const value = email ? { v: 1, remember: true, email } : { v: 1, remember: false };
  return encodeURIComponent(JSON.stringify(value));
}

export function parseLoginHint(raw: string | undefined | null): LoginHint {
  if (!raw) return NO_LOGIN_HINT;
  try {
    const value = raw.startsWith('%7B') ? decodeURIComponent(raw) : raw;
    const parsed = JSON.parse(value) as { v?: unknown; remember?: unknown; email?: unknown };
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return NO_LOGIN_HINT;
    if (parsed.remember !== true) return { remember: false, email: '' };
    const email = cleanHintEmail(parsed.email);
    // Ikryssad utan användbar adress: valet gäller, fältet lämnas tomt.
    return { remember: true, email };
  } catch {
    return NO_LOGIN_HINT;
  }
}

export interface LoginHintCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: typeof LOGIN_HINT_PATH;
  maxAge: number;
}

export function loginHintCookieOptions(secure: boolean): LoginHintCookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: LOGIN_HINT_PATH, maxAge: LOGIN_HINT_MAX_AGE_S };
}
