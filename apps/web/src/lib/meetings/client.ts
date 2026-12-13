import { describeMeetingRequestFailure } from '@platform/shared';

/**
 * Mötespanelens anrop till servern (CLAUDE.md § 34.7). Körs i webbläsaren.
 *
 * Kastar aldrig: ett svar utan `error` lyckades, annars står orsaken i
 * `error`. Panelen har ett möte på en halvtimme eller mer i handen — ett
 * kastat fel som ingen fångar lämnar den i "Avslutar…" eller "Sparar…" för
 * gott. Varje anrop har en tidsgräns av samma skäl.
 */

export type MeetingOp =
  | 'startups'
  | 'people'
  | 'prefill'
  | 'start'
  | 'end'
  | 'get'
  | 'protocol'
  | 'turns'
  | 'save'
  | 'discard';

export interface MeetingApiOptions {
  /** Tidsgräns i millisekunder (standard 45 s). */
  timeoutMs?: number;
  /** Avbryter anropet utifrån (t.ex. när panelen stängs). */
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 45_000;

export async function meetingApi<T extends object>(
  op: MeetingOp,
  body: Record<string, unknown> = {},
  options: MeetingApiOptions = {}
): Promise<T & { error?: string }> {
  const failed = (error: string) => ({ error }) as T & { error?: string };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort);

  try {
    const res = await fetch(`/api/chat/meeting/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok) {
      return failed(
        data && typeof data.error === 'string' && data.error && res.status !== 401
          ? data.error
          : describeMeetingRequestFailure('http', res.status)
      );
    }
    return data ?? failed(describeMeetingRequestFailure('http', res.status));
  } catch {
    if (options.signal?.aborted) return failed('Avbrutet.');
    return failed(describeMeetingRequestFailure(timedOut ? 'timeout' : 'network'));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** Ett anrop till, med kort paus emellan — för steg som inte får tappas. */
export async function meetingApiWithRetry<T extends object>(
  op: MeetingOp,
  body: Record<string, unknown> = {},
  options: MeetingApiOptions & { attempts?: number } = {}
): Promise<T & { error?: string }> {
  const attempts = Math.max(1, options.attempts ?? 3);
  let last = await meetingApi<T>(op, body, options);
  for (let i = 1; i < attempts && last.error; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1500 * i));
    last = await meetingApi<T>(op, body, options);
  }
  return last;
}
