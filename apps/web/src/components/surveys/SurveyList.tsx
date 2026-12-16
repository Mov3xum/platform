import Link from 'next/link';
import { Card, Chip, Icon } from '@/components/proto';
import { SURVEY_KIND_LABEL } from '@platform/shared';
import type { Survey } from '@/lib/surveys/store';
import { SurveyLinkChip } from './SurveyLinkChip';
import { SurveyPublishButton } from './SurveyPublishButton';

// Enkätlistan under Utvärdering — samma rad för enkäter till deltagare och för
// interna enkäter (§ 72). Ren presentation.

export function SurveyList({ surveys, counts }: { surveys: Survey[]; counts: Map<string, number> }) {
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {surveys.map((s) => (
        <Card key={s.id} style={{ padding: 14 }}>
          <div className="mx-flex mx-items-c mx-gap-2 mx-wrap">
            <div style={{ flex: '1 1 260px', minWidth: 0 }}>
              <div className="mx-flex mx-items-c mx-gap-2 mx-wrap">
                <span className="mx-disp mx-fw-6 mx-t-13 mx-truncate">{s.name}</span>
                <Chip mono>{SURVEY_KIND_LABEL[s.kind].toUpperCase()}</Chip>
                {s.is_active ? (
                  <Chip variant="active" mono>
                    ÖPPEN
                  </Chip>
                ) : (
                  <Chip variant="draft" mono>
                    {/* Aldrig publicerad = utkast; "stängd" bara när den har varit öppen. */}
                    {(counts.get(s.id) ?? 0) === 0 && !s.sent_at ? 'UTKAST' : 'STÄNGD'}
                  </Chip>
                )}
              </div>
              <div className="mx-t-12 mx-muted mx-truncate" style={{ marginTop: 4 }}>
                <code className="mx-mono">/u/{s.public_slug}</code> · {s.questions.filter((q) => q.type !== 'section').length} frågor
                {s.description ? ` · ${s.description}` : ''}
              </div>
              {s.link_kind && (
                <div style={{ marginTop: 6 }}>
                  <SurveyLinkChip kind={s.link_kind} id={s.link_id} label={s.link_label} />
                </div>
              )}
            </div>
            <div className="mx-mono mx-t-xs" style={{ textAlign: 'right', flexShrink: 0 }}>
              <div className="mx-fw-6 mx-ink-soft">{counts.get(s.id) ?? 0} svar</div>
            </div>
            <div className="mx-flex mx-items-c mx-gap-2 mx-wrap" style={{ flexShrink: 0 }}>
              <SurveyPublishButton id={s.id} name={s.name} active={s.is_active} />
              <Link href={`/inflode/utvardering/${s.id}?vy=resultat`} className="mx-btn mx-sm">
                Resultat
              </Link>
              <Link href={`/inflode/utvardering/${s.id}`} className="mx-btn mx-sm">
                <Icon name="gear" size={12} /> Redigera
              </Link>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}
