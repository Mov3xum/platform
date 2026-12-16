'use client';

import { useState, useTransition } from 'react';
import { Card, CardHead, Icon } from '@/components/proto';
import { notifyStaffSurveyAction, type SendSurveyState } from '@/lib/actions/surveys';
import { SURVEY_MIN_GROUP, formatStockholmDateTime } from '@platform/shared';

// Skicka en intern enkät till personalen (CLAUDE.md § 72). Notisen går i
// plattformen — klockan och Mina uppgifter — med länk till enkäten. Svaren är
// anonyma, så det går inte att veta vem som svarat: en påminnelse går till alla.

export function StaffSendPanel({
  surveyId,
  isActive,
  sentAt,
  sentCount,
  responses
}: {
  surveyId: string;
  isActive: boolean;
  sentAt: string;
  sentCount: number;
  responses: number;
}) {
  const [state, setState] = useState<SendSurveyState | null>(null);
  const [pending, start] = useTransition();

  function send(force: boolean) {
    const text = force
      ? 'Skicka en påminnelse till hela personalen? Svaren är anonyma, så även de som redan svarat får den.'
      : 'Skicka enkäten till hela personalen? Alla får en notis i plattformen med länk till enkäten.';
    if (!window.confirm(text)) return;
    const fd = new FormData();
    fd.set('id', surveyId);
    if (force) fd.set('force', '1');
    start(async () => {
      try {
        setState(await notifyStaffSurveyAction(fd));
      } catch {
        setState({ ok: false, error: 'Notiserna kunde inte skickas. Försök igen.' });
      }
    });
  }

  return (
    <Card>
      <CardHead label="Skicka till personalen" />
      <div style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div className="mx-t-13">
          {sentAt
            ? `Skickad ${formatStockholmDateTime(sentAt)} till ${sentCount} kollegor. ${responses} svar hittills.`
            : 'Personalen får en notis i plattformen med länk till enkäten. Du kan också dela länken eller QR-koden själv.'}
        </div>
        <div className="mx-t-12 mx-muted">
          Svaren är anonyma och resultatet visas först när minst {SURVEY_MIN_GROUP} har svarat. Eftersom
          ingen vet vem som svarat går en påminnelse till alla.
        </div>
        {!isActive && (
          <div className="mx-t-12" style={{ color: 'var(--movexum-morkorange)' }}>
            Enkäten är stängd. Öppna den för svar under Publicering och spara innan du skickar.
          </div>
        )}
        <div className="mx-flex mx-gap-2 mx-wrap">
          {sentAt ? (
            <button type="button" className="mx-btn" onClick={() => send(true)} disabled={pending || !isActive}>
              <Icon name="send" size={12} /> {pending ? 'Skickar…' : 'Påminn alla'}
            </button>
          ) : (
            <button type="button" className="mx-btn mx-primary" onClick={() => send(false)} disabled={pending || !isActive}>
              <Icon name="send" size={12} /> {pending ? 'Skickar…' : 'Skicka till personalen'}
            </button>
          )}
        </div>
        {state && (
          <div
            role="status"
            className="mx-t-13"
            style={{
              padding: '8px 12px',
              borderRadius: 10,
              background: state.ok ? 'var(--color-canvas-muted)' : 'var(--movexum-pastell-orange)',
              color: state.ok ? 'var(--color-foreground)' : 'var(--movexum-morkorange)'
            }}
          >
            {state.ok ? state.message : state.error}
          </div>
        )}
      </div>
    </Card>
  );
}
