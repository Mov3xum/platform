import 'server-only';
import '@/lib/pb-filter-guard';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import PocketBase from 'pocketbase';
import { chatAssistantName, resolveUserModules, type Role } from '@platform/shared';
import {
  ROLE_VIEW_COOKIE,
  canSwitchRoles,
  modulesForRoleView,
  parseRoleSwitchPolicy,
  parseRoleView,
  type SwitchableRole
} from '@/lib/role-switch';
import { getPublicPbUrl, getServerPbUrl } from '@/lib/pb-url';
import {
  ENDED_SESSION_COOKIE,
  isEndedSession,
  parseAuthCookie,
  USERS_COLLECTION_NAME,
  type ParsedAuthCookie
} from '@/lib/session-token';

const SERVER_PB_URL = getServerPbUrl();
const PUBLIC_PB_URL = getPublicPbUrl();
export const AUTH_COOKIE = 'pb_auth';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  tenant: string;
  tenantSlug?: string;
  tenantName?: string;
  linkedStartups: string[];
  avatarUrl?: string;
  tenantLogoLightUrl?: string;
  tenantLogoDarkUrl?: string;
  /** Effektiv allow-lista över moduler i sidofältet (§ 36.3). */
  enabledModules: string[];
  /** Vad personen döpt sin chatt till (§ 73); standardnamnet när inget valts. */
  assistantName: string;
  /**
   * Rollväxlaren (§ 72). Satt bara för den som får växla roll — en
   * administratör. När `active` är satt bär `roles`, `linkedStartups` och
   * `enabledModules` ovan den VISADE rollen; `realRoles` är kontots egna.
   */
  roleSwitch?: {
    realRoles: Role[];
    active: SwitchableRole | null;
    startupId?: string;
    startupName?: string;
  };
}

/**
 * Sessionsmodell (härdad 2026-09-30, CLAUDE.md § 10.3 "Sessionsvalidering").
 *
 * Cookien `pb_auth` bar `{ token, model }`, där `model` var en OSIGNERAD
 * kopia av användarposten som kunde redigeras av den som har webbläsaren
 * (DevTools) — httpOnly hindrar bara JS. Sedan § 68 skrivs ingen `model`;
 * cookien bär tokenen och sessionens inställningar, lika osignerade.
 * Tidigare: (1) identiteten togs ur `model.id`, och
 * eftersom `users.viewRule` låter alla i tenanten läsa varandra kunde ett
 * redigerat `model.id` + egen giltig token ge en ANNAN användares roller i
 * sessionen; (2) när PB-uppslaget misslyckades föll koden tillbaka på
 * cookiens `model` → påhittade roller (t.ex. `admin`) gällde i alla server-
 * actions som gör superuser-fallback efter en `hasRole`-kontroll (§ 21.3).
 *
 * Nu: identiteten kommer ur TOKENENS payload (`parseAuthCookie`), posten läses
 * ALLTID färskt från PocketBase med samma token (PB verifierar signaturen), och
 * varje fel — 401/403/404 (ogiltig/återkallad token, raderad användare), 5xx
 * eller nätverksfel — ger `null` (fail-closed, SOC 2 § 10.4: degraderat läge
 * felar tydligt). Cookiens `model` används ALDRIG för sessionen. Resultatet
 * cachas per request (`react.cache`) så layout, sida och skal delar ETT
 * PB-anrop.
 */

const readAuthCookie = cache(async (): Promise<ParsedAuthCookie | null> => {
  const store = await cookies();
  const session = parseAuthCookie(store.get(AUTH_COOKIE)?.value);
  // En session som loggats ut gäller inte, även om ett sent förnyelsesvar
  // hunnit skriva tillbaka cookien (§ 68.2).
  if (session && isEndedSession(session, store.get(ENDED_SESSION_COOKIE)?.value)) return null;
  return session;
});

export async function getServerPb(): Promise<PocketBase> {
  const pb = new PocketBase(SERVER_PB_URL);
  pb.autoCancellation(false);

  const session = await readAuthCookie();
  if (session) {
    // Bara token + id ur payloaden — cookiens `model` är otillförlitlig.
    pb.authStore.save(session.token, {
      id: session.userId,
      collectionName: USERS_COLLECTION_NAME
    } as never);
  }

  return pb;
}

type FreshUserRecord = Record<string, unknown> & {
  id: string;
  expand?: {
    tenant?: Record<string, unknown> & {
      id: string;
      name: string;
      slug: string;
      logo_light?: string;
      logo_dark?: string;
    };
  };
};

/**
 * Verifierar sessionen mot PocketBase. `null` vid varje fel — aldrig en
 * gissning ur cookien. Loggen är PII-fri (status, aldrig id/e-post/token).
 */
const loadVerifiedUser = cache(async (): Promise<FreshUserRecord | null> => {
  const session = await readAuthCookie();
  if (!session) return null;

  const pb = new PocketBase(SERVER_PB_URL);
  pb.autoCancellation(false);
  pb.authStore.save(session.token, { id: session.userId, collectionName: USERS_COLLECTION_NAME } as never);

  try {
    const fresh = await pb
      .collection(USERS_COLLECTION_NAME)
      .getOne<FreshUserRecord>(session.userId, { expand: 'tenant' });
    // Defense-in-depth: posten måste vara exakt tokenens subjekt.
    if (!fresh || fresh.id !== session.userId) return null;
    return fresh;
  } catch (err) {
    const status = (err as { status?: number }).status ?? 0;
    // 401/403/404 = ogiltig/återkallad token eller raderad användare → tyst
    // utloggad. Övrigt (PB nere/nätverk) loggas — men sessionen ges ändå
    // aldrig ur cookien.
    if (status === 0 || status >= 500) {
      console.error('[auth] session verification failed', { status });
    }
    return null;
  }
});

function rolesOf(m: FreshUserRecord): Role[] {
  return (Array.isArray(m.roles) ? (m.roles as string[]) : []) as Role[];
}

/** Får kontot växla roll (§ 72)? Prövas mot de riktiga rollerna ur PocketBase. */
function maySwitchRoles(m: FreshUserRecord): boolean {
  return canSwitchRoles(
    rolesOf(m),
    typeof m.email === 'string' ? m.email : '',
    parseRoleSwitchPolicy(process.env.MOVEXUM_ROLE_SWITCH_EMAILS)
  );
}

interface ActiveRoleView {
  role: SwitchableRole;
  startupId?: string;
  startupName?: string;
}

/**
 * Rollen en administratör valt att se plattformen som (§ 72), eller `null`.
 * Cookien är osignerad: den läses bara för ett konto som får växla, och
 * bolaget en "bolagsmedlem" hör till läses ur PocketBase med
 * administratörens egen token och måste ligga i samma tenant. Går något inte
 * att bekräfta gäller kontots egna roller.
 */
const loadRoleView = cache(async (): Promise<ActiveRoleView | null> => {
  const m = await loadVerifiedUser();
  if (!m || !maySwitchRoles(m)) return null;

  const store = await cookies();
  const choice = parseRoleView(store.get(ROLE_VIEW_COOKIE)?.value);
  if (!choice) return null;
  if (choice.role !== 'startup_member') return { role: choice.role };
  if (!choice.startupId) return null;

  try {
    const pb = await getServerPb();
    const startup = await pb
      .collection('startups')
      .getOne<{ id: string; name?: string; tenant?: string }>(choice.startupId, { fields: 'id,name,tenant' });
    if (!startup?.id || !m.tenant || startup.tenant !== m.tenant) return null;
    return { role: choice.role, startupId: startup.id, startupName: startup.name || '' };
  } catch {
    return null;
  }
});

export async function getCurrentUser(): Promise<SessionUser | null> {
  const m = await loadVerifiedUser();
  if (!m) return null;

  const tenantId = (m.tenant as string) || '';
  const tenant = m.expand?.tenant;

  const avatarFilename = m.avatar as string | undefined;
  const avatarUrl = avatarFilename
    ? `${PUBLIC_PB_URL}/api/files/users/${m.id}/${avatarFilename}`
    : undefined;

  const logoLightFilename = tenant?.logo_light;
  const logoDarkFilename = tenant?.logo_dark;
  const tenantLogoLightUrl = logoLightFilename
    ? `${PUBLIC_PB_URL}/api/files/tenants/${tenantId}/${logoLightFilename}`
    : undefined;
  const tenantLogoDarkUrl = logoDarkFilename
    ? `${PUBLIC_PB_URL}/api/files/tenants/${tenantId}/${logoDarkFilename}`
    : undefined;

  // Modulåtkomst per användare (§ 36.3): allow-listan `enabled_modules` är
  // sanningen; saknas den (konto före migration 1700000144) gäller allt
  // rollen tillåter minus ev. legacy `disabled_modules` på användaren.
  // Tenantens gamla globala `disabled_modules` läses INTE längre.
  const realRoles = rolesOf(m);
  // Rollväxlaren (§ 72): en administratör som valt att se plattformen som en
  // annan roll bär den rollen i hela webbappen. Sidmenyn blir den ett nytt
  // konto med rollen får, och bolagskopplingen det valda bolaget.
  const view = await loadRoleView();
  const roles: Role[] = view ? [view.role] : realRoles;
  const enabledModules = resolveUserModules(
    view
      ? { roles, stored: modulesForRoleView(view.role) }
      : { roles, stored: m.enabled_modules, legacyDisabled: m.disabled_modules }
  );
  const ownLinkedStartups = Array.isArray(m.linked_startups) ? (m.linked_startups as string[]) : [];
  const linkedStartups = view ? (view.startupId ? [view.startupId] : []) : ownLinkedStartups;

  return {
    id: m.id,
    email: (m.email as string) || '',
    name: (m.display_name as string) || (m.email as string) || '',
    roles,
    tenant: tenantId,
    tenantSlug: tenant?.slug,
    tenantName: tenant?.name,
    linkedStartups,
    avatarUrl,
    tenantLogoLightUrl,
    tenantLogoDarkUrl,
    enabledModules,
    assistantName: chatAssistantName(m.chat_assistant_name),
    ...(maySwitchRoles(m)
      ? {
          roleSwitch: {
            realRoles,
            active: view?.role ?? null,
            ...(view?.startupId ? { startupId: view.startupId, startupName: view.startupName } : {})
          }
        }
      : {})
  };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }
  return user;
}
