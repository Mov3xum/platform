import 'server-only';
import { NextResponse } from 'next/server';
import { getCurrentUser, type SessionUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';

/**
 * Gemensam grind för route-handlers under /api/onskemal (CLAUDE.md § 49):
 * inloggad, modulen Önskemål & buggar påslagen, och inget anrop från en annan
 * webbplats. Vad just den här personen får göra med ett kort prövas i
 * skrivvägen (`lib/feedback/write.server.ts`).
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function feedbackJson(body: Record<string, unknown>, status = 200): Response {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function requireFeedbackUser(
  request: Request
): Promise<{ ok: true; user: SessionUser } | { ok: false; response: Response }> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return { ok: false, response: feedbackJson({ error: 'Anropet måste göras inifrån plattformen.' }, 403) };
  }
  const user = await getCurrentUser();
  if (!user) return { ok: false, response: feedbackJson({ error: 'Ej inloggad.' }, 401) };
  if (!canAccessModuleForUser(user.roles, 'onskemal', user.enabledModules)) {
    return { ok: false, response: feedbackJson({ error: 'Åtkomst nekad.' }, 403) };
  }
  return { ok: true, user };
}

/** Filerna ur ett formulär (fältet `files`), utan tomma poster. */
export function formFiles(form: FormData): File[] {
  return form.getAll('files').filter((f): f is File => f instanceof File && (f.size > 0 || f.name !== ''));
}
