import { getServerPb } from '@/lib/auth.server';
import { jsonError, jsonOk, requireRedactionUser } from '@/lib/redaction/http.server';
import {
  deleteRedaction,
  logRedactionDisclosure,
  reopenRedaction,
  reverifyRedaction,
  saveRedactionMasks,
  setRedactionKeep,
  shareRedaction
} from '@/lib/redaction/store.server';

/**
 * Ett maskningsärende (CLAUDE.md § 71): spara maskningar (PUT); öppna för
 * ändring, dela med kollegor, undanta från gallring, kontrollera filen på
 * nytt eller logga utlämnandet i diariet (POST); ta bort (DELETE). Route handlers i
 * stället för server actions så att en lång arbetsstund i editorn inte bryts
 * av en deploy (§ 17.8-läxan).
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Omkontrollen läser hela den maskade filen.
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function PUT(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return jsonError('Ogiltigt anrop.', 400);
  // `suggestions` skickas bara med när editorn har AI-förslag att spara (§ 71.7).
  const result = await saveRedactionMasks(gate.user, id, body.masks, 'suggestions' in body ? body.suggestions : undefined);
  if (!result.ok) return jsonError(result.error, result.status);
  return jsonOk({ count: result.value.masks.length, dropped: result.value.dropped, suggestions: result.value.suggestions });
}

export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return jsonError('Ogiltigt anrop.', 400);
  const pb = await getServerPb();
  if (body.action === 'reopen') {
    const result = await reopenRedaction(pb, gate.user, id);
    return result.ok ? jsonOk({}) : jsonError(result.error, result.status);
  }
  if (body.action === 'share') {
    const result = await shareRedaction(pb, gate.user, id, body.userIds);
    return result.ok ? jsonOk({ shared: result.value.shared }) : jsonError(result.error, result.status);
  }
  if (body.action === 'keep') {
    const result = await setRedactionKeep(pb, gate.user, id, body.keep);
    return result.ok ? jsonOk({ keep: result.value.keep }) : jsonError(result.error, result.status);
  }
  if (body.action === 'verify') {
    const result = await reverifyRedaction(gate.user, id);
    return result.ok ? jsonOk({ ...result.value }) : jsonError(result.error, result.status);
  }
  if (body.action === 'disclose') {
    const result = await logRedactionDisclosure(pb, gate.user, id, {
      request_summary: body.request_summary,
      requested_at: body.requested_at,
      secrecy_basis: body.secrecy_basis,
      note: body.note
    });
    return result.ok ? jsonOk({ ...result.value }) : jsonError(result.error, result.status);
  }
  return jsonError('Okänd åtgärd.', 400);
}

export async function DELETE(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const result = await deleteRedaction(await getServerPb(), gate.user, id);
  return result.ok ? jsonOk({ procurement: result.value.procurement }) : jsonError(result.error, result.status);
}
