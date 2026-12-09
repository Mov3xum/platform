'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@/components/proto/Icon';
import {
  CHAT_FEEDBACK_REASON_MAX,
  type ChatFeedbackRating,
  type ChatFeedbackState
} from '@platform/shared';

// Tumme upp / tumme ned under ett svar i chatten (CLAUDE.md § 9.10).
// Betyget sparas direkt vid klick; ett klick på samma tumme tar bort det.
// Tumme ned öppnar ett frivilligt kommentarsfält. Bara betyget, kommentaren,
// modellen och vald agent sparas — aldrig samtalet.

export type RateMessage = (
  rating: ChatFeedbackRating | 'clear',
  reason?: string
) => Promise<string | null>;

const THUMB_BASE =
  'inline-flex h-7 w-7 items-center justify-center rounded-lg transition ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila ' +
  'dark:focus-visible:ring-movexum-morklila disabled:cursor-default disabled:opacity-60';
const THUMB_IDLE = 'text-foreground-subtle hover:bg-canvas-muted hover:text-foreground';
const THUMB_UP_ON =
  'bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/60 dark:text-movexum-pastell-gron';
const THUMB_DOWN_ON =
  'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/60 dark:text-movexum-pastell-orange';

export default function MessageFeedback({
  state,
  onRate,
  trailing
}: {
  /** Sparat betyg för svaret (saknas = inget betyg). */
  state?: ChatFeedbackState;
  /** Sparar betyget. Returnerar ett felmeddelande, eller null när det gick. */
  onRate: RateMessage;
  /** Visas på samma rad efter tummarna (modellen som svarade). */
  trailing?: ReactNode;
}) {
  const rating = state?.rating ?? null;
  const savedReason = state?.reason ?? '';
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commentOpen, setCommentOpen] = useState(false);
  const [draft, setDraft] = useState(savedReason);
  const [thanks, setThanks] = useState(false);

  // Sparad kommentar ändrad utifrån (tråden lästes om) → följ med.
  useEffect(() => {
    setDraft(savedReason);
  }, [savedReason]);

  async function send(next: ChatFeedbackRating | 'clear', reason?: string): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setError(null);
    const failure = await onRate(next, reason);
    setPending(false);
    if (failure) {
      setError(failure);
      return false;
    }
    return true;
  }

  async function clickThumb(dir: ChatFeedbackRating) {
    setThanks(false);
    if (rating === dir) {
      // Samma tumme igen = ta bort betyget.
      if (await send('clear')) {
        setCommentOpen(false);
        setDraft('');
      }
      return;
    }
    if (await send(dir, '')) {
      setDraft('');
      setCommentOpen(dir === 'down');
      setThanks(dir === 'up');
    }
  }

  async function saveComment() {
    if (await send('down', draft)) {
      setCommentOpen(false);
      setThanks(true);
    }
  }

  return (
    <div className="mt-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="-ml-1.5 flex items-center gap-0.5" role="group" aria-label="Betygsätt svaret">
          <button
            type="button"
            title={rating === 'up' ? 'Ta bort betyget' : 'Bra svar'}
            aria-label="Bra svar"
            aria-pressed={rating === 'up'}
            disabled={pending}
            onClick={() => void clickThumb('up')}
            className={`${THUMB_BASE} ${rating === 'up' ? THUMB_UP_ON : THUMB_IDLE}`}
          >
            <Icon name="thumb-up" size={14} />
          </button>
          <button
            type="button"
            title={rating === 'down' ? 'Ta bort betyget' : 'Dåligt svar'}
            aria-label="Dåligt svar"
            aria-pressed={rating === 'down'}
            disabled={pending}
            onClick={() => void clickThumb('down')}
            className={`${THUMB_BASE} ${rating === 'down' ? THUMB_DOWN_ON : THUMB_IDLE}`}
          >
            <Icon name="thumb-down" size={14} />
          </button>
        </div>
        {trailing}
        {thanks && rating && !commentOpen && (
          <span className="text-[11px] text-foreground-subtle" role="status">
            Tack för din feedback
          </span>
        )}
        {rating === 'down' && !commentOpen && (
          <button
            type="button"
            onClick={() => {
              setThanks(false);
              setCommentOpen(true);
            }}
            className="text-[11px] text-foreground-subtle underline underline-offset-2 transition hover:text-foreground"
          >
            {savedReason ? 'Ändra kommentar' : 'Lägg till kommentar'}
          </button>
        )}
      </div>

      {rating === 'down' && commentOpen && (
        <div className="mt-2 max-w-[640px]">
          <label className="block">
            <span className="sr-only">Vad blev fel?</span>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={CHAT_FEEDBACK_REASON_MAX}
              rows={2}
              autoFocus
              placeholder="Vad blev fel? (valfritt)"
              className="w-full rounded-xl border border-default bg-surface px-3 py-2 text-[13px] text-foreground placeholder:text-foreground-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
            />
          </label>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              disabled={pending}
              onClick={() => void saveComment()}
              className="rounded-full bg-brand px-3 py-1 text-[12px] font-medium text-brand-foreground transition hover:bg-brand-hover disabled:opacity-60"
            >
              Skicka kommentar
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setDraft(savedReason);
                setCommentOpen(false);
              }}
              className="text-[12px] text-foreground-subtle transition hover:text-foreground"
            >
              Stäng
            </button>
            <span className="text-[11px] text-foreground-subtle">
              Samtalet delas inte — bara tummen och din kommentar. Skriv inga personuppgifter.
            </span>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-1 text-[12px] text-movexum-morkorange dark:text-movexum-pastell-orange" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
