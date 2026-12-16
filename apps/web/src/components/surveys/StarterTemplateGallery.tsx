import Link from 'next/link';
import { Icon } from '@/components/proto';
import type { IconName } from '@/components/proto/Icon';
import { addStarterTemplatesAction } from '@/lib/actions/surveys';
import {
  EVENT_TYPE_LABEL,
  SURVEY_QUESTION_TYPE_LABEL,
  SURVEY_STAFF_STARTER_TEMPLATES,
  SURVEY_STARTER_TEMPLATES,
  starterTemplateEventTypes,
  starterTemplateRef,
  type SurveyAudience
} from '@platform/shared';

// Movexums standardmallar (§ 53.3) som galleri under Utvärdering. Ren
// presentation: "Använd" skapar en enkät från mallen, "Lägg till som egen
// mall" kopierar den till tenantens egna mallar så att den kan anpassas.

const LOOK: Record<string, { icon: IconName; tone: string; ink: string }> = {
  frukost: { icon: 'sun', tone: 'var(--movexum-pastell-orange)', ink: 'var(--movexum-morkorange)' },
  workshop: { icon: 'cap', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  pitch: { icon: 'target', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  konferens: { icon: 'people', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  hackathon: { icon: 'bolt', tone: 'var(--movexum-pastell-orange)', ink: 'var(--movexum-morkorange)' },
  kort: { icon: 'zap', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground-muted)' },
  // Interna mallar till personalen (§ 72).
  medarbetarenkat: { icon: 'people', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  puls: { icon: 'zap', tone: 'var(--movexum-pastell-orange)', ink: 'var(--movexum-morkorange)' },
  arbetsmiljo: { icon: 'shield', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  personaldag: { icon: 'sun', tone: 'var(--movexum-pastell-orange)', ink: 'var(--movexum-morkorange)' },
  internutbildning: { icon: 'cap', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground)' },
  introduktion: { icon: 'user', tone: 'var(--color-canvas-muted)', ink: 'var(--color-foreground-muted)' }
};

/**
 * `audience` väljer vilka standardmallar som visas: till deltagare och bolag
 * (en per eventtyp) eller till personalen (§ 72). `canUse` = får användaren
 * skapa enkäter för målgruppen (interna: bara ledningen).
 */
export function StarterTemplateGallery({
  ownTemplateNames,
  audience = 'external',
  canUse = true
}: {
  ownTemplateNames: string[];
  audience?: SurveyAudience;
  canUse?: boolean;
}) {
  const staff = audience === 'staff';
  const all = staff ? SURVEY_STAFF_STARTER_TEMPLATES : SURVEY_STARTER_TEMPLATES;
  const owned = new Set(ownTemplateNames.map((n) => n.trim().toLowerCase()));
  const missing = canUse ? all.filter((t) => !owned.has(t.name.toLowerCase())) : [];

  return (
    <section style={{ marginBottom: 24 }}>
      <div className="mx-flex mx-items-c mx-gap-2" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="mx-disp mx-fw-6" style={{ fontSize: 15 }}>
            {staff ? 'Till personalen' : 'Till deltagare och bolag'}
          </div>
          <div className="mx-t-12 mx-muted">
            {staff
              ? 'Interna enkäter. Bara ledningen ser resultatet, och det visas först när minst fem har svarat.'
              : 'En per typ av aktivitet. Alla har helhetsbetyg och NPS, så resultaten går att jämföra mot målen.'}
          </div>
        </div>
        {missing.length > 0 && (
          <form action={addStarterTemplatesAction}>
            {missing.map((t) => (
              <input key={t.key} type="hidden" name="starter" value={t.key} />
            ))}
            <button type="submit" className="mx-btn mx-sm">
              <Icon name="copy" size={12} /> Lägg till alla som egna mallar ({missing.length})
            </button>
          </form>
        )}
      </div>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {all.map((t) => {
          const look = LOOK[t.key] ?? LOOK.kort!;
          const answerable = t.questions.filter((q) => q.type !== 'section');
          const isOwned = owned.has(t.name.toLowerCase());
          return (
            <article
              key={t.key}
              className="mx-card"
              style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
            >
              <div style={{ background: look.tone, padding: '14px 16px', display: 'flex', gap: 10, alignItems: 'center' }}>
                <span
                  aria-hidden
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    display: 'grid',
                    placeItems: 'center',
                    background: 'var(--color-surface)',
                    color: look.ink
                  }}
                >
                  <Icon name={look.icon} size={17} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="mx-disp mx-fw-6 mx-t-13" style={{ color: look.ink }}>
                    {t.name}
                  </div>
                  <div className="mx-mono mx-t-xs" style={{ color: look.ink, opacity: 0.85 }}>
                    {staff
                      ? 'Personal'
                      : starterTemplateEventTypes(t)
                          .map((e) => EVENT_TYPE_LABEL[e])
                          .join(' · ')}{' '}
                    · {answerable.length} frågor
                  </div>
                </div>
              </div>
              <div style={{ padding: '12px 16px', display: 'grid', gap: 10, flex: 1 }}>
                <div className="mx-t-12 mx-muted" style={{ lineHeight: 1.45 }}>
                  {t.summary}
                </div>
                <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }} className="mx-t-12">
                  {answerable.slice(0, 4).map((q) => (
                    <li key={q.id}>
                      {q.prompt}{' '}
                      <span className="mx-mono mx-t-xs mx-muted">({SURVEY_QUESTION_TYPE_LABEL[q.type].toLowerCase()})</span>
                    </li>
                  ))}
                  {answerable.length > 4 && <li className="mx-muted">+ {answerable.length - 4} till</li>}
                </ol>
              </div>
              <div className="mx-flex mx-gap-2" style={{ padding: '0 16px 14px', flexWrap: 'wrap' }}>
                {!canUse ? (
                  <span className="mx-t-12 mx-muted">Används av ledningen</span>
                ) : (
                  <>
                    <Link
                      href={`/inflode/utvardering/new?${new URLSearchParams({
                        ...(staff ? { malgrupp: 'personal' } : {}),
                        utgang: starterTemplateRef(t.key)
                      })}`}
                      className="mx-btn mx-sm mx-primary"
                    >
                      Använd
                    </Link>
                    {isOwned ? (
                      <span className="mx-t-12 mx-muted mx-flex mx-items-c mx-gap-2">
                        <Icon name="check" size={12} /> Finns som egen mall
                      </span>
                    ) : (
                      <form action={addStarterTemplatesAction}>
                        <input type="hidden" name="starter" value={t.key} />
                        <button type="submit" className="mx-btn mx-sm">
                          <Icon name="copy" size={12} /> Lägg till som egen mall
                        </button>
                      </form>
                    )}
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
