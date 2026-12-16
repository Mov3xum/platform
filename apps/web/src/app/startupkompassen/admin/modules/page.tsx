import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { PageShell } from '@/components/PageShell';
import { Card, Chip, Icon } from '@/components/proto';
import { getLeadAnalytics, listModules } from '@/lib/compass/store';
import { FLOW_TYPE_LABEL } from '@/lib/compass/types';
import { setModulePublishedAction } from '@/lib/actions/compass';
import { ConfirmSubmitButton } from '@/components/ConfirmSubmitButton';
import { buildKompassTabs } from '../../_tabs';

export const dynamic = 'force-dynamic';

// Kvitto efter Publicera/Avpublicera från raden (setModulePublishedAction
// redirectar hit med ?ok=&module= eller ?error=).
function noticeFromParams(
  params: Record<string, string | string[] | undefined>
): { kind: 'ok' | 'error'; text: string } | null {
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';
  const ok = pick(params.ok);
  const moduleSlug = pick(params.module);
  if (ok === 'published') {
    return {
      kind: 'ok',
      text: `Modulen ${moduleSlug ? `"${moduleSlug}" ` : ''}är publicerad — den publika länken fungerar nu.`
    };
  }
  if (ok === 'unpublished') {
    return {
      kind: 'ok',
      text: `Modulen ${moduleSlug ? `"${moduleSlug}" ` : ''}är avpublicerad — den publika länken är stängd.`
    };
  }
  const err = pick(params.error);
  if (err) return { kind: 'error', text: err.slice(0, 300) };
  return null;
}

export default async function AdminModulesPage({
  searchParams
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  if (!hasRole(user.roles, ['admin', 'incubator_lead', 'coach'])) {
    redirect('/startupkompassen');
  }
  const notice = noticeFromParams(searchParams ? await searchParams : {});
  const pb = await getServerPb();
  const [modules, analytics] = await Promise.all([
    listModules(pb, user.tenant),
    getLeadAnalytics(pb, user.tenant, 365)
  ]);

  const metricsBySlug = new Map(analytics.byModule.map((m) => [m.slug, m]));
  // landing_module lagras som publik slug i de publika flödena — slå ihop
  // mätvärden för bägge sluggarna så korten visar rätt siffror.
  const metricsFor = (m: (typeof modules)[number]) => {
    const a = m.public_slug ? metricsBySlug.get(m.public_slug) : undefined;
    const b = metricsBySlug.get(m.slug);
    if (a && b && a !== b) {
      return {
        total: a.total + b.total,
        accepted: a.accepted + b.accepted,
        converted: a.converted + b.converted
      };
    }
    return a || b;
  };
  const moduleNameById = new Map(modules.map((m) => [m.id, m.name]));
  const tabs = buildKompassTabs();

  return (
    <PageShell
      title="Startupkompassen"
      tabs={tabs}
      meta={
        <span className="text-[12px] text-foreground-subtle">
          Startupkompassen · intag-moduler för startups och inflöde
        </span>
      }
      actions={
        <Link href="/startupkompassen/admin/modules/new" className="mx-btn mx-primary">
          <Icon name="plus" size={13} /> Skapa modul
        </Link>
      }
    >
      <div style={{ marginBottom: 12 }}>
        <h2 className="mx-disp mx-fw-6" style={{ fontSize: 20 }}>
          Startupkompassen
        </h2>
        <div className="mx-muted mx-t-13" style={{ marginTop: 2 }}>
          Formulär, quiz och AI-chattar som fångar inflöde och nya startups.
        </div>
      </div>
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className="mx-t-13 mx-flex mx-items-c mx-gap-2"
          style={{
            marginBottom: 12,
            padding: '10px 12px',
            borderRadius: 10,
            border: `1px solid ${
              notice.kind === 'error' ? 'var(--movexum-morkorange)' : 'var(--color-foreground)'
            }`,
            background:
              notice.kind === 'error'
                ? 'var(--movexum-pastell-orange)'
                : 'var(--color-canvas-muted)',
            color: notice.kind === 'error' ? 'var(--movexum-morkorange)' : 'var(--color-foreground)'
          }}
        >
          <Icon name={notice.kind === 'error' ? 'alert' : 'check'} size={13} />
          <span>{notice.text}</span>
        </div>
      )}

      <Card style={{ padding: 12, marginBottom: 16, background: 'var(--mx-paper-2)' }}>
        <div
          className="mx-flex mx-items-c mx-gap-2 mx-t-12 mx-muted"
          style={{ flexWrap: 'wrap' }}
        >
          <Icon name="shield" size={13} />
          <span>
            Varje modul deployas publikt (oinloggat) på{' '}
            <code className="mx-mono">/m/[publik-slug]</code> med egen QR-kod. Lägg på{' '}
            <code className="mx-mono">?utm_source=&hellip;&amp;utm_campaign=&hellip;</code>{' '}
            för att mäta var leads kommer ifrån.
          </span>
        </div>
      </Card>

      {modules.length === 0 ? (
        <Card style={{ padding: 32, textAlign: 'center' }}>
          <div className="mx-disp mx-fw-6" style={{ fontSize: 18, marginBottom: 8 }}>
            Inga moduler ännu
          </div>
          <div className="mx-muted mx-t-13" style={{ marginBottom: 16 }}>
            Bygg din första intag-modul — välj mellan AI-chatt, formulär eller quiz.
          </div>
          <Link href="/startupkompassen/admin/modules/new" className="mx-btn mx-primary">
            <Icon name="plus" size={13} /> Skapa din första modul
          </Link>
        </Card>
      ) : (
        // minmax(0, 1fr): ett 1fr-spår har min-content som minimum, så
        // nowrap-raderna (slug/beskrivning, rubrik + chips) tvingade annars
        // korten bredare än vyn → sidled-scroll (CLAUDE.md § 35.2).
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
          {modules.map((m) => {
            const metrics = metricsFor(m);
            const nextName = m.next_module ? moduleNameById.get(m.next_module) : undefined;
            const published = Boolean(m.is_active && m.public_url_enabled);
            return (
              <Card key={m.id} style={{ padding: 14, minWidth: 0 }}>
                <div className="mx-flex mx-items-c mx-gap-2" style={{ flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 280px', minWidth: 0 }}>
                    <div className="mx-flex mx-items-c mx-gap-2" style={{ flexWrap: 'wrap' }}>
                      <span
                        className="mx-disp mx-fw-6 mx-t-13 mx-truncate"
                        style={{ minWidth: 0, maxWidth: '100%' }}
                        title={m.name}
                      >
                        {m.name}
                      </span>
                      <Chip variant={m.flow_type === 'chat' ? 'cyan' : 'default'} mono>
                        {FLOW_TYPE_LABEL[m.flow_type].toUpperCase()}
                      </Chip>
                      {m.is_active ? (
                        <Chip variant="active" mono>
                          AKTIV
                        </Chip>
                      ) : (
                        <Chip variant="draft" mono>
                          UTKAST
                        </Chip>
                      )}
                      {m.public_url_enabled && (
                        <Chip variant="cyan" mono>
                          PUBLIK
                        </Chip>
                      )}
                    </div>
                    <div
                      className="mx-t-12 mx-muted mx-truncate"
                      style={{ marginTop: 4 }}
                      title={m.description || undefined}
                    >
                      {/* Den publika delningslänken är det staff faktiskt använder. */}
                      <code className="mx-mono">
                        {m.public_slug ? `/m/${m.public_slug}` : `/startupkompassen/m/${m.slug}`}
                      </code>
                      {nextName ? ` · kedjas vidare till "${nextName}"` : ''}
                      {m.description ? ` · ${m.description}` : ''}
                    </div>
                  </div>
                  {metrics && (
                    <div
                      className="mx-mono mx-t-xs"
                      style={{ textAlign: 'right', flexShrink: 0 }}
                    >
                      <div className="mx-fw-6 mx-ink-soft">{metrics.total} leads</div>
                      <div className="mx-muted">
                        {metrics.accepted} accept. · {metrics.converted} bolag
                      </div>
                    </div>
                  )}
                  <div className="mx-flex mx-gap-2" style={{ flexShrink: 0, flexWrap: 'wrap' }}>
                    {/* Publicera/avpublicera direkt från raden — samma
                        server-action-flöde (RBAC + tenant) som editorn. */}
                    <form action={setModulePublishedAction} style={{ display: 'contents' }}>
                      <input type="hidden" name="id" value={m.id} />
                      {published ? (
                        <>
                          <input type="hidden" name="published" value="" />
                          <ConfirmSubmitButton
                            confirmText={`Avpublicera "${m.name}"? Den publika länken /m/${m.public_slug || ''} slutar fungera tills du publicerar igen. Befintliga leads bevaras.`}
                            className="mx-btn mx-sm"
                          >
                            <Icon name="eye" size={12} /> Avpublicera
                          </ConfirmSubmitButton>
                        </>
                      ) : (
                        <>
                          <input type="hidden" name="published" value="on" />
                          <button
                            type="submit"
                            className="mx-btn mx-sm"
                            title="Aktiverar modulen och öppnar den publika länken /m/…"
                          >
                            <Icon name="globe" size={12} /> Publicera
                          </button>
                        </>
                      )}
                    </form>
                    {m.public_slug && m.is_active && m.public_url_enabled ? (
                      <a
                        href={`/m/${m.public_slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mx-btn mx-sm"
                        title="Kör hela det publika flödet i en ny flik"
                      >
                        <Icon name="spark" size={12} /> Öppna
                      </a>
                    ) : (
                      <Link href={`/startupkompassen/m/${m.slug}`} className="mx-btn mx-sm">
                        Förhandsgranska
                      </Link>
                    )}
                    <Link
                      href={`/startupkompassen/admin/modules/${m.slug}`}
                      className="mx-btn mx-sm mx-primary"
                    >
                      <Icon name="gear" size={12} /> Redigera
                    </Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}
