import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { CrumbLabels } from '@/components/proto/CrumbLabels';
import { loadOwnedMeeting } from '@/lib/meetings/access';
import { loadMyMeetingDetail } from '@/lib/meetings/archive.server';
import { MeetingTranscriptDetails } from '@/components/meeting/MeetingTranscriptView';
import { formatMeetingDuration } from '@platform/shared';
import { DeleteMeetingButton } from './DeleteMeetingButton';

export const dynamic = 'force-dynamic';

/**
 * Ett sparat möte (CLAUDE.md § 34.6): protokollet, deltagarna och
 * transkriptet hopfällt. Ägaren verifieras i `loadOwnedMeeting` (owner +
 * tenant i koden, ovanpå ägaren-bara RLS). Transkriptet läses ur
 * anteckningen/filen där det sparades — det lagras inte två gånger.
 */
export default async function MeetingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'mina_moten', user.enabledModules)) redirect('/hem');
  const { id } = await params;
  const pb = await getServerPb();
  const row = await loadOwnedMeeting(pb, id, user);
  if (!row || row.status !== 'saved') notFound();
  const m = await loadMyMeetingDetail(pb, row, user);

  const date = new Date(m.date);
  const dateLabel = Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('sv-SE', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Stockholm'
      });
  const duration = formatMeetingDuration(m.durationSeconds);
  const heading = m.title || m.subject;

  return (
    <PageShell
      title={heading}
      meta={<span className="text-sm text-foreground-muted">{m.kindLabel}</span>}
      actions={
        <>
          {m.noteId && m.startupId ? (
            <Link
              href={`/startups/${m.startupId}#notes`}
              className="rounded-full border border-default px-3 py-1.5 text-sm font-medium text-foreground-muted transition hover:border-strong hover:text-foreground"
            >
              Öppna på bolagskortet
            </Link>
          ) : null}
          {m.fileId ? (
            <a
              href={`/api/files/${encodeURIComponent(m.fileId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full border border-default px-3 py-1.5 text-sm font-medium text-foreground-muted transition hover:border-strong hover:text-foreground"
            >
              Öppna filen
            </a>
          ) : null}
          <DeleteMeetingButton meetingId={m.id} />
        </>
      }
    >
      <CrumbLabels labels={{ [`/mina-moten/${m.id}`]: heading }} />
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        <dl className="grid gap-x-6 gap-y-2 rounded-2xl border border-default bg-surface p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-foreground-subtle">{m.kind === 'startup' ? 'Bolag' : 'Med'}</dt>
            <dd className="text-foreground">
              {m.kind === 'startup' && m.startupId ? (
                <Link href={`/startups/${m.startupId}`} className="text-link underline">
                  {m.subject}
                </Link>
              ) : (
                m.subject
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-subtle">När</dt>
            <dd className="text-foreground">
              {dateLabel}
              {duration ? ` · ${duration}` : ''}
            </dd>
          </div>
          {m.participants.length > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-xs text-foreground-subtle">Deltagare</dt>
              <dd className="text-foreground">{m.participants.join(', ')}</dd>
            </div>
          ) : null}
        </dl>

        <section className="flex flex-col gap-2">
          <h2 className="font-heading text-base font-semibold text-foreground">Protokoll</h2>
          {m.protocol.trim() ? (
            <div className="whitespace-pre-wrap rounded-2xl border border-default bg-surface p-4 text-sm leading-relaxed text-foreground-muted">
              {m.protocol}
            </div>
          ) : (
            <p className="text-sm text-foreground-subtle">Inget protokoll sparades för mötet.</p>
          )}
          <p className="text-xs text-foreground-subtle">Genererat av AI – verifiera innan delning.</p>
        </section>

        {m.transcript ? (
          <MeetingTranscriptDetails transcript={m.transcript} />
        ) : m.sourceMissing ? (
          <p className="rounded-xl bg-movexum-pastell-orange px-3 py-2 text-sm text-movexum-morkorange">
            Anteckningen eller filen med transkriptet finns inte längre — bara sammanfattningen är kvar här.
          </p>
        ) : (
          <p className="text-sm text-foreground-subtle">Transkriptet sparades inte med mötet.</p>
        )}
      </div>
    </PageShell>
  );
}
