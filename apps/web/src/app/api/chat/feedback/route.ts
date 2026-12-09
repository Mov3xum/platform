import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { saveChatFeedback } from '@/lib/ai/chat-feedback.server';
import { isChatFeedbackRating, isChatMessageKey } from '@platform/shared';
import type { Role } from '@platform/shared';

// Tumme upp / tumme ned på ett svar i chatten (CLAUDE.md § 9.10). Route
// handler, inte server action — fungerar även i en flik som laddades före en
// deploy (§ 17.8). Bara den som äger tråden kan betygsätta; samtalets innehåll
// lämnar aldrig tråden.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Samma krets som chatten själv.
const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_PER_USER = 120;
const MAX_BODY_BYTES = 8 * 1024;
const ID_RE = /^[a-z0-9]{15}$/;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers }
  });
}

export async function POST(req: Request): Promise<Response> {
  // Bara anrop från appen själv (inloggningscookien är SameSite=Lax).
  if (req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Åtkomst nekad.' }, 403);
  const user = await getCurrentUser();
  if (!user) return json({ error: 'Ej inloggad.' }, 401);
  if (!hasRole(user.roles, STAFF_ROLES)) return json({ error: 'Åtkomst nekad.' }, 403);

  const rateKey = `chat-feedback:${user.id}`;
  const limited = await checkRateLimit(rateKey, RATE_MAX_PER_USER);
  if (limited.blocked) {
    return json({ error: 'För många betyg just nu. Vänta en stund och försök igen.' }, 429, {
      'retry-after': String(limited.retryAfterSec)
    });
  }

  let body: { threadId?: unknown; messageAt?: unknown; rating?: unknown; reason?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: 'För stor begäran.' }, 413);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed as typeof body;
  } catch {
    return json({ error: 'Body måste vara JSON.' }, 400);
  }

  const threadId = typeof body.threadId === 'string' ? body.threadId : '';
  if (!ID_RE.test(threadId)) return json({ error: 'Ogiltig tråd.' }, 400);
  if (!isChatMessageKey(body.messageAt)) return json({ error: 'Ogiltigt svar.' }, 400);
  const rating = body.rating === 'clear' ? 'clear' : isChatFeedbackRating(body.rating) ? body.rating : null;
  if (!rating) return json({ error: 'Ogiltigt betyg.' }, 400);
  if (body.reason !== undefined && typeof body.reason !== 'string') {
    return json({ error: 'Ogiltig kommentar.' }, 400);
  }

  await recordFailure(rateKey, RATE_WINDOW_MS);

  const pb = await getServerPb();
  const result = await saveChatFeedback(pb, user, {
    threadId,
    messageAt: body.messageAt,
    rating,
    reason: body.reason
  });
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ ok: true, feedback: result.state });
}
