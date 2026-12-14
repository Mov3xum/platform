import { getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { createRedaction } from '@/lib/redaction/store.server';
import { SAMPLE_REDACTION_FILENAME, SAMPLE_REDACTION_SUPPLIER, buildSampleTenderPdf } from '@/lib/redaction/sample';

/**
 * Skapar ett fristående maskningsärende av ett PÅHITTAT provanbud
 * (CLAUDE.md § 71), så att maskningen kan provas utan en riktig handling.
 * Provfilen innehåller synlig text, dold text, en kommentar, en bilaga och
 * dokumentuppgifter — allt påhittat.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { user } = gate;

  const rateKey = `redaction-sample:${user.id}`;
  const limited = await checkRateLimit(rateKey, 10);
  if (limited.blocked) return jsonError('För många provfiler just nu. Vänta en stund och försök igen.', 429);
  await recordFailure(rateKey, 10 * 60 * 1000);

  const result = await createRedaction(await getServerPb(), user, {
    procurementId: null,
    title: 'Provanbud (påhittat)',
    supplier: SAMPLE_REDACTION_SUPPLIER,
    filename: SAMPLE_REDACTION_FILENAME,
    bytes: await buildSampleTenderPdf()
  });
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ id: result.value.id, pages: result.value.page_count });
}
