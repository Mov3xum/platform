import { getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { REDACTION_MAX_ORIGINAL_BYTES } from '@platform/shared';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { createRedaction } from '@/lib/redaction/store.server';

/**
 * Lägg upp en handling för maskning (CLAUDE.md § 71). Route handler (§ 18.2).
 * Filen sparas som skyddad fil. Ingen text läses ut och ingenting skickas
 * till AI — servern räknar bara sidorna och en kontrollsumma.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const RATE_MAX = 40;
const RATE_WINDOW_MS = 10 * 60 * 1000;

export async function POST(request: Request): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { user } = gate;

  const rateKey = `redaction-upload:${user.id}`;
  const limited = await checkRateLimit(rateKey, RATE_MAX);
  if (limited.blocked) {
    return jsonError('För många uppladdningar just nu. Vänta en stund och försök igen.', 429);
  }
  await recordFailure(rateKey, RATE_WINDOW_MS);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError('Kunde inte läsa filen.', 400);
  }
  const entry = form.get('file');
  if (!(entry instanceof File) || entry.size === 0) return jsonError('Ingen fil vald.', 400);
  if (entry.size > REDACTION_MAX_ORIGINAL_BYTES) return jsonError('Filen är för stor (max 30 MB).', 413);
  // Tomt = fristående ärende utan upphandling (Upphandlingar → Maskning).
  const rawProcurement = String(form.get('procurement_id') ?? '').trim();
  if (rawProcurement && !/^[a-z0-9_]{10,40}$/i.test(rawProcurement)) return jsonError('Upphandlingen hittades inte.', 404);
  const procurementId = rawProcurement || null;

  const result = await createRedaction(await getServerPb(), user, {
    procurementId,
    title: String(form.get('title') ?? ''),
    supplier: String(form.get('supplier') ?? ''),
    filename: entry.name || 'handling.pdf',
    bytes: new Uint8Array(await entry.arrayBuffer())
  });
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ id: result.value.id, pages: result.value.page_count });
}
