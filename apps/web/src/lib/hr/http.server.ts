import 'server-only';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { loadHrContext, type HrContext, type HrStoreResult } from './core.server';

/**
 * Gemensam grind för personalmodulens route-handlers (CLAUDE.md § 72):
 * inloggad, modulen Personal på profilen, inget anrop från en annan
 * webbplats. Vad den inloggade får se och göra prövas i lagret per anrop.
 *
 * Route-handlers, inga server actions: en flik som laddades före en deploy
 * ska fortfarande kunna sjukanmäla sig (§ 17.8).
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function hrJsonError(error: string, status: number): Response {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });
}

export function hrJsonOk(body: Record<string, unknown> = {}): Response {
  return NextResponse.json({ ok: true, ...body }, { headers: NO_STORE });
}

export function hrRespond<T>(result: HrStoreResult<T>, map?: (value: T) => Record<string, unknown>): Response {
  if (!result.ok) return hrJsonError(result.error, result.status);
  return hrJsonOk(map ? map(result.value) : {});
}

const WRITE_MAX = 240;
const WRITE_WINDOW_MS = 5 * 60 * 1000;

export async function requireHrContext(
  request: Request,
  opts: { write?: boolean } = {}
): Promise<{ ok: true; ctx: HrContext } | { ok: false; response: Response }> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return { ok: false, response: hrJsonError('Anropet måste göras inifrån plattformen.', 403) };
  }
  const user = await getCurrentUser();
  if (!user) return { ok: false, response: hrJsonError('Ej inloggad.', 401) };
  if (!canAccessModuleForUser(user.roles, 'personal', user.enabledModules)) {
    return { ok: false, response: hrJsonError('Åtkomst nekad.', 403) };
  }
  if (opts.write) {
    const key = `hr-write:${user.id}`;
    const limited = await checkRateLimit(key, WRITE_MAX);
    if (limited.blocked) {
      return { ok: false, response: hrJsonError('För många ändringar just nu. Vänta en stund och försök igen.', 429) };
    }
    await recordFailure(key, WRITE_WINDOW_MS);
  }
  const loaded = await loadHrContext({ id: user.id, tenant: user.tenant, roles: user.roles });
  if (!loaded.ok) return { ok: false, response: hrJsonError(loaded.error, loaded.status) };
  return { ok: true, ctx: loaded.value };
}

/** Läser en JSON-kropp med tak. */
export async function readHrBody(request: Request, maxChars = 400_000): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (text.length > maxChars) return null;
    const parsed: unknown = text ? JSON.parse(text) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Svar som bilaga: aldrig cachad, aldrig körbar på appens origin. */
export function hrFileResponse(upstream: Response, filename: string, mime: string): Response {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const headers = new Headers();
  headers.set('Content-Type', mime);
  const len = upstream.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  headers.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return new Response(upstream.body, { status: 200, headers });
}
