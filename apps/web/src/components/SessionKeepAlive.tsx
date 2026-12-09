'use client';

import { useEffect } from 'react';

/** Minsta tid mellan två anrop från samma flik. */
const MIN_GAP_MS = 60_000;
/** Hur ofta en synlig flik hör av sig. */
const INTERVAL_MS = 5 * 60_000;

/**
 * Håller den inloggades session vid liv (CLAUDE.md § 68).
 *
 * Anropar `/api/auth/refresh` när appen öppnas, när fliken blir synlig igen,
 * när nätet kommer tillbaka och var femte minut medan fliken syns. Servern
 * avgör om tokenen ska förnyas eller aktivitetsstämpeln skrivas om — de
 * flesta anrop gör ingenting.
 *
 * Komponenten loggar aldrig ut någon och navigerar aldrig. Ett misslyckat
 * anrop ignoreras och nästa försöker igen. Svarar servern att sessionen inte
 * gäller (401) frågar fliken mer sällan, men slutar inte: loggar användaren
 * in igen i en annan flik ska den här fliken fortsätta hålla sessionen vid
 * liv. En dold flik frågar inte, så en icke ihågkommen session i en
 * bortglömd flik hålls inte vid liv.
 */
export function SessionKeepAlive() {
  useEffect(() => {
    let lastPing = 0;
    let minGap = MIN_GAP_MS;
    let stopped = false;
    let inFlight = false;

    async function ping() {
      if (stopped || inFlight) return;
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastPing < minGap) return;
      lastPing = now;
      inFlight = true;
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store'
        });
        // Ingen giltig session just nu: fråga igen, men bara var femte minut.
        minGap = res.status === 401 ? INTERVAL_MS : MIN_GAP_MS;
      } catch {
        // Offline eller avbrutet — försök igen vid nästa tillfälle.
        lastPing = 0;
      } finally {
        inFlight = false;
      }
    }

    void ping();
    const timer = window.setInterval(() => void ping(), INTERVAL_MS);
    const onVisible = () => void ping();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  return null;
}
