import { getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { saveRedactionInstructions } from '@/lib/redaction/store.server';

/**
 * Handläggarens instruktioner till AI-förslagen och assistenten
 * (CLAUDE.md § 71.11). Texten tvättas och kapas i lagret; åtkomsten till
 * ärendet prövas där.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const rateKey = `redaction-instructions:${gate.user.id}`;
  if ((await checkRateLimit(rateKey, 60)).blocked) return jsonError('För många sparningar just nu. Vänta en stund.', 429);
  await recordFailure(rateKey, 10 * 60 * 1000);

  let text: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 40_000) return jsonError('Instruktionerna är för långa.', 400);
    text = (JSON.parse(raw) as { text?: unknown }).text;
  } catch {
    return jsonError('Instruktionerna gick inte att ta emot.', 400);
  }
  const result = await saveRedactionInstructions(await getServerPb(), gate.user, id, text);
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ ...result.value });
}
