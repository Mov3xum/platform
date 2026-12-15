import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { checkRateLimit } from '@/lib/rate-limit';
import { validateChatAssistantName, chatAssistantName, type Role } from '@platform/shared';

// Döp om chatten (CLAUDE.md § 73): sparar vad den inloggade kallar sin
// chattassistent på den egna användarposten. Route handler, inte server
// action — fungerar även i en flik som laddades före en deploy (§ 17.8).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

export async function POST(req: Request): Promise<Response> {
  // Bara anrop från appen själv (inloggningscookien är SameSite=Lax).
  if (req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Åtkomst nekad.' }, 403);
  const user = await getCurrentUser();
  if (!user) return json({ error: 'Ej inloggad.' }, 401);
  if (!hasRole(user.roles, STAFF_ROLES)) return json({ error: 'Åtkomst nekad.' }, 403);

  if ((await checkRateLimit(`chat-assistant-name:${user.id}`, 30)).blocked) return json({ error: 'För många ändringar. Försök igen om en stund.' }, 429);

  let raw: unknown;
  try {
    raw = ((await req.json()) as { name?: unknown }).name;
  } catch {
    return json({ error: 'Body måste vara JSON.' }, 400);
  }
  const res = validateChatAssistantName(raw);
  if (!res.ok) return json({ error: res.error }, 400);

  // Den egna posten, med den egna tokenen (users.updateRule = egen post; fältet
  // omfattas inte av fältlåset, § 10.3). Ingen superuser-reserv: ett nekande
  // här är ett riktigt besked.
  const pb = await getServerPb();
  try {
    const saved = await pb.collection('users').update<Record<string, unknown>>(user.id, {
      chat_assistant_name: res.name
    });
    // PocketBase släpper okända fält tyst (§ 24.4): saknas fältet sparades inget.
    if (!('chat_assistant_name' in saved)) {
      return json(
        { error: 'Namnet kunde inte sparas — databasen saknar fältet. Kör migration 1700000241.' },
        503
      );
    }
    return json({ name: chatAssistantName(saved.chat_assistant_name) });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 0;
    console.warn('[chat] assistant name save failed', { status });
    return json({ error: 'Namnet kunde inte sparas. Försök igen.' }, 500);
  }
}
