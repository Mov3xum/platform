'use client';

// CLAUDE.md § 29.7 — "Mina kompetenser" (/mina-kompetenser). Självservice:
// kompetenser som hashtags med nivå, utvecklingsintressen, titel och kort om
// mig. Formuläret postar JSON i dolda fält till `saveMyProfileAction`, som
// sanerar allt igen (klienten är aldrig gränsen) och härleder områdena.
//
// Uppställning: huvudkolumn = det man arbetar med (mina kompetenser per nivå,
// lägg till, vill utvecklas inom). Sidokolumn = hur profilen står sig
// (checklista), hur kollegor ser den, titel/om mig och belastningen med de
// pågående teamen. En spara-rad följer med i nederkant och säger när något
// är osparat.

import Link from 'next/link';
import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/proto';
import {
  COMPETENCE_IDS,
  COMPETENCE_LABELS,
  COMPETENCE_LEVELS,
  COMPETENCE_LEVEL_LABELS,
  DEVELOPMENT_INTERESTS_MAX,
  LOAD_LEVEL_LABELS,
  USER_COMPETENCE_TAGS_MAX,
  competenceProfileChecklist,
  competenceTagsByLevel,
  deriveCompetenceAreas,
  loadLevel,
  normalizeCompetenceTagSlug,
  teamCapacityLeft,
  topCompetenceTags,
  type CompetenceId,
  type CompetenceLevel,
  type CompetenceTagDef,
  type MyTeam,
  type TeamMemberLoad,
  type UserCompetenceTag
} from '@platform/shared';
import { saveMyProfileAction, type ProfileActionState } from '@/lib/actions/profile';

const LEVEL_HINT: Record<CompetenceLevel, string> = {
  expert: 'Du kan leda arbetet och lära andra.',
  strong: 'Du gör det självständigt.',
  contribute: 'Du kan bidra med stöd.'
};

const STATUS_OK = 'bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/40 dark:text-movexum-pastell-gron';
const STATUS_WARN = 'bg-movexum-pastell-gul text-movexum-morkgul dark:bg-movexum-morkgul/40 dark:text-movexum-pastell-gul';
const STATUS_ERR =
  'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange';

interface Snapshot {
  title: string;
  bio: string;
  tags: UserCompetenceTag[];
  interests: string[];
}

function snapshotKey(s: Snapshot): string {
  const tags = [...s.tags].sort((a, b) => a.tag.localeCompare(b.tag)).map((t) => `${t.tag}:${t.level}`);
  return JSON.stringify([s.title.trim(), s.bio.trim(), tags, [...s.interests].sort()]);
}

function SectionHead({ title, meta, children }: { title: string; meta?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-lg font-semibold text-foreground">{title}</h2>
        {meta && <span className="text-[12.5px] tabular-nums text-foreground-subtle">{meta}</span>}
      </div>
      {children && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-foreground-muted">{children}</p>}
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-default bg-surface p-5 shadow-sm shadow-movexum-svart/5">
      <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">{title}</h2>
      {children}
    </section>
  );
}

export function CompetenceWorkspace({
  name,
  initialTitle,
  initialBio,
  initialTags,
  initialDevelopmentInterests,
  vocabulary,
  load,
  teamCap,
  teams,
  teamsComplete,
  competenceUpdatedAt
}: {
  name: string;
  initialTitle: string;
  initialBio: string;
  initialTags: UserCompetenceTag[];
  initialDevelopmentInterests: string[];
  vocabulary: CompetenceTagDef[];
  load: TeamMemberLoad;
  teamCap: number;
  teams: MyTeam[];
  teamsComplete: boolean;
  competenceUpdatedAt: string | null;
}) {
  const [state, formAction, pending] = useActionState(saveMyProfileAction, {} as ProfileActionState);
  const [title, setTitle] = useState(initialTitle);
  const [bio, setBio] = useState(initialBio);
  const [tags, setTags] = useState<UserCompetenceTag[]>(initialTags);
  const [interests, setInterests] = useState<string[]>(initialDevelopmentInterests);
  const [query, setQuery] = useState('');
  const [areaFilter, setAreaFilter] = useState<CompetenceId | 'all'>('all');
  const [customTag, setCustomTag] = useState('');
  const [customArea, setCustomArea] = useState<CompetenceId>('annat');
  const [interestInput, setInterestInput] = useState('');
  const [savedAt, setSavedAt] = useState<string | null>(competenceUpdatedAt);

  const initialSnapshot: Snapshot = {
    title: initialTitle,
    bio: initialBio,
    tags: initialTags,
    interests: initialDevelopmentInterests
  };
  const [baseline, setBaseline] = useState(() => snapshotKey(initialSnapshot));
  const [baselineSnapshot, setBaselineSnapshot] = useState<Snapshot>(initialSnapshot);
  const submitted = useRef<Snapshot | null>(null);
  const current: Snapshot = { title, bio, tags, interests };
  const dirty = snapshotKey(current) !== baseline;

  // Efter lyckad sparning blir det som skickades den nya utgångspunkten.
  useEffect(() => {
    if (state?.ok && submitted.current) {
      setBaseline(snapshotKey(submitted.current));
      setBaselineSnapshot(submitted.current);
      setSavedAt(new Date().toISOString());
    }
  }, [state]);

  // Varna innan sidan lämnas med osparade ändringar.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const labelBySlug = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of vocabulary) m.set(t.slug, t.label);
    return m;
  }, [vocabulary]);
  const labelOf = (slug: string) => labelBySlug.get(slug) ?? slug.replace(/-/g, ' ');
  const areaBySlug = useMemo(() => {
    const m = new Map<string, CompetenceId>();
    for (const t of vocabulary) m.set(t.slug, t.area);
    return m;
  }, [vocabulary]);

  // Egna taggar (utanför vokabulären) visas i sin områdesgrupp.
  const fullVocabulary = useMemo<CompetenceTagDef[]>(() => {
    const known = new Set(vocabulary.map((t) => t.slug));
    const extra = tags
      .filter((t) => !known.has(t.tag))
      .map((t) => ({ slug: t.tag, label: t.tag.replace(/-/g, ' '), area: t.area }));
    return [...vocabulary, ...extra];
  }, [vocabulary, tags]);

  const selected = useMemo(() => new Map(tags.map((t) => [t.tag, t.level])), [tags]);
  const atMax = tags.length >= USER_COMPETENCE_TAGS_MAX;

  const areaCounts = useMemo(() => {
    const m = new Map<CompetenceId, number>();
    for (const t of fullVocabulary) m.set(t.area, (m.get(t.area) ?? 0) + 1);
    return m;
  }, [fullVocabulary]);

  const browse = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMPETENCE_IDS.filter((a) => areaFilter === 'all' || a === areaFilter)
      .map((area) => ({
        area,
        tags: fullVocabulary
          .filter((t) => t.area === area)
          .filter((t) => !q || t.label.toLowerCase().includes(q) || t.slug.includes(q))
          .sort((a, b) => a.label.localeCompare(b.label, 'sv'))
      }))
      .filter((g) => g.tags.length > 0);
  }, [fullVocabulary, query, areaFilter]);

  const setLevel = (slug: string, area: CompetenceId, level: CompetenceLevel | null) => {
    setTags((prev) => {
      const without = prev.filter((t) => t.tag !== slug);
      if (level === null) return without;
      const existing = prev.find((t) => t.tag === slug);
      if (!existing && prev.length >= USER_COMPETENCE_TAGS_MAX) return prev;
      return [...without, { tag: slug, area: existing?.area ?? area, level }];
    });
  };

  const toggle = (slug: string, area: CompetenceId) =>
    setLevel(slug, area, selected.has(slug) ? null : 'contribute');

  const addCustom = () => {
    const slug = normalizeCompetenceTagSlug(customTag);
    if (!slug) return;
    setLevel(slug, areaBySlug.get(slug) ?? customArea, selected.get(slug) ?? 'strong');
    setCustomTag('');
  };

  const addInterest = (raw: string) => {
    const slug = normalizeCompetenceTagSlug(raw);
    if (!slug) return;
    setInterests((prev) =>
      prev.includes(slug) || prev.length >= DEVELOPMENT_INTERESTS_MAX ? prev : [...prev, slug]
    );
    setInterestInput('');
  };

  const byLevel = competenceTagsByLevel(tags, labelOf);
  const derivedAreas = deriveCompetenceAreas(tags);
  const checklist = competenceProfileChecklist({
    title,
    bio,
    tags,
    developmentInterests: interests,
    updatedAt: dirty ? null : savedAt
  });
  const myLoadLevel = loadLevel(load, teamCap);
  const slotsLeft = teamCapacityLeft(load, teamCap);
  const top = topCompetenceTags(tags, 6, labelOf);
  const savedLabel = savedAt
    ? new Date(savedAt).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm', day: 'numeric', month: 'long', year: 'numeric' })
    : null;
  const initial = (name || '?').trim().charAt(0).toUpperCase();

  const stats: Array<{ label: string; value: string; hint?: string }> = [
    { label: 'Kompetenser', value: `${tags.length}`, hint: `av högst ${USER_COMPETENCE_TAGS_MAX}` },
    {
      label: 'Expert · Stark',
      value: `${tags.filter((t) => t.level === 'expert').length} · ${tags.filter((t) => t.level === 'strong').length}`
    },
    { label: 'Områden', value: `${derivedAreas.length}`, hint: 'härleds ur kompetenserna' },
    { label: 'Pågående team', value: `${load.active} av ${teamCap}`, hint: LOAD_LEVEL_LABELS[myLoadLevel] },
    { label: 'Profilen', value: `${checklist.percent} %`, hint: checklist.requiredDone ? 'Klar för teamförslag' : 'Saknar något' }
  ];

  return (
    <form
      action={formAction}
      onSubmit={() => {
        submitted.current = current;
      }}
      className="w-full pb-10"
    >
      <input type="hidden" name="title" value={title} />
      <input type="hidden" name="bio" value={bio} />
      <input type="hidden" name="competence_tags_json" value={JSON.stringify(tags)} />
      <input type="hidden" name="development_interests_json" value={JSON.stringify(interests)} />

      {/* ── Översikt ─────────────────────────────────────────────────── */}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-default py-5 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-subtle">{s.label}</dt>
            <dd className="mt-1 font-heading text-2xl tabular-nums text-foreground">{s.value}</dd>
            {s.hint && <dd className="text-[12px] text-foreground-muted">{s.hint}</dd>}
          </div>
        ))}
      </dl>

      <div className="mt-8 grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
        {/* ── Huvudkolumn ──────────────────────────────────────────── */}
        <div className="flex min-w-0 flex-col gap-10">
          <section>
            <SectionHead title="Dina kompetenser" meta={`${tags.length}/${USER_COMPETENCE_TAGS_MAX}`}>
              Välj nivå för varje kompetens. Nivån avgör vem som föreslås som ansvarig när ett team
              sätts ihop — var ärlig, hellre Stark än Expert om du är osäker.
            </SectionHead>
            {tags.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-strong p-6 text-center">
                <p className="font-medium text-foreground">Du har inga kompetenser ännu</p>
                <p className="mt-1 text-[13px] text-foreground-muted">
                  Välj bland förslagen nedan. Utan kompetenser kan du inte föreslås till tvärfunktionella team.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                {byLevel
                  .filter((g) => g.tags.length > 0)
                  .map((g) => (
                    <div key={g.level}>
                      <div className="mb-2 flex items-baseline gap-2">
                        <span className="text-[13px] font-semibold text-foreground">{COMPETENCE_LEVEL_LABELS[g.level]}</span>
                        <span className="text-[12px] text-foreground-subtle">{LEVEL_HINT[g.level]}</span>
                      </div>
                      <ul className="divide-y divide-default overflow-hidden rounded-2xl border border-default bg-surface">
                        {g.tags.map((t) => (
                          <li key={t.tag} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                            <div className="min-w-[11rem] flex-1">
                              <div className="break-words text-[14px] font-semibold text-foreground">#{labelOf(t.tag)}</div>
                              <div className="text-[12px] text-foreground-subtle">{COMPETENCE_LABELS[t.area]}</div>
                            </div>
                            <div
                              role="radiogroup"
                              aria-label={`Nivå för #${labelOf(t.tag)}`}
                              className="inline-flex rounded-lg border border-default bg-canvas-subtle p-0.5"
                            >
                              {COMPETENCE_LEVELS.map((lvl) => {
                                const on = t.level === lvl;
                                return (
                                  <button
                                    key={lvl}
                                    type="button"
                                    role="radio"
                                    aria-checked={on}
                                    onClick={() => setLevel(t.tag, t.area, lvl)}
                                    className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                                      on
                                        ? 'bg-brand text-brand-foreground shadow-sm'
                                        : 'text-foreground-muted hover:text-foreground'
                                    }`}
                                  >
                                    {COMPETENCE_LEVEL_LABELS[lvl]}
                                  </button>
                                );
                              })}
                            </div>
                            <button
                              type="button"
                              onClick={() => setLevel(t.tag, t.area, null)}
                              className="rounded-md p-1.5 text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                              aria-label={`Ta bort #${labelOf(t.tag)}`}
                              title="Ta bort"
                            >
                              <Icon name="close" size={13} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
              </div>
            )}
          </section>

          <section>
            <SectionHead title="Lägg till kompetenser">
              Klicka på en kompetens för att lägga till den (den hamnar på nivån Kan bidra — höj den ovan).
              Klicka igen för att ta bort den. Listan är gemensam för hela Movexum så att ni använder samma ord.
            </SectionHead>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground-subtle">
                  <Icon name="search" size={13} />
                </span>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Sök kompetens…"
                  aria-label="Sök kompetens"
                  className="w-full rounded-lg border border-default bg-surface py-2 pl-8 pr-3 text-sm text-foreground placeholder:text-foreground-subtle focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
                />
              </div>
              <select
                value={areaFilter}
                onChange={(e) => setAreaFilter(e.target.value as CompetenceId | 'all')}
                aria-label="Område"
                className="rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground"
              >
                <option value="all">Alla områden</option>
                {COMPETENCE_IDS.filter((a) => (areaCounts.get(a) ?? 0) > 0).map((a) => (
                  <option key={a} value={a}>
                    {COMPETENCE_LABELS[a]} ({areaCounts.get(a)})
                  </option>
                ))}
              </select>
            </div>
            {atMax && (
              <p className={`mb-3 rounded-lg px-3 py-2 text-[13px] ${STATUS_WARN}`}>
                Du har {USER_COMPETENCE_TAGS_MAX} kompetenser, som är taket. Ta bort en för att lägga till en annan.
              </p>
            )}
            <div className="flex flex-col gap-5">
              {browse.map((g) => (
                <div key={g.area}>
                  <div className="mb-2 text-[12px] font-semibold text-foreground-muted">{COMPETENCE_LABELS[g.area]}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {g.tags.map((t) => {
                      const lvl = selected.get(t.slug) ?? null;
                      const disabled = !lvl && atMax;
                      return (
                        <button
                          type="button"
                          key={t.slug}
                          onClick={() => toggle(t.slug, t.area)}
                          disabled={disabled}
                          aria-pressed={Boolean(lvl)}
                          title={lvl ? `${COMPETENCE_LEVEL_LABELS[lvl]} — klicka för att ta bort` : 'Klicka för att lägga till'}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            lvl
                              ? 'border-transparent bg-brand text-brand-foreground'
                              : 'border-default bg-surface text-foreground hover:border-strong'
                          }`}
                        >
                          <Icon name={lvl ? 'check' : 'plus'} size={11} />#{t.label}
                          {lvl && <span className="text-[11px] opacity-75">· {COMPETENCE_LEVEL_LABELS[lvl]}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {browse.length === 0 && (
                <p className="text-[13px] text-foreground-muted">
                  Ingen kompetens matchar sökningen. Lägg till den som egen nedan.
                </p>
              )}
            </div>

            <div className="mt-6 rounded-2xl border border-default bg-canvas-subtle p-4">
              <div className="text-[13px] font-semibold text-foreground">Saknas din kompetens?</div>
              <p className="mt-0.5 text-[12.5px] text-foreground-muted">
                Skriv den med egna ord. Den blir ett förslag som kollegorna ser och som ledningen kan godkänna.
                Skriv kompetens — aldrig namn eller andra personuppgifter.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  value={customTag}
                  onChange={(e) => setCustomTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustom();
                    }
                  }}
                  list="mx-competence-tag-options"
                  placeholder="t.ex. tillverkande industri"
                  aria-label="Egen kompetens"
                  className="min-w-[200px] flex-1 rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground placeholder:text-foreground-subtle"
                />
                <select
                  value={customArea}
                  onChange={(e) => setCustomArea(e.target.value as CompetenceId)}
                  aria-label="Område för egen kompetens"
                  className="rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground"
                >
                  {COMPETENCE_IDS.map((id) => (
                    <option key={id} value={id}>
                      {COMPETENCE_LABELS[id]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addCustom}
                  disabled={!customTag.trim() || atMax}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-3 py-2 text-sm font-medium text-foreground transition hover:border-strong disabled:opacity-40"
                >
                  <Icon name="plus" size={12} /> Lägg till
                </button>
              </div>
              <datalist id="mx-competence-tag-options">
                {vocabulary.map((t) => (
                  <option key={t.slug} value={t.slug}>
                    {t.label}
                  </option>
                ))}
              </datalist>
            </div>
          </section>

          <section>
            <SectionHead title="Vill utvecklas inom" meta={`${interests.length}/${DEVELOPMENT_INTERESTS_MAX}`}>
              Ett bra team har både en expert och någon som lär sig. Det du skriver här gör att du kan föreslås
              till team där du ännu inte är stark.
            </SectionHead>
            {interests.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {interests.map((slug) => (
                  <span
                    key={slug}
                    className="inline-flex items-center gap-1.5 rounded-full border border-default bg-canvas-subtle px-3 py-1 text-[13px] text-foreground"
                  >
                    #{labelOf(slug)}
                    <button
                      type="button"
                      onClick={() => setInterests((prev) => prev.filter((s) => s !== slug))}
                      aria-label={`Ta bort #${labelOf(slug)}`}
                      className="text-foreground-subtle hover:text-foreground"
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={interestInput}
                onChange={(e) => setInterestInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addInterest(interestInput);
                  }
                }}
                list="mx-competence-tag-options"
                placeholder="t.ex. eic"
                aria-label="Kompetens att utvecklas inom"
                disabled={interests.length >= DEVELOPMENT_INTERESTS_MAX}
                className="min-w-[200px] flex-1 rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground placeholder:text-foreground-subtle disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => addInterest(interestInput)}
                disabled={!interestInput.trim() || interests.length >= DEVELOPMENT_INTERESTS_MAX}
                className="inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-3 py-2 text-sm font-medium text-foreground transition hover:border-strong disabled:opacity-40"
              >
                <Icon name="plus" size={12} /> Lägg till
              </button>
            </div>
          </section>
        </div>

        {/* ── Sidokolumn ───────────────────────────────────────────── */}
        <aside className="flex min-w-0 flex-col gap-4">
          <Panel title="Hur komplett är profilen">
            <div className="flex items-baseline justify-between">
              <span className="font-heading text-3xl tabular-nums text-foreground">{checklist.percent} %</span>
              <span className="text-[12px] text-foreground-muted">
                {checklist.requiredDone ? 'Redo för teamförslag' : 'Något saknas för teamförslag'}
              </span>
            </div>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-canvas-muted"
              role="progressbar"
              aria-valuenow={checklist.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Profilens fullständighet"
            >
              <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${checklist.percent}%` }} />
            </div>
            <ul className="mt-4 flex flex-col gap-2.5">
              {checklist.items.map((i) => (
                <li key={i.key} className="flex gap-2.5">
                  <span
                    className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                      i.done ? 'bg-brand text-brand-foreground' : 'border border-strong'
                    }`}
                    aria-hidden
                  >
                    {i.done && <Icon name="check" size={9} />}
                  </span>
                  <span className="min-w-0">
                    <span className={`block text-[13px] ${i.done ? 'text-foreground-muted' : 'font-medium text-foreground'}`}>
                      {i.label}
                      {!i.required && <span className="ml-1 text-[11px] text-foreground-subtle">(valfritt)</span>}
                    </span>
                    {i.hint && <span className="block text-[12px] text-foreground-muted">{i.hint}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Så ser kollegor dig i teamförslaget">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand font-heading text-base text-brand-foreground">
                {initial}
              </span>
              <div className="min-w-0">
                <div className="truncate font-semibold text-foreground">{name || 'Du'}</div>
                <div className="truncate text-[13px] text-foreground-muted">{title.trim() || 'Ingen yrkestitel'}</div>
              </div>
            </div>
            {top.length > 0 ? (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {top.map((t) => (
                  <li
                    key={t.tag}
                    className="rounded-full border border-default bg-canvas-subtle px-2.5 py-0.5 text-[12px] text-foreground"
                  >
                    #{labelOf(t.tag)} <span className="text-foreground-subtle">· {COMPETENCE_LEVEL_LABELS[t.level]}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[12.5px] text-foreground-muted">Inga kompetenser att visa ännu.</p>
            )}
            {tags.length > top.length && (
              <p className="mt-2 text-[12px] text-foreground-subtle">och {tags.length - top.length} till</p>
            )}
          </Panel>

          <Panel title="Titel och om dig">
            <div className="flex flex-col gap-3">
              <label className="block">
                <span className="text-[12.5px] font-medium text-foreground">Yrkestitel</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="t.ex. Affärscoach"
                  className="mt-1 w-full rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground placeholder:text-foreground-subtle"
                />
              </label>
              <label className="block">
                <span className="text-[12.5px] font-medium text-foreground">Kort om dig</span>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  maxLength={1000}
                  rows={4}
                  placeholder="Bakgrund och specialitet — vad du kan kopplas på för i ett team."
                  className="mt-1 w-full resize-y rounded-lg border border-default bg-surface px-3 py-2 text-sm text-foreground placeholder:text-foreground-subtle"
                />
                <span className="mt-0.5 flex justify-between text-[11.5px] text-foreground-subtle">
                  <span>Intern text. Skriv inga personuppgifter om andra.</span>
                  <span className="tabular-nums">{bio.length}/1000</span>
                </span>
              </label>
            </div>
          </Panel>

          <Panel title="Belastning just nu">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-heading text-2xl tabular-nums text-foreground">
                {load.active} <span className="text-base text-foreground-muted">av {teamCap} team</span>
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                  myLoadLevel === 'full' ? STATUS_ERR : myLoadLevel === 'high' ? STATUS_WARN : 'bg-canvas-muted text-foreground'
                }`}
              >
                {LOAD_LEVEL_LABELS[myLoadLevel]}
              </span>
            </div>
            <div aria-hidden className="mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${teamCap}, minmax(0, 1fr))` }}>
              {Array.from({ length: teamCap }, (_, i) => (
                <span key={i} className={`h-1.5 rounded-full ${i < load.active ? 'bg-brand' : 'bg-canvas-muted'}`} />
              ))}
            </div>
            <p className="mt-2 text-[12.5px] text-foreground-muted">
              {slotsLeft === 0
                ? 'Du har nått taket och föreslås inte till nya team förrän ett av dina team avslutats.'
                : `${slotsLeft} ${slotsLeft === 1 ? 'ledig plats' : 'lediga platser'}. Taket sätts av ledningen.`}
              {load.leading > 0 ? ` Du är ansvarig i ${load.leading}.` : ''}
            </p>
            {teams.length > 0 && (
              <ul className="mt-3 divide-y divide-default border-t border-default">
                {teams.map((t) => (
                  <li key={t.id} className="flex items-center gap-2 py-2">
                    <Link href={`/uppdrag/${t.id}`} className="min-w-0 flex-1 truncate text-[13px] text-link hover:underline">
                      {t.title}
                    </Link>
                    {t.leading && (
                      <span className="shrink-0 rounded-full bg-canvas-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                        Ansvarig
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!teamsComplete && (
              <p className="mt-2 text-[12px] text-foreground-subtle">Listan över team kunde inte läsas helt.</p>
            )}
          </Panel>

          <p className="px-1 text-[12px] leading-relaxed text-foreground-subtle">
            Profilen läses när ett tvärfunktionellt team sätts ihop: kompetens och nivå väger tyngst, sedan hur
            många team du redan ingår i. Ingen tilldelas automatiskt — en kollega föreslår, och du ser alltid
            varför. Bara du kan ändra din profil.
          </p>
        </aside>
      </div>

      {/* ── Spara-rad ────────────────────────────────────────────────── */}
      {/* Följer med i nederkant bara när något är osparat — annars ligger
          raden sist i formuläret och skymmer inget. */}
      <div className={`${dirty || pending ? 'sticky bottom-[calc(var(--mx-bnav-total,0px)+12px)] z-20' : ''} mt-8`}>
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-default bg-surface/95 px-4 py-3 shadow-lg shadow-movexum-svart/10 backdrop-blur">
          <div className="min-w-0 flex-1 text-[13px]" aria-live="polite">
            {state?.error ? (
              <span className={`inline-block rounded-md px-2 py-0.5 ${STATUS_ERR}`}>{state.error}</span>
            ) : state?.warning && !dirty ? (
              <span className={`inline-block rounded-md px-2 py-0.5 ${STATUS_WARN}`}>{state.warning}</span>
            ) : dirty ? (
              <span className="font-medium text-foreground">Du har osparade ändringar</span>
            ) : state?.ok ? (
              <span className={`inline-block rounded-md px-2 py-0.5 ${STATUS_OK}`}>Sparat</span>
            ) : (
              <span className="text-foreground-muted">
                {savedLabel ? `Senast sparad ${savedLabel}` : 'Inte sparad ännu'}
              </span>
            )}
          </div>
          {dirty && (
            <button
              type="button"
              onClick={() => {
                setTitle(baselineSnapshot.title);
                setBio(baselineSnapshot.bio);
                setTags(baselineSnapshot.tags);
                setInterests(baselineSnapshot.interests);
              }}
              className="rounded-lg px-3 py-2 text-sm font-medium text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground"
            >
              Ångra ändringar
            </button>
          )}
          <button
            type="submit"
            disabled={pending}
            className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover disabled:opacity-60"
          >
            <Icon name="check" size={13} />
            {pending ? 'Sparar…' : 'Spara'}
          </button>
        </div>
      </div>
    </form>
  );
}
