import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { RailNote, RailSection, RailStat } from '@/components/PageRail';
import {
  COMM_AGENT_ADMIN_ROLES,
  COMM_MANAGE_ROLES,
  COMM_RESOURCE_SECTION_META,
  chatAgentHref,
  type CommResourceSection
} from '@platform/shared';
import { COMM_AGENTS, type CommAgentDef } from '@/lib/communication/agents';
import { PROMPT_FORMULA } from '@/lib/communication/prompt-guide';
import { ensureCommAgents, listCommResources, loadCommAgents, type InstalledCommAgent } from '@/lib/communication/data';
import { listContentItems } from '@/lib/content-items/data';
import { TipNewsletterButton } from '@/components/content/TipNewsletterButton';
import { summarizeContentInbox } from '@platform/shared';
import { ResourceSection } from './ResourceSection';
import { SectionDeck, type DeckSection } from './SectionDeck';
import { CopyHex, InstallAgentsButton } from './PortalButtons';
import { CELL_GRID, Cell, LABEL, LINK, LOGO_GRID, LogoFrame, Notice, QUIET } from './ui';

export const dynamic = 'force-dynamic';

/**
 * Kommunikationsportalen (CLAUDE.md § 62) — allt personalen behöver för att
 * kommunicera i Movexums profil: varumärke, mallar som öppnar chatten med
 * rätt AI-agent, skrivhjälp, kanaler och riktlinjer. Läser med användarens
 * token (RLS § 21). Saknade agenter installeras när admin/incubator_lead
 * öppnar sidan (idempotent, skriver aldrig över justerade agenter).
 */

const SECTION_IDS = {
  varumarke: 'varumarke',
  bildbank: 'bildbank',
  mallar: 'mallar',
  skriv: 'skriv',
  nyhetsbrev: 'nyhetsbrev',
  kanaler: 'kanaler',
  riktlinjer: 'riktlinjer'
} as const;

const COLOR_GROUPS: Array<{
  label: string;
  colors: Array<{ name: string; token: string; hex: string; role: string }>;
}> = [
  {
    label: 'Primära färger',
    colors: [
      {
        name: 'Mörkblå',
        token: 'morkbla',
        hex: '#002c40',
        role: 'Primärfärg — rubriker, knappar, ytor'
      },
      {
        name: 'Djupblå',
        token: 'djupbla',
        hex: '#005470',
        role: 'Länkar och fördjupning'
      },
      {
        name: 'Movexum blå',
        token: 'bla',
        hex: '#00a8de',
        role: 'Accent och info — aldrig stor yta'
      },
      {
        name: 'Movexum lila',
        token: 'lila',
        hex: '#6138b5',
        role: 'Sekundär accent'
      }
    ]
  },
  {
    label: 'Status',
    colors: [
      { name: 'Movexum grön', token: 'gron', hex: '#4a7d4a', role: 'Positivt' },
      { name: 'Movexum gul', token: 'gul', hex: '#f0d22e', role: 'Varning' },
      {
        name: 'Movexum orange',
        token: 'orange',
        hex: '#d67e47',
        role: 'Fel — vi använder aldrig röd'
      }
    ]
  },
  {
    label: 'Pasteller och neutraler',
    colors: [
      {
        name: 'Pastell blå',
        token: 'pastell-bla',
        hex: '#ebfafc',
        role: 'Små ytor, chips'
      },
      {
        name: 'Pastell lila',
        token: 'pastell-lila',
        hex: '#e4dbfe',
        role: 'Små ytor, chips'
      },
      { name: 'Svart', token: 'svart', hex: '#121212', role: 'Text' },
      { name: 'Vit', token: 'vit', hex: '#f2f2f2', role: 'Text på mörk yta' }
    ]
  }
];

/** Plattformens inbyggda ordbild — visas bara tills riktiga logotyper laddats upp. */
const BUILTIN_LOGOS = [
  {
    label: 'Svart',
    dark: false,
    preview: '/brand/movexum-wordmark-light.svg',
    files: [{ href: '/brand/movexum-wordmark-light.svg', format: 'SVG' }]
  },
  {
    label: 'Vit',
    dark: true,
    preview: '/brand/movexum-wordmark-dark.svg',
    files: [
      { href: '/brand/movexum-wordmark-dark.svg', format: 'SVG' },
      { href: '/brand/movexum-wordmark-dark.png', format: 'PNG' }
    ]
  }
];

const FONT_FILES = [
  { label: 'Sora Regular', href: '/fonts/Sora-Regular.ttf' },
  { label: 'Sora SemiBold', href: '/fonts/Sora-SemiBold.ttf' },
  { label: 'Nunito Sans Regular', href: '/fonts/NunitoSans-Regular.ttf' },
  { label: 'Nunito Sans Bold', href: '/fonts/NunitoSans-Bold.ttf' }
];

function AgentCell({
  def,
  installed,
  canEditAgents
}: {
  def: CommAgentDef;
  installed: InstalledCommAgent | undefined;
  canEditAgents: boolean;
}) {
  const ready = installed && installed.active;
  return (
    <Cell
      title={def.cardTitle}
      text={def.cardText}
      meta={def.formats.join(' · ')}
      action={
        <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          {/* Mallar med eget verktyg (signaturbyggaren) länkar dit först —
              det fungerar för alla som når portalen, även utan agent. */}
          {def.tool ? (
            <Link href={def.tool.href} className={LINK}>
              {def.tool.label}
            </Link>
          ) : null}
          {ready ? (
            <Link href={chatAgentHref(installed.id)} className={def.tool ? QUIET : LINK}>
              {def.tool ? 'I chatten' : 'Öppna i chatten'}
            </Link>
          ) : def.tool ? null : (
            <span className="text-foreground-subtle">{installed ? 'Avstängd' : 'Inte installerad'}</span>
          )}
          {installed && canEditAgents ? (
            <Link href={`/toolbox/${installed.id}/edit`} className={QUIET}>
              Finjustera
            </Link>
          ) : null}
        </span>
      }
    />
  );
}

/**
 * Uppgiftsprompten i fyra delar (§ 62.7) — gäller alla mallar. Ren
 * instruktion; i chatten finns samma fyra delar under "Skrivtips", anpassade
 * för den valda mallen.
 */
function PromptFormula() {
  return (
    <div>
      <h3 className={LABEL}>Så skriver du en bra fråga — i fyra delar</h3>
      <p className="mt-2 max-w-prose text-[13px] leading-relaxed text-foreground-muted">
        En mall öppnar chatten med rätt agent. Under Skrivtips i chattrutan står vad de fyra delarna bör innehålla för
        just den mallen.
      </p>
      <ol className="mt-4 grid gap-x-12 @xl:grid-cols-2 @6xl:grid-cols-4">
        {PROMPT_FORMULA.map((part, i) => (
          <li key={part.key} className="border-t border-default py-3.5">
            <div className="font-heading text-[15px] font-semibold text-foreground">
              {i + 1}. {part.label}
            </div>
            <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-foreground-muted">{part.hint}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Typsnittsprov: namn, användning och en rad per vikt. */
function FontSpecimen({
  name,
  use,
  heading,
  weights
}: {
  name: string;
  use: string;
  heading?: boolean;
  weights: Array<{ label: string; className: string }>;
}) {
  const family = heading ? 'font-heading' : 'font-body';
  return (
    <div className="border-t border-default pt-4">
      <div className="flex items-baseline justify-between gap-4">
        <dt className={`${family} text-[30px] font-semibold leading-none text-foreground`}>{name}</dt>
        <dd className={LABEL}>{use}</dd>
      </div>
      <dd className="mt-3 space-y-1">
        {weights.map((w) => (
          <div key={w.label} className="flex items-baseline justify-between gap-4">
            <span className={`${family} ${w.className} min-w-0 truncate text-[16px] text-foreground`}>
              Aa Bb Åå Ää Öö 0123456789
            </span>
            <span className="shrink-0 text-[12px] text-foreground-subtle">{w.label}</span>
          </div>
        ))}
      </dd>
    </div>
  );
}

export default async function KommunikationPage() {
  const user = await requireUser();
  if (!canAccessModuleForUser(user.roles, 'kommunikation', user.enabledModules)) redirect('/hem');

  const pb = await getServerPb();
  const canManage = hasRole(user.roles, [...COMM_MANAGE_ROLES]);
  const canInstall = hasRole(user.roles, [...COMM_AGENT_ADMIN_ROLES]);
  const canEditAgents = canInstall && canAccessModuleForUser(user.roles, 'agenter', user.enabledModules);
  const canChat = hasRole(user.roles, ['admin', 'incubator_lead', 'coach', 'mentor']);

  let agents = await loadCommAgents(pb, user.tenant);
  let installNote: string | null = null;
  // Självläkande: saknas agenter när ledningen öppnar sidan installeras de
  // direkt (idempotent; en befintlig, justerad agent skrivs aldrig över).
  if (canInstall && agents.size < COMM_AGENTS.length) {
    const res = await ensureCommAgents(pb, {
      kind: 'user',
      id: user.id,
      tenant: user.tenant,
      roles: user.roles
    });
    if (res.failed.length) installNote = `${res.failed.length} agent(er) kunde inte installeras automatiskt.`;
    agents = await loadCommAgents(pb, user.tenant);
  }
  const missingAgents = COMM_AGENTS.length - agents.size;
  const resources = await listCommResources(pb, user.tenant);
  // Nyhetsbrevsinkorgen (§ 74): bara räknare här — inkorgen har sin egen sida.
  const inbox = canChat ? summarizeContentInbox((await listContentItems(pb, user.tenant)).items) : { fresh: 0, picked: 0 };

  const rows = (s: CommResourceSection) => resources.bySection[s];
  const mallAgents = COMM_AGENTS.filter((a) => a.group === 'mallar');
  const skrivAgents = COMM_AGENTS.filter((a) => a.group === 'skriv');
  const marketing = canAccessModuleForUser(user.roles, 'inflode', user.enabledModules);
  const events = canAccessModuleForUser(user.roles, 'events', user.enabledModules);
  const knowledge = canAccessModuleForUser(user.roles, 'kunskapsbas', user.enabledModules);

  const rail = (
    <>
      <RailSection label="Läget">
        <div className="grid grid-cols-2 gap-2 px-2">
          <RailStat label="AI-agenter" value={`${agents.size}/${COMM_AGENTS.length}`} />
          <RailStat label="Material" value={resources.total} />
        </div>
      </RailSection>
      <RailSection label="Om agenterna">
        <RailNote>
          En mall öppnar chatten med rätt agent. Filen skapas i Movexums profil och sparas i dina Filer. Agenterna drivs
          av Mistral (Frankrike, EU), konfidentiella anteckningar exkluderas alltid. Läs igenom innan du delar.
        </RailNote>
      </RailSection>
      {canEditAgents ? (
        <RailSection label="Administration">
          <div className="space-y-1.5 px-2 py-1 text-[12.5px]">
            <Link href="/toolbox" className={`block ${QUIET}`}>
              Finjustera agenterna i Verktygslådan
            </Link>
            {knowledge ? (
              <Link href="/kunskapsbas" className={`block ${QUIET}`}>
                Lägg riktlinjer i Kunskapsbasen
              </Link>
            ) : null}
          </div>
        </RailSection>
      ) : null}
    </>
  );

  const channels: Array<{
    title: string;
    text: string;
    href: string;
    cta: string;
  }> = [
    ...(marketing
      ? [
          {
            title: 'Nyhetsbrev & kampanjer',
            text: 'Nyhetsbrev och inbjudningar från Movexums egen domän, med mallar och statistik.',
            href: '/inflode/kampanjer',
            cta: 'Kampanjer'
          }
        ]
      : []),
    {
      title: 'Anslagstavlan',
      text: 'Nyheter och notiser till personalen — eller bara till bolagen.',
      href: '/hem?flik=anslagstavla',
      cta: 'Anslagstavlan'
    },
    ...(events
      ? [
          {
            title: 'Events',
            text: 'Planera event, bjud in och följ upp med utvärdering.',
            href: '/inflode/events',
            cta: 'Events'
          }
        ]
      : []),
    {
      title: 'Omvärld',
      text: 'Senaste nytt från Breakit, Sifted, Vinnova, Almi och EIC — underlag till inlägg och nyhetsbrev.',
      href: '/hem',
      cta: 'Översikt'
    }
  ];

  const extra: Record<string, Pick<DeckSection, 'meta' | 'accent' | 'swatches'>> = {
    [SECTION_IDS.varumarke]: {
      meta: `${rows('logotyper').length || BUILTIN_LOGOS.length} logotyper · ${COLOR_GROUPS.reduce((n, g) => n + g.colors.length, 0)} färger · 2 typsnitt`,
      accent: 'bla',
      swatches: ['morkbla', 'bla', 'lila', 'gron', 'gul', 'orange']
    },
    [SECTION_IDS.bildbank]: {
      meta: `${rows('bildbank').length} foton`,
      accent: 'lila'
    },
    [SECTION_IDS.mallar]: {
      meta: `${mallAgents.length} mallar`,
      accent: 'orange'
    },
    [SECTION_IDS.skriv]: {
      meta: `${skrivAgents.length} agenter`,
      accent: 'gron'
    },
    [SECTION_IDS.nyhetsbrev]: {
      meta: inbox.fresh > 0 ? `${inbox.fresh} nya tips · ${inbox.picked} valda` : `${inbox.picked} valda till nästa nummer`,
      accent: 'morkgul'
    },
    [SECTION_IDS.kanaler]: {
      meta: `${channels.length} kanaler`,
      accent: 'gul'
    },
    [SECTION_IDS.riktlinjer]: {
      meta: `${rows('riktlinjer').length} dokument`,
      accent: 'ljuslila'
    }
  };

  const sections: DeckSection[] = [
    {
      id: SECTION_IDS.varumarke,
      title: COMM_RESOURCE_SECTION_META.varumarke.label,
      text: COMM_RESOURCE_SECTION_META.varumarke.description,
      ...extra[SECTION_IDS.varumarke],
      content: (
        <>
          <div className="grid gap-x-14 gap-y-10 @4xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="@container min-w-0">
              <h3 className={LABEL}>Logotyp</h3>
              <p className="mt-2 text-[12.5px] text-foreground-muted">
                Alltid gemener. Minst 96 px bred och minst 16 px luft runtom.
              </p>
              <div className="mt-4">
                <ResourceSection
                  section="logotyper"
                  rows={rows('logotyper')}
                  canManage={canManage}
                  empty={
                    <div className="space-y-3">
                      <div className={LOGO_GRID}>
                        {BUILTIN_LOGOS.map((logo) => (
                          <figure key={logo.label} className="min-w-0">
                            <LogoFrame dark={logo.dark}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={logo.preview} alt={`movexum, ${logo.label.toLowerCase()}`} className="h-6" />
                            </LogoFrame>
                            <figcaption className="mt-2 space-y-1 text-[13px]">
                              <div className="font-semibold text-foreground">{logo.label}</div>
                              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px]">
                                {logo.files.map((f) => (
                                  <a key={f.href} href={f.href} download className={LINK}>
                                    {f.format}
                                  </a>
                                ))}
                              </div>
                            </figcaption>
                          </figure>
                        ))}
                      </div>
                      {canManage ? (
                        <p className="max-w-prose text-[12.5px] text-foreground-subtle">
                          Det här är plattformens inbyggda bild. Ladda upp era riktiga logotypfiler så används de i
                          stället — här, i dokument, i mejl och i sidmenyn.
                        </p>
                      ) : null}
                    </div>
                  }
                />
              </div>
            </div>
            <div className="min-w-0">
              <h3 className={LABEL}>Typsnitt</h3>
              <dl className="mt-4 space-y-6">
                <FontSpecimen
                  name="Sora"
                  use="Rubriker"
                  heading
                  weights={[
                    { label: 'Regular 400', className: 'font-normal' },
                    { label: 'SemiBold 600', className: 'font-semibold' },
                    { label: 'Bold 700', className: 'font-bold' }
                  ]}
                />
                <FontSpecimen
                  name="Nunito Sans"
                  use="Brödtext"
                  weights={[
                    { label: 'Regular 400', className: 'font-normal' },
                    { label: 'Medium 500', className: 'font-medium' },
                    { label: 'SemiBold 600', className: 'font-semibold' },
                    { label: 'Bold 700', className: 'font-bold' }
                  ]}
                />
              </dl>
              <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-default pt-4 text-[13px]">
                {FONT_FILES.map((f) => (
                  <li key={f.href}>
                    <a href={f.href} download className={LINK}>
                      {f.label}
                    </a>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[12.5px] text-foreground-subtle">
                Fria typsnitt (SIL Open Font License).{' '}
                <a
                  href="https://fonts.google.com/specimen/Sora"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={QUIET}
                >
                  Hela familjen Sora
                </a>
              </p>
            </div>
          </div>

          <div>
            <h3 className={LABEL}>Färger</h3>
            <div className="mt-4 grid gap-x-14 gap-y-7 @3xl:grid-cols-2 @5xl:grid-cols-3">
              {COLOR_GROUPS.map((g) => (
                <div key={g.label} className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-foreground">{g.label}</div>
                  <ul className="mt-1 grid gap-x-8 @xl:grid-cols-2 @3xl:grid-cols-1">
                    {g.colors.map((c) => (
                      <li key={c.token} className="flex items-center gap-3 border-b border-default py-2.5">
                        <span
                          aria-hidden
                          className="h-9 w-9 shrink-0 rounded-md border border-default"
                          style={{ background: `var(--movexum-${c.token})` }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-semibold text-foreground">{c.name}</span>
                          <span className="block text-[12px] text-foreground-muted">{c.role}</span>
                        </span>
                        <CopyHex value={c.hex} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <ResourceSection
            section="varumarke"
            rows={rows('varumarke')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till grafisk manual, presskit och annat varumärkesmaterial.' : undefined}
          />
        </>
      )
    },

    {
      id: SECTION_IDS.bildbank,
      title: COMM_RESOURCE_SECTION_META.bildbank.label,
      text: COMM_RESOURCE_SECTION_META.bildbank.description,
      ...extra[SECTION_IDS.bildbank],
      content: (
        <>
          <ResourceSection
            section="bildbank"
            rows={rows('bildbank')}
            canManage={canManage}
            emptyText={
              canManage
                ? 'Ladda upp foton från era kanaler — människor, bolag, event — många åt gången och sorterade i album. Utan foton får omslagen en helsvart yta.'
                : 'Inga foton än. Utan foton får omslagen en helsvart yta.'
            }
          />
        </>
      )
    },

    {
      id: SECTION_IDS.mallar,
      title: COMM_RESOURCE_SECTION_META.mallar.label,
      text: 'Välj en mall — chatten öppnas med rätt agent. Filer sparas i dina Filer.',
      ...extra[SECTION_IDS.mallar],
      content: (
        <>
          {installNote ? <Notice>{installNote}</Notice> : null}
          {missingAgents > 0 ? (
            canInstall ? (
              <InstallAgentsButton missing={missingAgents} />
            ) : (
              <p className="text-[13px] text-foreground-muted">
                {missingAgents} av portalens AI-agenter är inte installerade än. De installeras när en administratör
                eller inkubatorledningen öppnar sidan.
              </p>
            )
          ) : null}
          {!canChat ? (
            <p className="text-[13px] text-foreground-muted">Din roll kan läsa portalen men inte köra AI-agenterna.</p>
          ) : (
            <PromptFormula />
          )}
          <ul className={mallAgents.length % 3 === 0 ? CELL_GRID.three : CELL_GRID.four}>
            {mallAgents.map((def) => (
              <AgentCell
                key={def.key}
                def={def}
                installed={canChat ? agents.get(def.key) : undefined}
                canEditAgents={canEditAgents}
              />
            ))}
          </ul>
          <ResourceSection
            section="mallar"
            rows={rows('mallar')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till era egna Office-mallar (.potx, .dotx) och Canva-länkar.' : undefined}
          />
        </>
      )
    },

    {
      id: SECTION_IDS.skriv,
      title: 'Skriv med AI',
      text: 'Texter i Movexums ton — mejl, nyheter, inlägg för sociala medier, tal och underlag till nyhetsbrevet.',
      ...extra[SECTION_IDS.skriv],
      content: (
        <>
          <ul className={CELL_GRID.three}>
            {skrivAgents.map((def) => (
              <AgentCell
                key={def.key}
                def={def}
                installed={canChat ? agents.get(def.key) : undefined}
                canEditAgents={canEditAgents}
              />
            ))}
          </ul>
        </>
      )
    },

    {
      id: SECTION_IDS.nyhetsbrev,
      title: 'Nyhetsbrev',
      text: 'Inkorgen för underlag: tips från kollegor, bolag och tipssidan samt förslag ur plattformen. Välj, så skriver chatten utkastet.',
      ...extra[SECTION_IDS.nyhetsbrev],
      content: (
        <>
          <ul className={CELL_GRID.three}>
            <Cell
              title="Inkorgen"
              text="Nya tips, förslag ur plattformen (kommande event, bolagsnytt) och det som valts till nästa nummer. Skapa nästa nummer i chatten därifrån."
              meta={inbox.fresh > 0 ? `${inbox.fresh} nya` : undefined}
              action={
                <Link href="/kommunikation/nyhetsbrev" className={LINK}>
                  Öppna inkorgen
                </Link>
              }
            />
            <Cell
              title="Tipsa nyhetsbrevet"
              text="Något som borde med? Tipsa direkt här, på anslagstavlan eller från Mitt bolag — kommunikatören väljer vad som går ut."
              action={<TipNewsletterButton variant="link" />}
            />
            <Cell
              title="Tipssidan"
              text="En publik sida där partners och alumner kan tipsa utan konto. Länk och QR-kod finns i inkorgen."
              action={
                <Link href="/kommunikation/nyhetsbrev#tipssidan" className={LINK}>
                  Hämta länken
                </Link>
              }
            />
          </ul>
        </>
      )
    },

    {
      id: SECTION_IDS.kanaler,
      title: COMM_RESOURCE_SECTION_META.kanaler.label,
      text: COMM_RESOURCE_SECTION_META.kanaler.description,
      ...extra[SECTION_IDS.kanaler],
      content: (
        <>
          <ul className={CELL_GRID.four}>
            {channels.map((c) => (
              <Cell
                key={c.href}
                title={c.title}
                text={c.text}
                action={
                  <Link href={c.href} className={LINK}>
                    {c.cta}
                  </Link>
                }
              />
            ))}
          </ul>
          <ResourceSection
            section="kanaler"
            rows={rows('kanaler')}
            canManage={canManage}
            emptyText={
              canManage ? 'Lägg till länkar till webben, LinkedIn, innehållskalender och pressrum.' : undefined
            }
          />
        </>
      )
    },

    {
      id: SECTION_IDS.riktlinjer,
      title: COMM_RESOURCE_SECTION_META.riktlinjer.label,
      text: COMM_RESOURCE_SECTION_META.riktlinjer.description,
      ...extra[SECTION_IDS.riktlinjer],
      content: (
        <>
          {knowledge ? (
            <ul className={CELL_GRID.three}>
              <Cell
                title="Lär agenterna er ton"
                text="Lägg tonalitetsguide, grafisk manual och några exempeltexter i Kunskapsbasen. Agenterna läser dem före varje uppdrag och följer dem före de inbyggda riktlinjerna."
                action={
                  <Link href="/kunskapsbas" className={LINK}>
                    Kunskapsbasen
                  </Link>
                }
              />
            </ul>
          ) : null}
          <ResourceSection
            section="riktlinjer"
            rows={rows('riktlinjer')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till tonalitetsguide, ordlista och skrivregler.' : undefined}
          />
        </>
      )
    }
  ];

  return (
    <PageShell title="Kommunikation" rightPanel={rail}>
      <div className="w-full max-w-[1760px] space-y-14 py-6">
        <header className="space-y-4">
          <h2 className="max-w-2xl font-heading text-[28px] font-semibold leading-tight text-foreground">
            Allt du behöver för att kommunicera i Movexums profil
          </h2>
          <p className="max-w-2xl text-[14px] leading-relaxed text-foreground-muted">
            Grafisk profil, mallar och AI-agenter som skapar presentationer, rapporter, pressmeddelanden, inbjudningar,
            signaturer och texter — och kanalerna där vi syns.
          </p>
        </header>

        {resources.missingCollection ? (
          <Notice>
            Materialbiblioteket saknas på servern — kör migration 1700000226 (Sync PocketBase). Mallar och AI-agenter
            fungerar ändå.
          </Notice>
        ) : resources.error ? (
          <Notice>{resources.error}</Notice>
        ) : null}

        <SectionDeck sections={sections} />
      </div>
    </PageShell>
  );
}
