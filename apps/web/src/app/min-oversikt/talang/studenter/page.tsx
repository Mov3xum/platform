import Link from 'next/link';
import { PageShell } from '@/components/PageShell';
import { STUDENT_LEVEL_LABELS, TALENT_NEED_KIND_LABELS, isTalentNeedKind, mostUsedTags, normalizeCompetenceTagSlug, scoreTalentPair } from '@platform/shared';
import { listInterestsForStartup, listNeeds, listSearchableStudentsForStartup } from '@/lib/talent/data';
import { ProposeToNeedPicker } from '@/components/talent/ProposeToNeedPicker';
import { Notice, TagChips, btnGhost, fmtDate, inputClass } from '@/components/talent/ui';
import { requireMemberStartup } from '../_shared';

export const dynamic = 'force-dynamic';

const PATH = '/min-oversikt/talang/studenter';

/**
 * Studenttorget — sökbara studenter, ANONYMT, för bolaget (§ 54, § 54.6).
 * Filter på vad studenten söker, hashtag och fritext; kan rankas mot ett av
 * bolagets publicerade behov. Namn/kontakt först när studenten tackat ja.
 */
export default async function MemberStudentsPage({ searchParams }: { searchParams: Promise<{ typ?: string; behov?: string; tagg?: string; q?: string }> }) {
  const { user, pb, startupId, startupName } = await requireMemberStartup();
  const { typ, behov, tagg, q: rawQ } = await searchParams;
  const [students, needs, interests] = await Promise.all([
    listSearchableStudentsForStartup(user.tenant),
    listNeeds(pb, user.tenant, { startup: startupId, statuses: ['published'] }),
    listInterestsForStartup(user.tenant, startupId)
  ]);
  const takenByStudent = new Map<string, Set<string>>();
  for (const { interest } of interests.items) {
    const set = takenByStudent.get(interest.student) ?? new Set<string>();
    set.add(interest.need);
    takenByStudent.set(interest.student, set);
  }
  const kind = isTalentNeedKind(typ) ? typ : null;
  const focusNeed = behov ? needs.items.find((n) => n.id === behov) ?? null : null;
  const tag = normalizeCompetenceTagSlug(tagg);
  const q = (rawQ ?? '').trim().toLowerCase().slice(0, 80);
  const topTags = mostUsedTags(students.items.map((s) => s.tags.map((t) => t.tag)), 14);
  // Länkar som behåller övriga filter.
  const href = (patch: Record<string, string | null>) => {
    const next: Record<string, string | null> = { typ: kind, behov: focusNeed?.id ?? null, tagg: tag || null, q: q || null, ...patch };
    const qs = Object.entries(next)
      .filter((e): e is [string, string] => Boolean(e[1]))
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    return qs ? `${PATH}?${qs}` : PATH;
  };
  let shown = kind ? students.items.filter((s) => s.seeking.includes(kind)) : students.items;
  if (tag) shown = shown.filter((s) => s.tags.some((t) => t.tag === tag));
  if (q) {
    shown = shown.filter((s) =>
      [s.headline, s.program, s.university, s.location, s.summary, ...s.tags.map((t) => t.tag)].some((v) => (v ?? '').toLowerCase().includes(q))
    );
  }
  const filtered = Boolean(kind || tag || q);
  const scored = focusNeed ? shown.map((s) => ({ s, m: scoreTalentPair(focusNeed, s) })).sort((a, b) => b.m.score - a.m.score) : shown.map((s) => ({ s, m: null }));
  shown = scored.map((x) => x.s);
  const needOptions = needs.items.map((n) => ({ id: n.id, title: n.title }));

  return (
    <PageShell title="Studenttorget" meta={<span className="text-sm text-foreground-subtle">{startupName}</span>}>
      <div className="space-y-4">
        <p className="text-sm text-foreground-muted">
          Här visar studenterna upp sig för bolagen i inkubatorn — <span className="mx-tnum">{students.items.length}</span> profiler just nu. Ni ser dem{' '}
          <strong>anonymt</strong>: utbildning, hashtags, vad de söker och när de kan börja. Föreslå ett av era publicerade behov så får studenten ett mejl och avgör själv;
          då först ser ni namn och kontaktuppgifter.
        </p>
        <form method="get" action={PATH} className="flex flex-wrap items-center gap-2">
          {kind ? <input type="hidden" name="typ" value={kind} /> : null}
          {focusNeed ? <input type="hidden" name="behov" value={focusNeed.id} /> : null}
          {tag ? <input type="hidden" name="tagg" value={tag} /> : null}
          <input name="q" defaultValue={q} placeholder="Sök på utbildning, ort eller nyckelord" aria-label="Sök bland studenterna" className={`${inputClass} max-w-sm`} />
          <button type="submit" className={btnGhost}>
            Sök
          </button>
          {filtered ? (
            <Link href={focusNeed ? `${PATH}?behov=${focusNeed.id}` : PATH} className="text-xs text-link hover:underline">
              Rensa filter
            </Link>
          ) : null}
        </form>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link href={href({ typ: null })} className={`${btnGhost} ${!kind ? 'border-strong text-foreground' : ''}`}>
            Alla
          </Link>
          {(Object.keys(TALENT_NEED_KIND_LABELS) as Array<keyof typeof TALENT_NEED_KIND_LABELS>).map((k) => (
            <Link key={k} href={href({ typ: k })} className={`${btnGhost} ${kind === k ? 'border-strong text-foreground' : ''}`}>
              söker {TALENT_NEED_KIND_LABELS[k].toLowerCase()}
            </Link>
          ))}
          <span className="flex-1" />
          <Link href="/min-oversikt/talang" className={btnGhost}>
            Våra behov
          </Link>
        </div>
        {topTags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-foreground-subtle">Vanliga hashtags:</span>
            {topTags.map((t) => (
              <Link
                key={t}
                href={href({ tagg: tag === t ? null : t })}
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  tag === t ? 'bg-brand text-brand-foreground' : 'border border-default bg-canvas-subtle text-foreground-muted hover:bg-canvas-muted'
                }`}
              >
                #{t}
              </Link>
            ))}
          </div>
        ) : null}
        {needs.items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-foreground-subtle">Sortera efter hur väl de passar:</span>
            {needs.items.map((n) => (
              <Link key={n.id} href={href({ behov: focusNeed?.id === n.id ? null : n.id })} className={`${btnGhost} ${focusNeed?.id === n.id ? 'border-strong text-foreground' : ''}`}>
                {n.title}
              </Link>
            ))}
          </div>
        ) : (
          <p className="text-xs text-foreground-subtle">
            Ni har inget publicerat behov än.{' '}
            <Link href="/min-oversikt/talang/ny" className="text-link hover:underline">
              Lägg upp ett behov
            </Link>{' '}
            för att kunna föreslå det till en student.
          </p>
        )}
        {students.error ? <Notice kind="error">{students.error}</Notice> : null}
        {shown.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-default bg-canvas-subtle p-6 text-sm text-foreground-muted">{filtered ? 'Inga studenter matchar filtren.' : 'Inga studenter på torget just nu.'}</div>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {scored.map(({ s, m }) => (
              <li key={s.id} className="rounded-3xl border border-default bg-surface p-4 text-sm">
                <p className="font-heading font-semibold text-foreground">{s.headline || STUDENT_LEVEL_LABELS[s.level]}</p>
                <p className="text-xs text-foreground-muted">
                  {STUDENT_LEVEL_LABELS[s.level]}
                  {s.graduation_year ? ` · examen ${s.graduation_year}` : ''}
                  {s.available_from ? ` · från ${fmtDate(s.available_from)}` : ''}
                  {s.location ? ` · ${s.location}` : ''}
                  {s.remote_ok ? ' · distans ok' : ''}
                </p>
                <p className="mt-1 text-xs text-foreground-subtle">Söker: {s.seeking.map((k) => TALENT_NEED_KIND_LABELS[k]).join(', ')}</p>
                <div className="mt-2">
                  <TagChips tags={s.tags.map((t) => t.tag)} highlight={m ? new Set(m.matchedTags) : undefined} />
                </div>
                {m ? <p className="mt-1 text-xs text-foreground-subtle">{m.reasons.join(' · ')}</p> : null}
                {s.summary ? <p className="mt-2 line-clamp-4 whitespace-pre-wrap text-foreground-muted">{s.summary}</p> : null}
                <div className="mt-3">
                  <ProposeToNeedPicker studentId={s.id} needs={needOptions} taken={takenByStudent.get(s.id) ?? new Set()} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PageShell>
  );
}
