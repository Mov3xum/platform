import { hrFileResponse, hrJsonError, requireHrContext } from '@/lib/hr/http.server';
import { openWellnessReceipt } from '@/lib/hr/wellness.server';
import { openDocument } from '@/lib/hr/flows.server';

/**
 * Skyddade filer i personalmodulen (CLAUDE.md § 72). Åtkomsten prövas för
 * varje hämtning; filen lämnas som bilaga och körs aldrig på appens origin.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> }
): Promise<Response> {
  const gate = await requireHrContext(request);
  if (!gate.ok) return gate.response;
  const { kind, id } = await params;
  if (kind === 'kvitto') {
    const result = await openWellnessReceipt(gate.ctx, id);
    if (!result.ok) return hrJsonError(result.error, result.status);
    return hrFileResponse(result.value.response, result.value.filename, result.value.mime);
  }
  if (kind === 'dokument') {
    const result = await openDocument(gate.ctx, id);
    if (!result.ok) return hrJsonError(result.error, result.status);
    return hrFileResponse(result.value.response, result.value.filename, result.value.mime);
  }
  return hrJsonError('Okänd fil.', 404);
}
