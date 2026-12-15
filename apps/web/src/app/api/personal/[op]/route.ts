import { hrJsonError, hrRespond, readHrBody, requireHrContext } from '@/lib/hr/http.server';
import { removeEmployee, saveEmployee, saveHrSettings, type HrContext } from '@/lib/hr/core.server';
import { cancelAbsence, closeAbsence, createAbsence, decideAbsence } from '@/lib/hr/absence.server';
import { cancelWellnessClaim, decideWellnessClaim } from '@/lib/hr/wellness.server';

/**
 * Personalmodulens åtgärder (CLAUDE.md § 72). En route med en operation per
 * anrop; varje operation prövar själv vem som får göra vad (lagret).
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Body = Record<string, unknown>;
type Handler = (ctx: HrContext, body: Body) => Promise<Response>;

const OPS: Record<string, Handler> = {
  'absence-create': async (ctx, body) =>
    hrRespond(await createAbsence(ctx, body), (v) => ({ id: v.absence.id, status: v.absence.status, warning: v.warning })),
  'absence-decide': async (ctx, body) => hrRespond(await decideAbsence(ctx, body)),
  'absence-cancel': async (ctx, body) => hrRespond(await cancelAbsence(ctx, body.id)),
  'absence-close': async (ctx, body) => hrRespond(await closeAbsence(ctx, body)),
  'wellness-decide': async (ctx, body) => hrRespond(await decideWellnessClaim(ctx, body)),
  'wellness-cancel': async (ctx, body) => hrRespond(await cancelWellnessClaim(ctx, body.id)),
  'employee-save': async (ctx, body) => hrRespond(await saveEmployee(ctx, body)),
  'employee-remove': async (ctx, body) => hrRespond(await removeEmployee(ctx, body.user)),
  'settings-save': async (ctx, body) => hrRespond(await saveHrSettings(ctx, body))
};

export async function POST(request: Request, { params }: { params: Promise<{ op: string }> }): Promise<Response> {
  const { op } = await params;
  const handler = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
  if (!handler) return hrJsonError('Okänd åtgärd.', 404);
  const gate = await requireHrContext(request, { write: true });
  if (!gate.ok) return gate.response;
  const body = await readHrBody(request);
  if (!body) return hrJsonError('Ogiltig begäran.', 400);
  try {
    return await handler(gate.ctx, body);
  } catch (err) {
    console.error('[hr] op failed', { op, error: err instanceof Error ? err.name : 'unknown' });
    return hrJsonError('Något gick fel. Försök igen.', 500);
  }
}
