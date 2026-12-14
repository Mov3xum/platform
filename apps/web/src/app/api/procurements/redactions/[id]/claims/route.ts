import { REDACTION_CLAIM_MAX_BYTES, isClaimFilename } from '@platform/shared';
import { getServerPb } from '@/lib/auth.server';
import { KnowledgeError, extractKnowledgeFromFile } from '@/lib/ai/knowledge';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import { addRedactionClaim, removeRedactionClaim } from '@/lib/redaction/store.server';

/**
 * Anbudsgivarens sekretessbegäran (CLAUDE.md § 71.9): ett underlag laddas upp
 * som fil (PDF, Word, text) eller klistras in. Bara den utlästa texten sparas
 * på ärendet — filen sparas inte. Texten följer sedan med AI-förslagen och
 * assistentens frågor som DATA.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown'
};

export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const rateKey = `redaction-claims:${gate.user.id}`;
  if ((await checkRateLimit(rateKey, 30)).blocked) return jsonError('För många uppladdningar just nu. Vänta en stund.', 429);
  await recordFailure(rateKey, 10 * 60 * 1000);

  let name = 'Inklistrad text';
  let text = '';
  const type = request.headers.get('content-type') ?? '';
  try {
    if (type.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0) return jsonError('Välj en fil.', 400);
      if (!isClaimFilename(file.name)) return jsonError('Filen måste vara PDF, Word (.docx) eller text (.txt, .md).', 400);
      if (file.size > REDACTION_CLAIM_MAX_BYTES) return jsonError('Filen är för stor (högst 15 MB).', 400);
      // Webbläsaren rapporterar inte alltid typ (t.ex. .md) — filändelsen avgör.
      const ext = file.name.toLowerCase().split('.').pop() ?? '';
      const typed = new File([await file.arrayBuffer()], file.name, { type: MIME_BY_EXT[ext] ?? file.type });
      const extracted = await extractKnowledgeFromFile(typed, { maxTextBytes: 400_000, maxFileBytes: REDACTION_CLAIM_MAX_BYTES });
      name = file.name;
      text = extracted.text;
    } else {
      const body = (await request.json()) as Record<string, unknown>;
      text = typeof body.text === 'string' ? body.text.slice(0, 400_000) : '';
      if (typeof body.name === 'string' && body.name.trim()) name = body.name;
    }
  } catch (err) {
    if (err instanceof KnowledgeError) return jsonError(err.message, 400);
    console.error('[redaction] claim read failed', { id, name: err instanceof Error ? err.name : 'unknown' });
    return jsonError('Underlaget gick inte att läsa.', 400);
  }

  const result = await addRedactionClaim(await getServerPb(), gate.user, id, { name, text });
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ ...result.value });
}

export async function DELETE(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const claimId = new URL(request.url).searchParams.get('claim') ?? '';
  if (!/^[a-z0-9]{6,24}$/.test(claimId)) return jsonError('Ogiltigt underlag.', 400);
  const result = await removeRedactionClaim(await getServerPb(), gate.user, id, claimId);
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ ...result.value });
}
