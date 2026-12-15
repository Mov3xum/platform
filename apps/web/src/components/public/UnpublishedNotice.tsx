import Link from 'next/link';
import type { UnpublishedNotice as Notice } from '@/lib/unpublished-preview.server';

/**
 * Visas BARA för inloggad personal i samma tenant som öppnar den publika
 * länken till en enkät/modul som inte är publicerad (§ 47.6). Anonyma
 * besökare får fortfarande "finns inte".
 */
export function UnpublishedNotice({ notice }: { notice: Notice }) {
  return (
    <main className="min-h-dvh bg-canvas-subtle text-foreground flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-xl border border-default bg-surface p-7 shadow-sm shadow-movexum-svart/5">
        <p className="text-[12px] font-semibold uppercase tracking-wide text-foreground-subtle">
          {notice.kind === 'survey' ? 'Enkät' : 'Startupkompassen'} · bara du ser det här
        </p>
        <h1 className="mt-2 text-xl font-semibold">{notice.name}</h1>
        <p className="mt-3 text-[15px] text-foreground-muted">{notice.reason}</p>
        <p className="mt-2 text-[13px] text-foreground-subtle">
          Den som inte är inloggad hos Movexum ser i stället att sidan inte finns.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link
            href={notice.editHref}
            className="rounded-md bg-brand px-4 py-2 text-[14px] font-semibold text-brand-foreground hover:bg-brand-hover"
          >
            {notice.kind === 'survey' ? 'Öppna byggaren' : 'Öppna modul-admin'}
          </Link>
          {notice.previewHref ? (
            <Link
              href={notice.previewHref}
              className="rounded-md border border-strong px-4 py-2 text-[14px] font-semibold text-foreground hover:bg-canvas-muted"
            >
              Förhandsgranska
            </Link>
          ) : null}
        </div>
      </div>
    </main>
  );
}
