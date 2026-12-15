import { revalidatePath } from 'next/cache';
import { getServerPb } from '@/lib/auth.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { feedbackJson, formFiles, requireFeedbackUser } from '@/lib/feedback/http.server';
import { createFeedbackCard } from '@/lib/feedback/write.server';

/**
 * POST /api/onskemal — lägg upp ett nytt kort under Önskemål & buggar, med
 * eller utan bilagor (CLAUDE.md § 49). Formulärdata: `title`, `description`,
 * `kind`, `area` och noll eller flera `files`.
 *
 * Route-handler (inte server action): bilagor ryms inte i en action, och ett
 * formulär som legat öppet över en deploy går fortfarande att skicka.
 * Rollen, valideringen, mejlet och audit ligger i `createFeedbackCard`.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 30;

export async function POST(request: Request): Promise<Response> {
  const gate = await requireFeedbackUser(request);
  if (!gate.ok) return gate.response;
  const { user } = gate;

  const limitKey = `feedback-create:${user.id}`;
  if ((await checkRateLimit(limitKey, MAX_PER_WINDOW)).blocked) {
    return feedbackJson({ error: 'Du har lagt upp många kort på kort tid. Försök igen om en stund.' }, 429);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return feedbackJson({ error: 'Kunde inte läsa formuläret. Är filerna för stora?' }, 400);
  }

  const pb = await getServerPb();
  const result = await createFeedbackCard(
    pb,
    user,
    {
      title: form.get('title'),
      description: form.get('description'),
      kind: form.get('kind'),
      area: form.get('area')
    },
    formFiles(form)
  );
  if (!result.ok) return feedbackJson({ error: result.error }, result.status);

  await recordFailure(limitKey, WINDOW_MS);
  revalidatePath('/onskemal');
  return feedbackJson({ ok: true, id: result.id, ...(result.warning ? { warning: result.warning } : {}) });
}
