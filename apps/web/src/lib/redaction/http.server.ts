import 'server-only';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { canCreateRedaction } from '@platform/shared';
import type { RedactionUser, StoreResult } from './store.server';

/**
 * Gemensam grind för maskningens route-handlers (CLAUDE.md § 71): inloggad,
 * modulen Upphandlingar, en roll som får maska, och inget anrop från en annan
 * webbplats. Ärendets egen åtkomst (ledning / upplagd av / delad med) prövas
 * i lagret för varje anrop.
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function jsonError(error: string, status: number, extra?: Record<string, unknown>): Response {
  return NextResponse.json({ error, ...(extra ?? {}) }, { status, headers: NO_STORE });
}

export function jsonOk(body: Record<string, unknown>): Response {
  return NextResponse.json(body, { headers: NO_STORE });
}

export function storeError<T>(result: StoreResult<T> & { problems?: string[] }): Response {
  if (result.ok) return jsonOk({});
  return jsonError(result.error, result.status, result.problems ? { problems: result.problems } : undefined);
}

export async function requireRedactionUser(
  request: Request
): Promise<{ ok: true; user: RedactionUser } | { ok: false; response: Response }> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return { ok: false, response: jsonError('Anropet måste göras inifrån plattformen.', 403) };
  }
  const user = await getCurrentUser();
  if (!user) return { ok: false, response: jsonError('Ej inloggad.', 401) };
  if (
    !canAccessModuleForUser(user.roles, 'upphandlingar', user.enabledModules) ||
    !canCreateRedaction(user.roles)
  ) {
    return { ok: false, response: jsonError('Åtkomst nekad.', 403) };
  }
  return { ok: true, user: { id: user.id, tenant: user.tenant, roles: user.roles } };
}
