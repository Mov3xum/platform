import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { parseChatWorkItem } from '@platform/shared';
import { hasRole } from '@/lib/rbac';
import {
  loadOwnedThread,
  createOwnedThread,
  executeThreadTurn,
  friendlyThreadError
} from '@/lib/ai/thread-turn';
import type { ChatAttachment } from '@/lib/ai/chat-input';
import { resolveModelId } from '@/lib/ai/models';
import { ensureModelCatalog } from '@/lib/ai/model-catalog.server';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { isValidTurnId, registerTurn, releaseTurn } from '@/lib/ai/turn-abort';
import type { ChatThread, Role } from '@platform/shared';

// Streamande chatt-turn för /chatt. Kör samma delade turn-/persistenslogik
// som server-action-fallbacken (`executeThreadTurn`) men strömmar agentens
// verktygssteg ("Läser bolagen", "Skapar PowerPoint") OCH själva svaret
// token-för-token live till klienten medan turen körs, och avslutar med hela
// det sparade meddelandeflödet.
//
// Säkerhet: samma RBAC som sendThreadMessageAction (staff-only), ägar-/
// tenant-verifierad tråd, ingen ny dataväg (executeThreadTurn äger
// PII-skydd/whitelist). Same-origin POST → cookie följer med automatiskt;
// CSP `connect-src 'self'` tillåter fetchen.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STAFF_ROLES: Role[] = ['admin', 'incubator_lead', 'coach', 'mentor'];

// Robusthet + kostnadstak (EU AI Act art. 15 / ISO 27001 A.8.x): varje tur är
// ett eller flera Mistral-anrop — en loopande klient eller ett skript ska inte
// kunna bränna tenantens budget. Samma mönster som /api/chat/voice.
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_PER_USER = 60;

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });
}

export async function POST(req: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return jsonError('Ej inloggad.', 401);
  if (!hasRole(user.roles, STAFF_ROLES)) return jsonError('Åtkomst nekad.', 403);

  const rateKey = `chat-stream:${user.id}`;
  const limited = await checkRateLimit(rateKey, RATE_MAX_PER_USER);
  if (limited.blocked) {
    return new Response(
      JSON.stringify({ error: 'För många meddelanden just nu. Vänta en stund och försök igen.' }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'retry-after': String(limited.retryAfterSec)
        }
      }
    );
  }
  await recordFailure(rateKey, RATE_WINDOW_MS);

  let body: {
    threadId?: unknown;
    agentId?: unknown;
    text?: unknown;
    attachments?: unknown;
    model?: unknown;
    openDocumentId?: unknown;
    openWorkItem?: unknown;
    turnId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('Body måste vara JSON.', 400);
  }

  const threadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
  const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : '';
  const text = typeof body.text === 'string' ? body.text : '';

  // Modellval (§ 9.9): tomt = automatiskt. Ett aktuellt id används som det
  // är, ett avvecklat (sparat val, flik från före ett modellbyte) byts mot
  // sin ersättare, och ett okänt avvisas (input-validering § 10.5 p. 7).
  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  await ensureModelCatalog();
  const model = rawModel ? resolveModelId(rawModel) : undefined;
  if (rawModel && !model) return jsonError('Okänd modell.', 400);

  // Dokumentet i dokumentpanelen (§ 64) — bara formatet prövas här; att det
  // hör till tråden avgörs i turen (collectChatDocuments).
  const openDocumentId =
    typeof body.openDocumentId === 'string' && /^[a-z0-9]{15}$/.test(body.openDocumentId)
      ? body.openDocumentId
      : undefined;

  // Utskicket/enkäten som är öppen bredvid chatten (§ 65) — bara sort + id i
  // rätt form; tenant och behörighet prövas av verktygen när de läser posten.
  const openWorkItem = parseChatWorkItem(body.openWorkItem) ?? undefined;

  const attachments = Array.isArray(body.attachments)
    ? (body.attachments as ChatAttachment[])
    : undefined;

  // Turens id (slumpat av klienten) gör den stoppbar via /api/chat/stop.
  const turnId = isValidTurnId(body.turnId) ? body.turnId : null;

  const pb = await getServerPb();

  // Utan threadId skapas tråden HÄR (inte via createThreadAction). Det gör
  // hela skickavägen fetch-baserad: server action-id:n byts vid varje deploy
  // (en stale flik får då UnrecognizedActionError), men en route handler
  // påverkas inte — chatten fortsätter fungera i flikar som laddades före
  // deployen. Klienten får det nya id:t som första NDJSON-event.
  let thread: ChatThread;
  if (threadId) {
    const loaded = await loadOwnedThread(pb, threadId, user);
    if (!loaded) return jsonError('Tråden hittades inte.', 404);
    thread = loaded;
  } else {
    try {
      thread = await createOwnedThread(pb, user, agentId || undefined);
    } catch (err) {
      // 4xx (inte 5xx) så klienten visar felet direkt i stället för att
      // försöka server-action-fallbacken, som skulle fallera likadant.
      return jsonError(friendlyThreadError(err, 'Kunde inte skapa tråd.'), 400);
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
        } catch {
          /* klienten kopplade ifrån — turen körs ändå färdigt och sparas */
        }
      };
      const abort = turnId ? registerTurn(turnId, user.id) : null;
      try {
        // Skickas alltid först så klienten känner till tråden (särskilt när
        // den skapades ovan) även om själva turen skulle fela.
        send({ type: 'thread', threadId: thread.id });
        const result = await executeThreadTurn(pb, user, thread, text, {
          attachments,
          model,
          openDocumentId,
          openWorkItem,
          signal: abort?.signal,
          onStep: (step) => send({ type: 'step', ...step }),
          // Publik metadata (titel + URL) för källorna som sökts fram hittills.
          onSources: (sources) => send({ type: 'sources', sources }),
          onToken: (delta) => send({ type: 'token', delta }),
          // Resonemanget och statusraderna visas bara medan turen körs —
          // de sparas inte.
          onThinking: (delta) => send({ type: 'thinking', delta }),
          onStatus: (text) => send({ type: 'status', text })
        });
        if (result.error) send({ type: 'error', error: result.error });
        else send({ type: 'final', messages: result.messages, warning: result.warning });
      } catch (err) {
        console.error('[chat-stream] turn threw', {
          tenant: user.tenant,
          error: err instanceof Error ? err.message : err
        });
        send({ type: 'error', error: 'Kunde inte hämta svar just nu — försök igen.' });
      } finally {
        if (turnId) releaseTurn(turnId);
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
      'Cache-Control': 'no-cache, no-transform',
      // Hindra nginx/proxy från att buffra strömmen (annars syns inga steg
      // förrän hela svaret är klart).
      'X-Accel-Buffering': 'no'
    }
  });
}
