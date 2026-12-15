import { hrJsonError, hrRespond, requireHrContext } from '@/lib/hr/http.server';
import { createWellnessClaim, type UploadedFile } from '@/lib/hr/wellness.server';
import { importEmployees } from '@/lib/hr/import.server';
import { createDocument } from '@/lib/hr/flows.server';

/**
 * Uppladdningar i personalmodulen (CLAUDE.md § 72): friskvårdskvitto,
 * personaldokument och import av personalregistret.
 * Route handler, så filen inte begränsas av server actions kroppstak (§ 18.2).
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 30 * 1024 * 1024;

function fields(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function fileOf(form: FormData, key: string): UploadedFile | null {
  const value = form.get(key);
  if (!value || typeof value === 'string') return null;
  return { name: value.name, type: value.type, size: value.size, blob: value };
}

export async function POST(request: Request): Promise<Response> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_BODY_BYTES) return hrJsonError('Filen är för stor.', 413);
  const gate = await requireHrContext(request, { write: true });
  if (!gate.ok) return gate.response;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return hrJsonError('Uppladdningen kunde inte läsas.', 400);
  }
  const op = form.get('op');
  try {
    if (op === 'wellness-create') {
      return hrRespond(await createWellnessClaim(gate.ctx, fields(form), fileOf(form, 'file')), (v) => ({ id: v.id }));
    }
    if (op === 'employees-import') {
      return hrRespond(await importEmployees(gate.ctx, fileOf(form, 'file'), form.get('commit') === '1'), (v) => ({ result: v }));
    }
    if (op === 'document-create') {
      return hrRespond(await createDocument(gate.ctx, fields(form), fileOf(form, 'file')), (v) => ({ id: v.id }));
    }
    return hrJsonError('Okänd åtgärd.', 404);
  } catch (err) {
    console.error('[hr] upload failed', { op: typeof op === 'string' ? op : '', error: err instanceof Error ? err.name : 'unknown' });
    return hrJsonError('Något gick fel. Försök igen.', 500);
  }
}
