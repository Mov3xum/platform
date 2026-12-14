import { getServerPb } from '@/lib/auth.server';
import { jsonError, requireRedactionUser } from '@/lib/redaction/http.server';
import { askRedactionAssistantForCase } from '@/lib/redaction/store.server';

/**
 * Maskningsassistenten (CLAUDE.md § 71.8): en fråga om sekretess och
 * utlämnande, besvarad ur lagtexten (OSL, OSF, 2 kap. TF). Svaret strömmas
 * som NDJSON: `step` (vad assistenten läser just nu), sedan `final` eller
 * `error`. Ingenting maskas och ingenting av frågan eller svaret sparas.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 200;

type Ctx = { params: Promise<{ id: string }> };

const MAX_BODY_BYTES = 2_500_000;

export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const gate = await requireRedactionUser(request);
  if (!gate.ok) return gate.response;
  const { id } = await params;
  let body: Record<string, unknown> | null = null;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return jsonError('Frågan är för stor. Skicka färre sidor.', 413);
    const parsed = JSON.parse(raw) as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!body) return jsonError('Ogiltigt anrop.', 400);
  const pb = await getServerPb();
  const user = gate.user;
  const input = body;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: Record<string, unknown>) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        const result = await askRedactionAssistantForCase(pb, user, id, input, {
          signal: request.signal,
          onStep: (label) => send({ type: 'step', label })
        });
        if (result.ok) send({ type: 'final', ...result.value });
        else send({ type: 'error', error: result.error, status: result.status });
      } catch (err) {
        console.error('[redaction-assistant] route failed', { id, name: err instanceof Error ? err.name : 'unknown' });
        send({ type: 'error', error: 'Assistenten kunde inte svara. Försök igen.', status: 500 });
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          /* redan stängd */
        }
      }
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Accel-Buffering': 'no'
    }
  });
}
