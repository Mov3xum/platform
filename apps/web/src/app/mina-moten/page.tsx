import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { listMyMeetings, type MyMeetingCard } from '@/lib/meetings/archive.server';
import { formatMeetingDuration, isMeetingKind, MEETING_KIND_LABELS, MEETING_KINDS } from '@platform/shared';

export const dynamic = 'force-dynamic';

/**
 * Mina möten (CLAUDE.md § 34.6) — coachens egna inspelade möten som små kort:
 * sammanfattning, beslut och åtgärder, med protokoll och transkript ett klick
 * bort. Läser med användarens token (ägaren-bara); ingen ny dataväg.
 */

const KIND_TONE: Record<string, string> = {
  startup: 'bg-movexum-pastell-bla text-movexum-djupbla dark:bg-movexum-djupbla/40 dark:text-movexum-pastell-bla',
  internal: 'bg-movexum-pastell-lila text-movexum-morklila dark:bg-movexum-morklila/40 dark:text-movexum-pastell-lila',
  external: 'bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/40 dark:text-movexum-pastell-gron'
};

function monthLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Okänt datum';
  const label = d.toLocaleDateString('sv-SE', { month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Stockholm' });
}

function matches(card: MyMeetingCard, q: string): boolean {
  if (!q) return true;
  const hay = [card.title, card.subject, card.summary, card.participants.join(' ')].join(' ').toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export default async function MinaMotenPage({
  searchParams
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'mina_moten', user.enabledModules)) redirect('/hem');
  const sp = (await searchParams) ?? {};
  const typ = typeof sp.typ === 'string' && isMeetingKind(sp.typ) ? sp.typ : '';
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 100) : '';

  const pb = await getServerPb();
  const { cards, unsavedCount, notices } = await listMyMeetings(pb, user);
  const filtered = cards.filter((c) => (!typ || c.kind === typ) && matches(c, q));

  const groups: Array<{ label: string; cards: MyMeetingCard[] }> = [];
  for (const card of filtered) {
    const label = monthLabel(card.date);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.cards.push(card);
    else groups.push({ label, cards: [card] });
  }

  const href = (next: { typ?: string; q?: string }) => {
    const params = new URLSearchParams();
    const t = next.typ ?? typ;
    const query = next.q ?? q;
    if (t) params.set('typ', t);
    if (query) params.set('q', query);
    const s = params.toString();
    return s ? `/mina-moten?${s}` : '/mina-moten';
  };

  return (
    <PageShell
      title="Mina möten"
      meta={<span className="text-sm text-foreground-muted">{cards.length} sparade</span>}
      actions={
        <Link
          href="/chatt"
          className="inline-flex items-center gap-2 rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground transition hover:bg-brand-hover"
        >
          Spela in ett möte
        </Link>
      }
    >
      <div className="flex flex-col gap-5">
        {notices.map((n) => (
          <p key={n} className="rounded-xl bg-movexum-pastell-orange px-3 py-2 text-sm text-movexum-morkorange">
            {n}
          </p>
        ))}
        {unsavedCount > 0 && (
          <p className="rounded-xl bg-movexum-pastell-gul px-3 py-2 text-sm text-movexum-morkgul">
            {unsavedCount === 1 ? 'Ett möte' : `${unsavedCount} möten`} är inspelade men inte sparade.{' '}
            <Link href="/chatt" className="font-medium underline">
              Granska i chatten
            </Link>{' '}
            — osparade möten raderas efter 7 dagar.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={href({ typ: '' })}
            className={`rounded-full border px-3 py-1 text-sm transition ${
              !typ ? 'border-brand bg-brand text-brand-foreground' : 'border-default text-foreground-muted hover:border-strong'
            }`}
          >
            Alla
          </Link>
          {MEETING_KINDS.map((k) => (
            <Link
              key={k}
              href={href({ typ: k })}
              className={`rounded-full border px-3 py-1 text-sm transition ${
                typ === k ? 'border-brand bg-brand text-brand-foreground' : 'border-default text-foreground-muted hover:border-strong'
              }`}
            >
              {MEETING_KIND_LABELS[k]}
            </Link>
          ))}
          <form action="/mina-moten" className="ml-auto flex items-center gap-2">
            {typ ? <input type="hidden" name="typ" value={typ} /> : null}
            <input
              type="search"
              name="q"
              defaultValue={q}
              placeholder="Sök i titel, bolag, sammanfattning"
              aria-label="Sök bland möten"
              className="w-64 rounded-full border border-default bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-foreground-subtle focus:border-strong focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
            />
          </form>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-default p-8 text-center text-sm text-foreground-muted">
            {cards.length === 0
              ? 'Inga sparade möten än. Starta ett möte i chatten (🎙 Möte) — när du sparat protokollet hamnar det här.'
              : 'Inga möten matchar filtret.'}
          </div>
        ) : (
          groups.map((g) => (
            <section key={g.label} className="flex flex-col gap-3">
              <h2 className="font-heading text-sm font-semibold text-foreground-subtle">{g.label}</h2>
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {g.cards.map((c) => (
                  <li key={c.key}>
                    <MeetingCard card={c} />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}

        <p className="text-xs text-foreground-subtle">
          Sammanfattningarna är AI-genererade protokoll som du granskat — verifiera innan delning. Bara du ser dina
          möten här.
        </p>
      </div>
    </PageShell>
  );
}

function MeetingCard({ card }: { card: MyMeetingCard }) {
  const duration = formatMeetingDuration(card.durationSeconds);
  const external = card.source === 'file';
  return (
    <Link
      href={card.href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      className="flex h-full flex-col gap-2 rounded-2xl border border-default bg-surface p-4 shadow-movexum-svart/5 transition hover:border-strong hover:shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className={`rounded-full px-2 py-0.5 font-medium ${KIND_TONE[card.kind] ?? KIND_TONE.startup}`}>
          {card.kindLabel}
        </span>
        <span className="mx-tnum text-foreground-subtle">{dayLabel(card.date)}</span>
      </div>
      <div>
        <h3 className="font-heading text-[15px] font-semibold leading-snug text-foreground">
          {card.title || card.subject}
        </h3>
        {card.title ? <p className="text-xs text-foreground-muted">{card.subject}</p> : null}
      </div>
      {card.summary ? (
        <p className="line-clamp-4 text-sm leading-relaxed text-foreground-muted">{card.summary}</p>
      ) : (
        <p className="text-sm italic text-foreground-subtle">Ingen sammanfattning sparad.</p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-foreground-subtle">
        {duration ? <span>{duration}</span> : null}
        {card.participants.length > 0 ? (
          <span>
            {card.participants.length} deltagare
          </span>
        ) : null}
        {card.decisions > 0 ? <span>{card.decisions} beslut</span> : null}
        {card.actions > 0 ? <span>{card.actions} åtgärder</span> : null}
        {card.source !== 'archive' ? <span className="ml-auto">Tidigare sparat</span> : null}
      </div>
    </Link>
  );
}
