/**
 * Vem som får mejl när ett nytt kort läggs upp under Önskemål & buggar
 * (CLAUDE.md § 49). Ren modul (enhetstestad) — läses bara av servern.
 *
 * Mottagaren är den som förvaltar plattformen. Standardadressen gäller tills
 * `MOVEXUM_FEEDBACK_EMAIL` sätts på web-appen: en eller flera adresser
 * (komma-, semikolon- eller radseparerade) ersätter den, och `off` stänger
 * av mejlen.
 */

export const FEEDBACK_NOTIFY_DEFAULT = 'hampus@movexum.se';

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const OFF_VALUES = new Set(['off', 'false', '0', 'none', 'nej', 'av']);

export function resolveFeedbackNotifyEmails(
  envValue: string | undefined,
  /** Den som lade upp kortet får inget mejl om sitt eget kort. */
  authorEmail?: string | null
): string[] {
  const raw = (envValue ?? '').trim();
  if (OFF_VALUES.has(raw.toLowerCase())) return [];
  const parsed = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => EMAIL_RE.test(s));
  // Ett satt men oläsbart värde faller tillbaka på standardadressen — en
  // felskrivning i Coolify ska inte tysta mejlen.
  const list = parsed.length > 0 ? parsed : [FEEDBACK_NOTIFY_DEFAULT];
  const author = (authorEmail ?? '').trim().toLowerCase();
  return Array.from(new Set(list)).filter((addr) => addr !== author);
}
