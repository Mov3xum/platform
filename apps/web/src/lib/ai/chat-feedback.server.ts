import 'server-only';
import type PocketBase from 'pocketbase';
import {
  chatFeedbackByMessage,
  cleanChatFeedbackReason,
  findRatableMessage,
  type ChatFeedback,
  type ChatFeedbackRating,
  type ChatFeedbackState
} from '@platform/shared';
import { loadOwnedThread } from '@/lib/ai/thread-turn';
import { writeWithFallback } from '@/lib/core/write/helpers';
import { pbFieldCodes, pbStatus } from '@/lib/pb-error';

/**
 * Tumme upp / tumme ned på svar i chatten (CLAUDE.md § 9.10).
 *
 * ENDA läs- och skrivvägen för `chat_feedback`. Tråden är strikt ägaren-bara,
 * så bara ägaren kan betygsätta — och raden bär aldrig frågan eller svaret,
 * bara betyget, en frivillig kommentar, modellen som svarade och vald agent.
 *
 * Rollen (Movexum-personal) prövas av anroparen. Här prövas ägarskapet:
 * tråden läses med `loadOwnedThread` (ägare + tenant i koden), svaret måste
 * finnas i tråden, och `tenant`/`user` sätts alltid från den inloggade.
 */

const COLLECTION = 'chat_feedback';
const ID_RE = /^[a-z0-9]{15}$/;

export const CHAT_FEEDBACK_SCHEMA_HINT =
  'Feedback kan inte sparas än: kollektionen chat_feedback saknas i databasen. Be en administratör köra "Sync PocketBase" (migration 1700000234).';

type FeedbackUser = { id: string; tenant: string };

export type SaveChatFeedbackResult =
  | { ok: true; state: ChatFeedbackState | null }
  | { ok: false; status: number; error: string };

function existingFilter(pb: PocketBase, user: FeedbackUser, threadId: string, messageAt: string): string {
  return pb.filter('thread = {:t} && user = {:u} && message_at = {:m}', {
    t: threadId,
    u: user.id,
    m: messageAt
  });
}

/**
 * Den inloggades betyg i en tråd, per svar. Fail-soft: saknas kollektionen
 * (migrationen inte körd) visas tråden ändå, utan ifyllda betyg.
 */
export async function loadThreadFeedback(
  pb: PocketBase,
  user: FeedbackUser,
  threadId: string
): Promise<Record<string, ChatFeedbackState>> {
  if (!ID_RE.test(threadId)) return {};
  try {
    const res = await pb.collection(COLLECTION).getList<ChatFeedback>(1, 300, {
      filter: pb.filter('thread = {:t} && user = {:u}', { t: threadId, u: user.id }),
      fields: 'message_at,rating,reason'
    });
    return chatFeedbackByMessage(res.items);
  } catch (err) {
    const status = pbStatus(err);
    if (status !== 404) console.warn('[chat-feedback] load failed', { status });
    return {};
  }
}

/**
 * Sätter, ändrar eller rensar (`clear`) betyget på ett svar. Idempotent:
 * en rad per (användare, tråd, svar).
 */
export async function saveChatFeedback(
  pb: PocketBase,
  user: FeedbackUser,
  input: { threadId: string; messageAt: string; rating: ChatFeedbackRating | 'clear'; reason?: unknown }
): Promise<SaveChatFeedbackResult> {
  const thread = await loadOwnedThread(pb, input.threadId, user);
  if (!thread) return { ok: false, status: 404, error: 'Tråden hittades inte.' };

  const message = findRatableMessage(thread.messages, input.messageAt);
  if (!message) {
    return { ok: false, status: 404, error: 'Svaret finns inte kvar i tråden och kan inte betygsättas.' };
  }

  let existingId: string | undefined;
  try {
    const found = await pb.collection(COLLECTION).getList<ChatFeedback>(1, 1, {
      filter: existingFilter(pb, user, thread.id, input.messageAt),
      fields: 'id'
    });
    existingId = found.items[0]?.id;
  } catch (err) {
    if (pbStatus(err) === 404) return { ok: false, status: 503, error: CHAT_FEEDBACK_SCHEMA_HINT };
    console.error('[chat-feedback] lookup failed', { status: pbStatus(err) });
    return { ok: false, status: 502, error: 'Kunde inte spara feedbacken. Försök igen.' };
  }

  try {
    if (input.rating === 'clear') {
      if (existingId) {
        const id = existingId;
        await writeWithFallback(pb, (client) => client.collection(COLLECTION).delete(id), {
          fallbackOn404: true
        });
      }
      return { ok: true, state: null };
    }

    const rating = input.rating;
    const reason = cleanChatFeedbackReason(input.reason);
    const patch = { rating, reason };

    if (existingId) {
      const id = existingId;
      await writeWithFallback(pb, (client) => client.collection(COLLECTION).update(id, patch), {
        fallbackOn404: true
      });
    } else {
      const data = {
        tenant: user.tenant,
        user: user.id,
        thread: thread.id,
        message_at: input.messageAt,
        ...patch,
        model: typeof message.model === 'string' ? message.model.slice(0, 120) : '',
        agent: thread.agent && ID_RE.test(thread.agent) ? thread.agent : ''
      };
      try {
        await writeWithFallback(pb, (client) => client.collection(COLLECTION).create(data));
      } catch (err) {
        // Två klick samtidigt: den andra skrivningen krockar med det unika
        // indexet — uppdatera då raden som den första skapade.
        const again = await pb
          .collection(COLLECTION)
          .getList<ChatFeedback>(1, 1, {
            filter: existingFilter(pb, user, thread.id, input.messageAt),
            fields: 'id'
          })
          .catch(() => null);
        const id = again?.items[0]?.id;
        if (!id) throw err;
        await writeWithFallback(pb, (client) => client.collection(COLLECTION).update(id, patch), {
          fallbackOn404: true
        });
      }
    }
    return { ok: true, state: { rating, reason: reason || undefined } };
  } catch (err) {
    // Status och fältnycklar — aldrig kommentaren.
    console.error('[chat-feedback] save failed', {
      status: pbStatus(err),
      fields: Object.keys(pbFieldCodes(err))
    });
    return { ok: false, status: 502, error: 'Kunde inte spara feedbacken. Försök igen.' };
  }
}
