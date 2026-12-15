import { hrJsonError, hrRespond, readHrBody, requireHrContext } from '@/lib/hr/http.server';
import { removeEmployee, saveEmployee, saveHrSettings, type HrContext } from '@/lib/hr/core.server';
import { cancelAbsence, closeAbsence, createAbsence, decideAbsence } from '@/lib/hr/absence.server';
import { cancelWellnessClaim, decideWellnessClaim } from '@/lib/hr/wellness.server';
import {
  ackPolicy,
  createWorkEnvReport,
  deleteChecklistRun,
  deleteDocument,
  deletePolicy,
  handleWorkEnvReport,
  saveChecklistTemplate,
  savePolicy,
  signDocument,
  startChecklist,
  tickChecklistItem
} from '@/lib/hr/flows.server';
import { confirmReview, createReview, deleteReview, saveReviewAnswers, saveReviewManager } from '@/lib/hr/reviews.server';
import { clientIpFromRequest } from '@/lib/client-ip';

/**
 * Personalmodulens åtgärder (CLAUDE.md § 72). En route med en operation per
 * anrop; varje operation prövar själv vem som får göra vad (lagret).
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Body = Record<string, unknown>;
type Handler = (ctx: HrContext, body: Body, request: Request) => Promise<Response>;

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
  'settings-save': async (ctx, body) => hrRespond(await saveHrSettings(ctx, body)),
  // Policyer
  'policy-save': async (ctx, body) => hrRespond(await savePolicy(ctx, body), (v) => ({ id: v.id })),
  'policy-delete': async (ctx, body) => hrRespond(await deletePolicy(ctx, body.id)),
  'policy-ack': async (ctx, body) => hrRespond(await ackPolicy(ctx, body.id)),
  // Introduktion och avslut
  'checklist-template-save': async (ctx, body) => hrRespond(await saveChecklistTemplate(ctx, body), (v) => ({ id: v.id })),
  'checklist-start': async (ctx, body) => hrRespond(await startChecklist(ctx, body), (v) => ({ id: v.id })),
  'checklist-tick': async (ctx, body) => hrRespond(await tickChecklistItem(ctx, body), (v) => ({ status: v.status })),
  'checklist-delete': async (ctx, body) => hrRespond(await deleteChecklistRun(ctx, body.id)),
  // Personaldokument
  'document-sign': async (ctx, body, request) => hrRespond(await signDocument(ctx, body, clientIpFromRequest(request))),
  'document-delete': async (ctx, body) => hrRespond(await deleteDocument(ctx, body.id)),
  // Arbetsmiljö
  'workenv-create': async (ctx, body) => hrRespond(await createWorkEnvReport(ctx, body), (v) => ({ id: v.id })),
  'workenv-handle': async (ctx, body) => hrRespond(await handleWorkEnvReport(ctx, body)),
  // Medarbetarsamtal
  'review-create': async (ctx, body) => hrRespond(await createReview(ctx, body), (v) => ({ id: v.id })),
  'review-answers': async (ctx, body) => hrRespond(await saveReviewAnswers(ctx, body)),
  'review-manager': async (ctx, body) => hrRespond(await saveReviewManager(ctx, body)),
  'review-confirm': async (ctx, body) => hrRespond(await confirmReview(ctx, body.id)),
  'review-delete': async (ctx, body) => hrRespond(await deleteReview(ctx, body.id))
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
    return await handler(gate.ctx, body, request);
  } catch (err) {
    console.error('[hr] op failed', { op, error: err instanceof Error ? err.name : 'unknown' });
    return hrJsonError('Något gick fel. Försök igen.', 500);
  }
}
