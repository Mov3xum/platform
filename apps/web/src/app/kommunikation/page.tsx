import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerPb, requireUser } from '@/lib/auth.server';
import { canAccessModuleForUser, hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { RailNote, RailSection, RailStat } from '@/components/PageRail';
import { Icon } from '@/components/proto';
import {
  COMM_AGENT_ADMIN_ROLES,
  COMM_MANAGE_ROLES,
  COMM_RESOURCE_SECTION_META,
  chatAgentHref,
  type CommResourceSection
} from '@platform/shared';
import { COMM_AGENTS, type CommAgentDef } from '@/lib/communication/agents';
import { ensureCommAgents, listCommResources, loadCommAgents, type InstalledCommAgent } from '@/lib/communication/data';
import { ResourceSection } from './ResourceSection';
import { CopyHex, InstallAgentsButton } from './PortalButtons';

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
  kanaler: 'kanaler',
  riktlinjer: 'riktlinjer'
} as const;

const COLOR_GROUPS: Array<{ label: string; colors: Array<{ name: string; token: string; hex: string; role: string }> }> = [
  {
    label: 'Primära färger',
    colors: [
      { name: 'Mörkblå', token: 'morkbla', hex: '#002c40', role: 'Primärfärg — rubriker, knappar, ytor' },
      { name: 'Djupblå', token: 'djupbla', hex: '#005470', role: 'Länkar och fördjupning' },
      { name: 'Movexum blå', token: 'bla', hex: '#00a8de', role: 'Accent och info — aldrig stor yta' },
      { name: 'Movexum lila', token: 'lila', hex: '#6138b5', role: 'Sekundär accent' }
    ]
  },
  {
    label: 'Status',
    colors: [
      { name: 'Movexum grön', token: 'gron', hex: '#4a7d4a', role: 'Positivt' },
      { name: 'Movexum gul', token: 'gul', hex: '#f0d22e', role: 'Varning' },
      { name: 'Movexum orange', token: 'orange', hex: '#d67e47', role: 'Fel — vi använder aldrig röd' }
    ]
  },
  {
    label: 'Pasteller och neutraler',
    colors: [
      { name: 'Pastell blå', token: 'pastell-bla', hex: '#ebfafc', role: 'Små ytor, chips' },
      { name: 'Pastell lila', token: 'pastell-lila', hex: '#e4dbfe', role: 'Små ytor, chips' },
      { name: 'Svart', token: 'svart', hex: '#121212', role: 'Text' },
      { name: 'Vit', token: 'vit', hex: '#f2f2f2', role: 'Text på mörk yta' }
    ]
  }
];

const LOGO_FILES = [
  { label: 'Svart (ljus bakgrund)', href: '/brand/movexum-wordmark-light.svg', format: 'SVG' },
  { label: 'Vit (mörk bakgrund)', href: '/brand/movexum-wordmark-dark.svg', format: 'SVG' },
  { label: 'Vit (mörk bakgrund)', href: '/brand/movexum-wordmark-dark.png', format: 'PNG' }
];

const FONT_FILES = [
  { label: 'Sora Regular', href: '/fonts/Sora-Regular.ttf' },
  { label: 'Sora SemiBold', href: '/fonts/Sora-SemiBold.ttf' },
  { label: 'Nunito Sans Regular', href: '/fonts/NunitoSans-Regular.ttf' },
  { label: 'Nunito Sans Bold', href: '/fonts/NunitoSans-Bold.ttf' }
];

function SectionHeading({ id, title, text }: { id: string; title: string; text: string }) {
  return (
    <div id={id} className="scroll-mt-24">
      <h2 className="font-heading text-[19px] font-semibold text-foreground">{title}</h2>
      <p className="mt-1 max-w-prose text-[13px] text-foreground-muted">{text}</p>
    </div>
  );
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <article className={`flex flex-col rounded-2xl border border-default bg-surface px-4 py-3.5 ${className}`}>{children}</article>;
}

function AgentCard({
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
    <Card>
      <div className="flex flex-wrap items-center gap-1.5">
        {def.formats.map((f) => (
          <span
            key={f}
            className="rounded-md bg-canvas-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground-muted"
          >
            {f}
          </span>
        ))}
      </div>
      <h3 className="mt-2 font-heading text-[15px] font-semibold text-foreground">
        <span aria-hidden className="mr-1.5">{def.icon}</span>
        {def.cardTitle}
      </h3>
      <p className="mt-1 text-[12.5px] text-foreground-muted">{def.cardText}</p>
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3">
        {ready ? (
          <Link href={chatAgentHref(installed.id, def.starterPrompt)} className="mx-btn mx-primary">
            Öppna i chatten <Icon name="arrow" size={12} />
          </Link>
        ) : (
          <span className="text-[12px] text-foreground-subtle">
            {installed ? 'Agenten är avstängd i Verktygslådan.' : 'Agenten är inte installerad än.'}
          </span>
        )}
        {installed && canEditAgents ? (
          <Link href={`/toolbox/${installed.id}/edit`} className="text-[12px] text-link hover:underline">
            Finjustera
          </Link>
        ) : null}
      </div>
    </Card>
  );
}

function ChannelCard({ title, text, href, cta }: { title: string; text: string; href: string; cta: string }) {
  return (
    <Card>
      <h3 className="font-heading text-[14px] font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-[12.5px] text-foreground-muted">{text}</p>
      <div className="mt-auto pt-3">
        <Link href={href} className="inline-flex items-center gap-1 text-[12px] font-semibold text-link hover:underline">
          {cta} <Icon name="arrow" size={12} />
        </Link>
      </div>
    </Card>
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
    const res = await ensureCommAgents(pb, { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles });
    if (res.failed.length) installNote = `${res.failed.length} agent(er) kunde inte installeras automatiskt.`;
    agents = await loadCommAgents(pb, user.tenant);
  }
  const missingAgents = COMM_AGENTS.length - agents.size;
  const resources = await listCommResources(pb, user.tenant);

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
      <RailSection label="Så funkar mallarna">
        <RailNote>
          Ett klick på en mall öppnar chatten med rätt agent och en påbörjad fråga. Du fyller i, skickar och får
          filen i Movexums profil — den sparas i dina Filer. Agenterna följer tonalitet och grafisk profil, och läser
          riktlinjer ni lagt i Kunskapsbasen.
        </RailNote>
      </RailSection>
      <RailSection label="AI">
        <RailNote>
          AI-agenterna drivs av Mistral (Frankrike, EU). Konfidentiella anteckningar exkluderas alltid. Läs igenom och
          justera innan du delar något.
        </RailNote>
      </RailSection>
      {canEditAgents ? (
        <RailSection label="Administration">
          <div className="space-y-1 px-3 py-1 text-[12px]">
            <Link href="/toolbox" className="block text-link hover:underline">
              Finjustera agenterna i Verktygslådan →
            </Link>
            {knowledge ? (
              <Link href="/kunskapsbas" className="block text-link hover:underline">
                Lägg riktlinjer i Kunskapsbasen →
              </Link>
            ) : null}
          </div>
        </RailSection>
      ) : null}
    </>
  );

  const nav: Array<{ id: string; label: string }> = [
    { id: SECTION_IDS.varumarke, label: 'Varumärke' },
    { id: SECTION_IDS.bildbank, label: 'Bildbank' },
    { id: SECTION_IDS.mallar, label: 'Mallar' },
    { id: SECTION_IDS.skriv, label: 'Skriv' },
    { id: SECTION_IDS.kanaler, label: 'Kanaler' },
    { id: SECTION_IDS.riktlinjer, label: 'Riktlinjer' }
  ];

  return (
    <PageShell title="Kommunikation" rightPanel={rail}>
      <div className="space-y-10 py-6">
        {/* Inledning */}
        <section className="rounded-3xl bg-brand px-6 py-7 text-brand-foreground">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.16em] opacity-80">
            Intern &amp; extern kommunikation
          </span>
          <h2 className="mt-2 font-heading text-[26px] font-bold leading-tight">Allt du behöver för att kommunicera</h2>
          <p className="mt-2 max-w-2xl text-[13.5px] opacity-90">
            Grafisk profil, mallar och AI-agenter som skapar presentationer, rapporter, brev och texter i Movexums
            profil — och kanalerna där vi syns.
          </p>
          <nav className="mt-5 flex flex-wrap gap-2" aria-label="Avsnitt">
            {nav.map((n) => (
              <a
                key={n.id}
                href={`#${n.id}`}
                className="rounded-full bg-canvas/15 px-3 py-1 text-[12px] font-semibold opacity-90 hover:opacity-100"
              >
                {n.label}
              </a>
            ))}
          </nav>
        </section>

        {resources.missingCollection ? (
          <p className="rounded-2xl border border-movexum-morkgul/40 bg-movexum-pastell-gul px-4 py-3 text-[13px] text-movexum-morkgul">
            Materialbiblioteket saknas på servern — kör migration 1700000226 (Sync PocketBase). Mallar och AI-agenter
            fungerar ändå.
          </p>
        ) : resources.error ? (
          <p className="rounded-2xl border border-movexum-morkorange/30 bg-movexum-pastell-orange px-4 py-3 text-[13px] text-movexum-morkorange">
            {resources.error}
          </p>
        ) : null}

        {/* Varumärke */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.varumarke}
            title={COMM_RESOURCE_SECTION_META.varumarke.label}
            text={COMM_RESOURCE_SECTION_META.varumarke.description}
          />
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="space-y-3">
              <Card>
                <h3 className="font-heading text-[14px] font-semibold text-foreground">Logotyp</h3>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="flex h-16 items-center justify-center rounded-xl border border-default bg-movexum-vit">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/brand/movexum-wordmark-light.svg" alt="movexum, svart" className="h-6" />
                  </div>
                  <div className="flex h-16 items-center justify-center rounded-xl bg-movexum-morkbla">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/brand/movexum-wordmark-dark.svg" alt="movexum, vit" className="h-6" />
                  </div>
                </div>
                <p className="mt-2 text-[11.5px] text-foreground-subtle">
                  Alltid gemener. Minst 96 px bred och minst 16 px luft runtom.
                </p>
                <ul className="mt-3 space-y-1 text-[12px]">
                  {LOGO_FILES.map((f) => (
                    <li key={f.href}>
                      <a href={f.href} download className="inline-flex items-center gap-1 text-link hover:underline">
                        <Icon name="download" size={12} /> {f.label} · {f.format}
                      </a>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Rubriker</div>
                    <p className="mt-1 font-heading text-[24px] font-semibold text-foreground">Sora</p>
                    <p className="text-[12px] text-foreground-muted">Regular 400, Semi Bold 600, Bold 700</p>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Brödtext</div>
                    <p className="mt-1 text-[24px] text-foreground">Nunito Sans</p>
                    <p className="text-[12px] text-foreground-muted">Regular 400, Medium 500, Semi Bold 600, Bold 700</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
                  {FONT_FILES.map((f) => (
                    <a key={f.href} href={f.href} download className="inline-flex items-center gap-1 text-link hover:underline">
                      <Icon name="download" size={12} /> {f.label}
                    </a>
                  ))}
                  <a
                    href="https://fonts.google.com/specimen/Sora"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-link hover:underline"
                  >
                    Hela familjerna <Icon name="external" size={12} />
                  </a>
                  <span className="text-foreground-subtle">Fria typsnitt (SIL Open Font License).</span>
                </div>
              </Card>
            </div>
            <Card className="lg:col-span-2">
              <h3 className="font-heading text-[14px] font-semibold text-foreground">Färger</h3>
              <div className="mt-3 space-y-3">
                {COLOR_GROUPS.map((g) => (
                  <div key={g.label}>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">{g.label}</div>
                    <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {g.colors.map((c) => (
                        <div key={c.token} className="overflow-hidden rounded-xl border border-default">
                          <div className="h-10" style={{ background: `var(--movexum-${c.token})` }} />
                          <div className="px-2.5 py-2">
                            <div className="text-[12px] font-semibold text-foreground">{c.name}</div>
                            <CopyHex value={c.hex} />
                            <div className="mt-0.5 text-[10.5px] leading-snug text-foreground-subtle">{c.role}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <ResourceSection
            section="varumarke"
            rows={rows('varumarke')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till grafisk manual, logotypfiler i fler format, presskit och bildbank.' : undefined}
          />
        </section>

        {/* Bildbank */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.bildbank}
            title={COMM_RESOURCE_SECTION_META.bildbank.label}
            text={COMM_RESOURCE_SECTION_META.bildbank.description}
          />
          <ResourceSection
            section="bildbank"
            rows={rows('bildbank')}
            canManage={canManage}
            emptyText={
              canManage
                ? 'Ladda upp foton från era kanaler — människor, bolag, event. Utan foton får omslagen en helsvart yta.'
                : 'Inga foton än. Utan foton får omslagen en helsvart yta.'
            }
          />
        </section>

        {/* Mallar */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.mallar}
            title={COMM_RESOURCE_SECTION_META.mallar.label}
            text="Välj en mall — chatten öppnas med rätt agent och en påbörjad fråga. Filen skapas i Movexums profil och sparas i dina Filer."
          />
          {missingAgents > 0 ? (
            <div className="rounded-2xl border border-dashed border-default px-4 py-3 text-[13px] text-foreground-muted">
              {installNote ? <p className="mb-2 text-movexum-morkorange">{installNote}</p> : null}
              {canInstall ? (
                <InstallAgentsButton missing={missingAgents} />
              ) : (
                <p>
                  {missingAgents} av portalens AI-agenter är inte installerade än. De installeras när en administratör
                  eller inkubatorledningen öppnar den här sidan.
                </p>
              )}
            </div>
          ) : null}
          {!canChat ? (
            <p className="text-[12.5px] text-foreground-subtle">Din roll kan läsa portalen men inte köra AI-agenterna.</p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {mallAgents.map((def) => (
              <AgentCard key={def.key} def={def} installed={canChat ? agents.get(def.key) : undefined} canEditAgents={canEditAgents} />
            ))}
          </div>
          <ResourceSection
            section="mallar"
            rows={rows('mallar')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till era egna Office-mallar (.potx, .dotx), signatur och Canva-länkar.' : undefined}
          />
        </section>

        {/* Skriv */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.skriv}
            title="Skriv med AI"
            text="Texter i Movexums ton — omskrivningar, inlägg för sociala medier och underlag till nyhetsbrevet."
          />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {skrivAgents.map((def) => (
              <AgentCard key={def.key} def={def} installed={canChat ? agents.get(def.key) : undefined} canEditAgents={canEditAgents} />
            ))}
          </div>
        </section>

        {/* Kanaler */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.kanaler}
            title={COMM_RESOURCE_SECTION_META.kanaler.label}
            text={COMM_RESOURCE_SECTION_META.kanaler.description}
          />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {marketing ? (
              <ChannelCard
                title="Nyhetsbrev & kampanjer"
                text="Skicka nyhetsbrev och inbjudningar från Movexums egen domän, med mallar och statistik."
                href="/inflode/kampanjer"
                cta="Till Kampanjer"
              />
            ) : null}
            <ChannelCard
              title="Anslagstavlan"
              text="Nyheter och notiser till personalen — eller bara till bolagen."
              href="/hem?flik=anslagstavla"
              cta="Till anslagstavlan"
            />
            {events ? (
              <ChannelCard
                title="Events"
                text="Planera event, bjud in och följ upp med utvärdering."
                href="/inflode/events"
                cta="Till Events"
              />
            ) : null}
            <ChannelCard
              title="Omvärld"
              text="Senaste nytt från Breakit, Sifted, Vinnova, Almi och EIC — underlag till inlägg och nyhetsbrev."
              href="/hem"
              cta="Till Översikt"
            />
          </div>
          <ResourceSection
            section="kanaler"
            rows={rows('kanaler')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till länkar till webben, LinkedIn, kontentkalender och pressrum.' : undefined}
          />
        </section>

        {/* Riktlinjer */}
        <section className="space-y-4">
          <SectionHeading
            id={SECTION_IDS.riktlinjer}
            title={COMM_RESOURCE_SECTION_META.riktlinjer.label}
            text={COMM_RESOURCE_SECTION_META.riktlinjer.description}
          />
          {knowledge ? (
            <Card>
              <h3 className="font-heading text-[14px] font-semibold text-foreground">Lär agenterna er ton</h3>
              <p className="mt-1 text-[12.5px] text-foreground-muted">
                Lägg tonalitetsguide, grafisk manual och några exempeltexter i Kunskapsbasen. Agenterna läser dem före
                varje uppdrag och följer dem före de inbyggda riktlinjerna.
              </p>
              <div className="mt-auto pt-3">
                <Link href="/kunskapsbas" className="inline-flex items-center gap-1 text-[12px] font-semibold text-link hover:underline">
                  Till Kunskapsbasen <Icon name="arrow" size={12} />
                </Link>
              </div>
            </Card>
          ) : null}
          <ResourceSection
            section="riktlinjer"
            rows={rows('riktlinjer')}
            canManage={canManage}
            emptyText={canManage ? 'Lägg till tonalitetsguide, ordlista och skrivregler.' : undefined}
          />
        </section>
      </div>
    </PageShell>
  );
}
