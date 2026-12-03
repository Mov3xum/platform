import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Offline — Movexum' };

/**
 * Offline-fallback som service workern (public/sw.js) förcachar och visar
 * när en navigering inte når servern. Ren, statisk sida utan data — och
 * utan logotyp: logotypen är en bild som hämtas från servern (§ 66), och den
 * går inte att hämta utan nät.
 */
export default function OfflinePage() {
  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center gap-5 px-6 text-center">
      <h1 className="text-xl font-semibold text-foreground">Du är offline</h1>
      <p className="max-w-sm text-sm text-foreground-muted">
        Movexum behöver en internetanslutning för att visa bolagsdata och chatten.
        Sidan laddas om automatiskt när du är uppkopplad igen.
      </p>
      <a
        href="/hem"
        className="inline-flex min-h-11 items-center justify-center rounded-full bg-brand px-5 text-sm font-medium text-brand-foreground transition hover:bg-brand-hover"
      >
        Försök igen
      </a>
    </main>
  );
}
