import Link from 'next/link';
import {
  SURVEY_MIN_GROUP,
  surveyHeadline,
  surveySegmentQuestions,
  type SurveyAnonymityGate,
  type SurveyAudience,
  type SurveyQuestion,
  type SurveyQuestionStats,
  type SurveyResultFilter,
  type SurveySummary
} from '@platform/shared';
import { Card, Icon } from '@/components/proto';

// Resultatvy (server-komponent, ren presentation av aggregerad statistik).
// Staplar använder brand-tokens; NPS-kritiker renderas i orange (§ 2.3).
// Urvalet (period, kanal, svar på en val-fråga) är ett vanligt GET-formulär —
// sidan läser om resultatet och prövar anonymitetsregeln på servern (§ 72).

function Bar({ label, count, max, total }: { label: string; count: number; max: number; total: number }) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(80px, 180px) 1fr 72px', gap: 10, alignItems: 'center' }}>
      <span className="mx-t-12 mx-truncate" title={label}>
        {label}
      </span>
      <div style={{ height: 10, borderRadius: 99, background: 'var(--mx-paper-2)' }}>
        <div
          style={{
            width: `${max > 0 ? (count / max) * 100 : 0}%`,
            height: '100%',
            borderRadius: 99,
            background: 'var(--color-brand)'
          }}
        />
      </div>
      <span className="mx-mono mx-t-xs mx-muted" style={{ textAlign: 'right' }}>
        {count} · {pct}%
      </span>
    </div>
  );
}

function fmt(n: number): string {
  return n.toLocaleString('sv-SE', { maximumFractionDigits: 1 });
}

function QuestionBlock({ s, index }: { s: SurveyQuestionStats; index: number }) {
  const max = Math.max(0, ...(s.distribution ?? []).map((d) => d.count));
  const scaleMax = s.scaleMax ?? 5;
  return (
    <Card style={{ padding: 16 }}>
      <div className="mx-flex mx-items-c mx-gap-2" style={{ marginBottom: 10 }}>
        <span className="mx-mono mx-t-xs mx-muted">{String(index + 1).padStart(2, '0')}</span>
        <span className="mx-disp mx-fw-6 mx-t-13" style={{ flex: 1 }}>
          {s.prompt}
        </span>
        <span className="mx-mono mx-t-xs mx-muted">{s.answered} svar</span>
      </div>

      {s.nps && s.nps.total > 0 && (
        <div className="mx-flex mx-gap-4 mx-wrap" style={{ marginBottom: 12, alignItems: 'baseline' }}>
          <span className="mx-disp" style={{ fontSize: 34, lineHeight: 1 }}>
            {s.nps.score! > 0 ? '+' : ''}
            {s.nps.score}
          </span>
          <span className="mx-t-12 mx-muted">
            NPS · {s.nps.promoters} förespråkare · {s.nps.passives} passiva ·{' '}
            <span style={{ color: 'var(--movexum-morkorange)' }}>{s.nps.detractors} kritiker</span>
          </span>
        </div>
      )}
      {s.average !== undefined && !s.nps && (
        <div className="mx-disp" style={{ fontSize: 28, marginBottom: 10 }}>
          {fmt(s.average)}
          <span className="mx-t-13 mx-muted">
            {' '}
            / {scaleMax} i snitt{s.type === 'matrix' ? ' över alla påståenden' : ''}
          </span>
        </div>
      )}

      {s.rows && (
        <div style={{ display: 'grid', gap: 8 }}>
          {s.rows.map((r) => (
            <div
              key={r.id}
              style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 1fr) minmax(80px, 200px) 86px', gap: 10, alignItems: 'center' }}
            >
              <span className="mx-t-12">{r.label}</span>
              <div style={{ height: 10, borderRadius: 99, background: 'var(--mx-paper-2)' }}>
                <div
                  style={{
                    width: `${r.average !== undefined ? ((r.average - 1) / Math.max(1, scaleMax - 1)) * 100 : 0}%`,
                    height: '100%',
                    borderRadius: 99,
                    background: 'var(--color-brand)'
                  }}
                />
              </div>
              <span className="mx-mono mx-t-xs mx-muted" style={{ textAlign: 'right' }}>
                {r.average !== undefined ? fmt(r.average) : '–'} · {r.answered} svar
              </span>
            </div>
          ))}
        </div>
      )}

      {s.distribution && (
        <div style={{ display: 'grid', gap: 6 }}>
          {s.distribution.map((d) => (
            <Bar key={d.label} label={d.label} count={d.count} max={max} total={s.answered} />
          ))}
        </div>
      )}

      {s.texts && (
        <div style={{ display: 'grid', gap: 8 }}>
          {s.texts.length === 0 && <span className="mx-muted mx-t-12">Inga svar ännu.</span>}
          {s.texts.map((t, i) => (
            <blockquote
              key={i}
              className="mx-t-13"
              style={{
                margin: 0,
                padding: '8px 12px',
                borderLeft: '3px solid var(--color-brand)',
                background: 'var(--mx-paper-2)',
                whiteSpace: 'pre-wrap'
              }}
            >
              {t}
            </blockquote>
          ))}
        </div>
      )}
    </Card>
  );
}

function Stat({ value, label, hint }: { value: string; label: string; hint?: string }) {
  return (
    <div style={{ minWidth: 120 }}>
      <div className="mx-disp" style={{ fontSize: 30, lineHeight: 1.1 }}>
        {value}
      </div>
      <div className="mx-t-12 mx-fw-6" style={{ marginTop: 4 }}>
        {label}
      </div>
      {hint && <div className="mx-t-xs mx-muted">{hint}</div>}
    </div>
  );
}

function Notice({ tone, children }: { tone: 'warn' | 'info'; children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="mx-t-13"
      style={{
        padding: '10px 12px',
        borderRadius: 10,
        background: tone === 'warn' ? 'var(--movexum-pastell-orange)' : 'var(--mx-paper-2)',
        color: tone === 'warn' ? 'var(--movexum-morkorange)' : 'var(--mx-ink)'
      }}
    >
      {children}
    </div>
  );
}

export function SurveyResults({
  surveyId,
  audience,
  questions,
  summary,
  total,
  selected,
  incomplete,
  gate,
  filter,
  channels
}: {
  surveyId: string;
  audience: SurveyAudience;
  questions: SurveyQuestion[];
  summary: SurveySummary;
  total: number;
  /** Inskick i urvalet (= total utan urval). */
  selected: number;
  incomplete: boolean;
  gate: SurveyAnonymityGate;
  filter: SurveyResultFilter;
  channels: string[];
}) {
  const basePath = `/inflode/utvardering/${surveyId}`;
  const staff = audience === 'staff';
  const filtered = Boolean(filter.from || filter.to || filter.channel || filter.segment);

  if (total === 0) {
    return (
      <Card style={{ padding: 32, textAlign: 'center' }}>
        <div className="mx-disp mx-fw-6" style={{ fontSize: 18, marginBottom: 6 }}>
          Inga svar ännu
        </div>
        <div className="mx-muted mx-t-13">
          {staff
            ? 'Skicka enkäten till personalen eller dela länken. Resultatet visas när minst fem har svarat.'
            : 'Dela länken eller QR-koden så dyker resultaten upp här.'}
        </div>
      </Card>
    );
  }

  const segments = surveySegmentQuestions(questions);
  const headline = gate.ok ? surveyHeadline(summary) : null;
  const exportQuery = new URLSearchParams();
  if (filter.from) exportQuery.set('fran', filter.from);
  if (filter.to) exportQuery.set('till', filter.to);
  if (filter.channel) exportQuery.set('kanal', filter.channel);
  if (filter.segment) exportQuery.set('urval', `${filter.segment.question}|${filter.segment.value}`);
  const exportHref = `/api/inflode/utvardering/${surveyId}/export${exportQuery.size ? `?${exportQuery}` : ''}`;

  return (
    <div style={{ display: 'grid', gap: 12, maxWidth: 920 }}>
      <Card style={{ padding: 14 }}>
        <form method="get" action={basePath} className="mx-flex mx-gap-3 mx-wrap" style={{ alignItems: 'flex-end' }}>
          <input type="hidden" name="vy" value="resultat" />
          <label className="mx-t-12 mx-muted">
            Från
            <input className="mx-input" type="date" name="fran" defaultValue={filter.from ?? ''} />
          </label>
          <label className="mx-t-12 mx-muted">
            Till
            <input className="mx-input" type="date" name="till" defaultValue={filter.to ?? ''} />
          </label>
          {channels.length > 0 && (
            <label className="mx-t-12 mx-muted">
              Kanal
              <select className="mx-input" name="kanal" defaultValue={filter.channel ?? ''}>
                <option value="">Alla kanaler</option>
                {channels.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          )}
          {segments.length > 0 && (
            <label className="mx-t-12 mx-muted" style={{ minWidth: 0, flex: '1 1 220px' }}>
              Bara de som svarade
              <select
                className="mx-input"
                name="urval"
                defaultValue={filter.segment ? `${filter.segment.question}|${filter.segment.value}` : ''}
              >
                <option value="">Alla svar</option>
                {segments.map((q) => (
                  <optgroup key={q.id} label={q.prompt.slice(0, 70)}>
                    {q.values.map((v) => (
                      <option key={v.value} value={`${q.id}|${v.value}`}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          )}
          <button type="submit" className="mx-btn mx-sm mx-primary">
            Visa urval
          </button>
          {filtered && (
            <Link href={`${basePath}?vy=resultat`} className="mx-btn mx-sm">
              Rensa
            </Link>
          )}
          <span style={{ flex: 1 }} />
          {gate.ok && (
            <a href={exportHref} className="mx-btn mx-sm">
              <Icon name="download" size={12} /> Excel
            </a>
          )}
        </form>
      </Card>

      <div className="mx-t-13 mx-muted">
        <strong className="mx-ink-soft">{filtered ? selected : total}</strong> inskick
        {filtered && ` i urvalet av ${total}`}
        {incomplete && ' · visar ett urval (nedre gräns) — för många svar för att räkna alla'}
        {staff && ` · intern enkät, visas från ${SURVEY_MIN_GROUP} svar`}
      </div>

      {!gate.ok ? (
        <Notice tone="warn">{gate.reason}</Notice>
      ) : (
        <>
          {headline && (headline.overall || headline.nps || headline.index !== null) && (
            <Card style={{ padding: 16 }}>
              <div className="mx-flex mx-gap-4 mx-wrap">
                {headline.overall && (
                  <Stat
                    value={`${fmt(headline.overall.average)} / ${headline.overall.scaleMax}`}
                    label="Helhetsbetyg"
                    hint={headline.overall.prompt}
                  />
                )}
                {headline.nps && (
                  <Stat
                    value={`${headline.nps.score > 0 ? '+' : ''}${headline.nps.score}`}
                    label={staff ? 'eNPS' : 'NPS'}
                    hint="Förespråkare minus kritiker"
                  />
                )}
                {headline.index !== null && (
                  <Stat value={String(headline.index)} label="Index 0–100" hint="Medel över matris- och skalfrågor" />
                )}
              </div>
            </Card>
          )}
          {staff && (
            <Notice tone="info">
              Fritextsvaren visas i bokstavsordning, inte i den ordning de kom in. Läs dem som underlag för
              samtal — försök inte lista ut vem som skrivit vad.
            </Notice>
          )}
          {summary.questions.map((s, i) => (
            <QuestionBlock key={s.id} s={s} index={i} />
          ))}
        </>
      )}
    </div>
  );
}
