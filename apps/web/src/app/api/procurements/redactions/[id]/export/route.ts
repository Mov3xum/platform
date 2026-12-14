import { getServerPb } from '@/lib/auth.server';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import {
  cancelRedactionExport,
  completeRedactionExport,
  startRedactionExport
} from '@/lib/redaction/store.server';

/**
 * Skapa den maskade filen (CLAUDE.md § 71): `start` låser maskningarna och ger
 * en nyckel, sidorna laddas upp en i taget till /pages, `complete` bygger,
 * kontrollerar och sparar filen. `cancel` går tillbaka till redigering.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonError('Ogiltigt anrop.', 400);
  }

  if (body.action === 'start') {
    const result = await startRedactionExport(gate.user, id, body.masks, body.dpi);
    if (!result.ok) return jsonError(result.error, result.status);
    return jsonOk({ rev: result.value.rev, pages: result.value.pageCount, masks: result.value.masks.length });
  }
  if (body.action === 'complete') {
    const result = await completeRedactionExport(await getServerPb(), gate.user, id, String(body.rev ?? ''));
    if (!result.ok) return jsonError(result.error, result.status, result.problems ? { problems: result.problems } : undefined);
    return jsonOk({ report: result.value.report });
  }
  if (body.action === 'cancel') {
    const result = await cancelRedactionExport(gate.user, id);
    return result.ok ? jsonOk({}) : jsonError(result.error, result.status);
  }
  return jsonError('Okänd åtgärd.', 400);
}
