import { getServerPb } from '@/lib/auth.server';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { suggestRedactionsForLines } from '@/lib/redaction/store.server';

/**
 * AI-förslag på maskningar för en omgång av handlingens text (CLAUDE.md
 * § 71.7). Webbläsaren skickar raderna, servern frågar Mistral (EU) och svarar
 * med rad + teckenintervall. Ingenting maskas och ingen text sparas här —
 * förslagen blir maskningar först när en människa godkänner dem i editorn.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 150;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  let body: Record<string, unknown> | null = null;
  try {
    const parsed = (await request.json()) as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!body) return jsonError('Ogiltigt anrop.', 400);
  // Avbryter användaren (eller stänger fliken) avbryts även anropet mot AI-tjänsten.
  const result = await suggestRedactionsForLines(await getServerPb(), gate.user, id, body.lines, { signal: request.signal });
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ ...result.value });
}
