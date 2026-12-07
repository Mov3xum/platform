import { getCurrentUser } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { isValidTurnId, stopTurn } from '@/lib/ai/turn-abort';
import type { Role } from '@platform/shared';

// Stoppknappen i chatten: avbryter en pågående tur som den inloggade själv
// startade. Det som hunnit göras (text, utförda skrivningar) sparas av
// strömningsrouten. Route handler, inte server action — fungerar även i en
// flik som laddades före en deploy (§ 17.8).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });
}

export async function POST(req: Request): Promise<Response> {
  // Bara anrop från appen själv (inloggningscookien är SameSite=Lax).
  if (req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Åtkomst nekad.' }, 403);
  const user = await getCurrentUser();
  if (!user) return json({ error: 'Ej inloggad.' }, 401);
  if (!hasRole(user.roles, STAFF_ROLES)) return json({ error: 'Åtkomst nekad.' }, 403);

  let turnId: unknown;
  try {
    turnId = ((await req.json()) as { turnId?: unknown }).turnId;
  } catch {
    return json({ error: 'Body måste vara JSON.' }, 400);
  }
  if (!isValidTurnId(turnId)) return json({ error: 'Ogiltigt id.' }, 400);

  // false = turen körs inte i den här processen (redan klar, eller i en annan
  // container). Klienten slutar lyssna oavsett.
  return json({ stopped: stopTurn(turnId, user.id) });
}
