import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { REDACTION_MAX_PAGE_PNG_BYTES } from '@platform/shared';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { addRedactionExportPage } from '@/lib/redaction/store.server';

/**
 * En renderad sida till den maskade filen (CLAUDE.md § 71). En sida per anrop
 * håller varje anrop litet. Servern målar själv över maskningarna — bilden som
 * kommer hit behöver inte vara maskad, och det spelar ingen roll om den är det.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const RATE_MAX = 3000;
const RATE_WINDOW_MS = 10 * 60 * 1000;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;

  const rateKey = `redaction-page:${gate.user.id}`;
  const limited = await checkRateLimit(rateKey, RATE_MAX);
  if (limited.blocked) return jsonError('För många anrop just nu. Vänta en stund och försök igen.', 429);
  await recordFailure(rateKey, RATE_WINDOW_MS);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError('Kunde inte läsa sidan.', 400);
  }
  const image = form.get('image');
  if (!(image instanceof File) || image.size === 0) return jsonError('Sidbilden saknas.', 400);
  if (image.size > REDACTION_MAX_PAGE_PNG_BYTES) return jsonError('Sidbilden är för stor.', 413);

  const result = await addRedactionExportPage(gate.user, id, {
    rev: String(form.get('rev') ?? ''),
    page: Number(form.get('page')),
    widthPt: Number(form.get('width_pt')),
    heightPt: Number(form.get('height_pt')),
    png: new Uint8Array(await image.arrayBuffer())
  });
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ page: result.value.page, masks: result.value.masks });
}
