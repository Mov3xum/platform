/**
 * Rollväxlaren (CLAUDE.md § 72) — REN modul, enhetstestad.
 *
 * En administratör kan se plattformen som en annan roll utan att byta konto.
 * Valet ligger i cookien `mx_view_as` och ändrar vilka roller sessionen bär i
 * webbappen (sidmeny, sidornas grindar, server actions). Kontot i PocketBase
 * ändras aldrig.
 *
 * Säkerhet:
 *  - Cookien är osignerad och kan redigeras av den som har webbläsaren. Den
 *    läses därför BARA när kontots riktiga roller (färskt ur PocketBase)
 *    innehåller `admin`, och den kan bara välja en roll ur
 *    `SWITCHABLE_ROLES` — aldrig `admin`. Den kan alltså sänka en
 *    administratörs behörighet i appen, aldrig höja någons.
 *  - Bolaget en "bolagsmedlem" hör till prövas mot administratörens tenant
 *    vid varje request (auth.server.ts) — aldrig ur cookien ensam.
 */

import { defaultModulesForRoles, type Role } from '@platform/shared';

export const ROLE_VIEW_COOKIE = 'mx_view_as';
/** Valet gäller en arbetsdag; därefter är man sig själv igen. */
export const ROLE_VIEW_MAX_AGE_S = 60 * 60 * 12;
export const ROLE_VIEW_PATH = '/api/auth/view-as';

/** Roller som går att växla till. `admin` är den egna rollen och står inte här. */
export const SWITCHABLE_ROLES = [
  'startup_member',
  'partner',
  'coach',
  'mentor',
  'incubator_lead',
  'observer'
] as const satisfies readonly Role[];

export type SwitchableRole = (typeof SWITCHABLE_ROLES)[number];

/** Vad rollen är, i en rad — visas i väljaren. */
export const SWITCHABLE_ROLE_HINT: Record<SwitchableRole, string> = {
  startup_member: 'Ett bolag i programmet. Ser bara sitt eget bolag.',
  partner: 'Extern partner, till exempel en investerare eller kommun.',
  coach: 'Affärscoach hos Movexum.',
  mentor: 'Mentor kopplad till bolag.',
  incubator_lead: 'Ledning — allt utom det som bara en administratör gör.',
  observer: 'Läser, men ändrar ingenting.'
};

const PB_ID = /^[a-z0-9]{15}$/;

export function isSwitchableRole(value: unknown): value is SwitchableRole {
  return typeof value === 'string' && (SWITCHABLE_ROLES as readonly string[]).includes(value);
}

export function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && PB_ID.test(value);
}

export interface RoleViewChoice {
  role: SwitchableRole;
  /** Bolaget en bolagsmedlem hör till. Bara satt för `startup_member`. */
  startupId?: string;
}

/**
 * Tolkar formulärets eller cookiens värden. `null` = inget giltigt val.
 * En bolagsmedlem utan bolag är inget giltigt val; för övriga roller
 * släpps ett medskickat bolag.
 */
export function cleanRoleViewChoice(role: unknown, startupId: unknown): RoleViewChoice | null {
  if (!isSwitchableRole(role)) return null;
  if (role !== 'startup_member') return { role };
  if (!isRecordId(startupId)) return null;
  return { role, startupId };
}

export function serializeRoleView(choice: RoleViewChoice): string {
  const value: { v: 1; role: SwitchableRole; startup?: string } = { v: 1, role: choice.role };
  if (choice.role === 'startup_member' && choice.startupId) value.startup = choice.startupId;
  return encodeURIComponent(JSON.stringify(value));
}

export function parseRoleView(raw: string | undefined | null): RoleViewChoice | null {
  if (!raw || raw.length > 400) return null;
  try {
    const value = raw.startsWith('%7B') ? decodeURIComponent(raw) : raw;
    const parsed = JSON.parse(value) as { v?: unknown; role?: unknown; startup?: unknown } | null;
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return null;
    return cleanRoleViewChoice(parsed.role, parsed.startup);
  } catch {
    return null;
  }
}

/**
 * Vilka administratörer som får växla. `MOVEXUM_ROLE_SWITCH_EMAILS` på
 * web-appen: tomt = alla administratörer, en lista med e-postadresser = bara
 * de, `off` = ingen.
 */
export type RoleSwitchPolicy = { mode: 'admins' } | { mode: 'off' } | { mode: 'list'; emails: string[] };

export function parseRoleSwitchPolicy(raw: string | undefined | null): RoleSwitchPolicy {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return { mode: 'admins' };
  if (['off', '0', 'false', 'none'].includes(value)) return { mode: 'off' };
  const emails = value
    .split(/[\s,;]+/)
    .map((e) => e.trim())
    .filter((e) => e.includes('@'));
  // En lista utan en enda adress är ett skrivfel — stäng hellre av än öppna.
  return emails.length > 0 ? { mode: 'list', emails } : { mode: 'off' };
}

/** Får kontot växla roll? Prövas mot de RIKTIGA rollerna, aldrig de visade. */
export function canSwitchRoles(
  realRoles: readonly Role[] | undefined,
  email: string | undefined,
  policy: RoleSwitchPolicy
): boolean {
  if (!realRoles || !realRoles.includes('admin')) return false;
  if (policy.mode === 'off') return false;
  if (policy.mode === 'admins') return true;
  const own = (email ?? '').trim().toLowerCase();
  return own !== '' && policy.emails.includes(own);
}

/**
 * Sidmenyn för en visad roll: det ett nytt konto med rollen får förbockat
 * (§ 36.3) — det en nyss inbjuden person ser.
 */
export function modulesForRoleView(role: SwitchableRole): string[] {
  return defaultModulesForRoles([role]);
}

/** Cookiens attribut. `maxAge: 0` tar bort den. */
export function roleViewCookieOptions(secure: boolean, maxAge: number = ROLE_VIEW_MAX_AGE_S) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
    maxAge
  };
}
