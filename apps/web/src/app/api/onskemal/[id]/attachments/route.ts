import { revalidatePath } from 'next/cache';
import { getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { feedbackJson, formFiles, requireFeedbackUser } from '@/lib/feedback/http.server';
import { addFeedbackAttachments, removeFeedbackAttachment } from '@/lib/feedback/write.server';

/**
 * Bilagor på ett befintligt kort (CLAUDE.md § 49).
 *   POST   — formulärdata med en eller flera `files`.
 *   DELETE — `?name=<lagrat filnamn>`.
 * Samma rätt som att ändra kortet (den som skrev det tills det är klart,
 * eller ledningen) — prövas i skrivvägen.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const WINDOW_MS = 10 * 60 * 1000;
const MAX_UPLOADS_PER_WINDOW = 60;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const gate = await requireFeedbackUser(request);
  if (!gate.ok) return gate.response;
  const { user } = gate;
  const { id } = await params;

  const limitKey = `feedback-upload:${user.id}`;
  if ((await checkRateLimit(limitKey, MAX_UPLOADS_PER_WINDOW)).blocked) {
    return feedbackJson({ error: 'Du har laddat upp många filer på kort tid. Försök igen om en stund.' }, 429);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return feedbackJson({ error: 'Kunde inte läsa filen. Är den för stor?' }, 400);
  }

  const pb = await getServerPb();
  const result = await addFeedbackAttachments(pb, user, id, formFiles(form));
  if (!result.ok) return feedbackJson({ error: result.error }, result.status);

  await recordFailure(limitKey, WINDOW_MS);
  revalidatePath('/onskemal');
  return feedbackJson({ ok: true, attachments: result.attachments });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const gate = await requireFeedbackUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  const name = new URL(request.url).searchParams.get('name') ?? '';

  const pb = await getServerPb();
  const result = await removeFeedbackAttachment(pb, gate.user, id, name);
  if (!result.ok) return feedbackJson({ error: result.error }, result.status);

  revalidatePath('/onskemal');
  return feedbackJson({ ok: true, attachments: result.attachments });
}
