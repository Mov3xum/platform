'use client';

import { useMemo, useState } from 'react';
import {
  isSurveyQuestionVisible,
  splitSurveyPages,
  surveyScaleMax,
  type SurveyAnswers,
  type SurveyAnswerValue,
  type SurveyMatrixAnswer,
  type SurveyQuestion
} from '@platform/shared';

// Publik enkät-renderare (CLAUDE.md § 47, § 72). Avsnitt delar enkäten i sidor,
// villkor (`show_if`) visar och döljer frågor efter tidigare svar. Servern
// validerar om allt — klienten är aldrig säkerhetsgränsen.

const ACCENT = 'var(--mx-accent, var(--movexum-morkbla))';

function ScaleButtons({
  from,
  to,
  value,
  onChange,
  labels,
  label
}: {
  from: number;
  to: number;
  value?: number;
  onChange: (n: number) => void;
  labels?: [string, string];
  /** Tillgängligt namn när skalan saknar egen legend (matrisens rader). */
  label?: string;
}) {
  const nums = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="radiogroup" aria-label={label}>
        {nums.map((n) => {
          const on = value === n;
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(n)}
              className="mx-mono"
              style={{
                minWidth: 40,
                height: 40,
                borderRadius: 10,
                border: `1px solid ${on ? ACCENT : 'var(--mx-line)'}`,
                background: on ? ACCENT : 'var(--mx-paper)',
                color: on ? 'var(--color-brand-foreground, #fff)' : 'var(--mx-ink)',
                cursor: 'pointer',
                fontSize: 14,
                fontWeight: 600
              }}
            >
              {n}
            </button>
          );
        })}
      </div>
      {labels && (labels[0] || labels[1]) && (
        <div
          className="mx-t-xs mx-muted"
          style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 6 }}
        >
          <span>{labels[0]}</span>
          <span style={{ textAlign: 'right' }}>{labels[1]}</span>
        </div>
      )}
    </div>
  );
}

function OptionRow({
  selected,
  onClick,
  children,
  multi
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
  multi?: boolean;
}) {
  return (
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onClick}
      style={{
        textAlign: 'left',
        padding: '11px 14px',
        borderRadius: 12,
        border: `1px solid ${selected ? ACCENT : 'var(--mx-line)'}`,
        background: selected ? 'var(--mx-paper-2)' : 'var(--mx-paper)',
        color: 'var(--mx-ink)',
        cursor: 'pointer',
        fontSize: 13,
        fontWeight: selected ? 600 : 500,
        display: 'flex',
        gap: 10,
        alignItems: 'center'
      }}
    >
      <span
        aria-hidden
        style={{
          width: 16,
          height: 16,
          borderRadius: multi ? 4 : 99,
          border: `1.5px solid ${selected ? ACCENT : 'var(--mx-line)'}`,
          background: selected ? ACCENT : 'transparent',
          flexShrink: 0
        }}
      />
      {children}
    </button>
  );
}

function MatrixInput({
  question,
  value,
  onChange
}: {
  question: SurveyQuestion;
  value: SurveyMatrixAnswer;
  onChange: (v: SurveyMatrixAnswer | undefined) => void;
}) {
  const max = surveyScaleMax(question);
  const low = question.low_label || '';
  const high = question.high_label || '';
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      {(low || high) && (
        <div className="mx-t-xs mx-muted" style={{ marginBottom: 4 }}>
          1 = {low || 'lägst'} · {max} = {high || 'högst'}
        </div>
      )}
      {(question.rows ?? []).map((row, i) => (
        <div
          key={row.id}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 10,
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 0',
            borderTop: i === 0 ? '0' : '1px solid var(--mx-line)'
          }}
        >
          <span className="mx-t-13" style={{ flex: '1 1 240px', minWidth: 0 }}>
            {row.label}
          </span>
          <ScaleButtons
            from={1}
            to={max}
            value={value[row.id]}
            label={row.label}
            onChange={(n) => onChange({ ...value, [row.id]: n })}
          />
        </div>
      ))}
    </div>
  );
}

export function SurveyInput({
  question,
  value,
  onChange
}: {
  question: SurveyQuestion;
  value?: SurveyAnswerValue;
  onChange: (v: SurveyAnswerValue | undefined) => void;
}) {
  switch (question.type) {
    case 'section':
      return null;
    case 'rating':
      return (
        <ScaleButtons
          from={1}
          to={5}
          value={typeof value === 'number' ? value : undefined}
          onChange={onChange}
          labels={['Mycket dåligt', 'Utmärkt']}
        />
      );
    case 'nps':
      return (
        <ScaleButtons
          from={0}
          to={10}
          value={typeof value === 'number' ? value : undefined}
          onChange={onChange}
          labels={['Inte alls sannolikt', 'Mycket sannolikt']}
        />
      );
    case 'scale':
      return (
        <ScaleButtons
          from={1}
          to={surveyScaleMax(question)}
          value={typeof value === 'number' ? value : undefined}
          onChange={onChange}
          labels={[question.low_label || '', question.high_label || '']}
        />
      );
    case 'matrix':
      return (
        <MatrixInput
          question={question}
          value={value && typeof value === 'object' && !Array.isArray(value) ? value : {}}
          onChange={onChange}
        />
      );
    case 'yes_no':
      return (
        <div style={{ display: 'flex', gap: 8 }}>
          {(['yes', 'no'] as const).map((v) => (
            <div key={v} style={{ flex: 1 }}>
              <OptionRow selected={value === v} onClick={() => onChange(v)}>
                {v === 'yes' ? 'Ja' : 'Nej'}
              </OptionRow>
            </div>
          ))}
        </div>
      );
    case 'choice':
      return (
        <div style={{ display: 'grid', gap: 8 }}>
          {(question.choices ?? []).map((c) => (
            <OptionRow key={c} selected={value === c} onClick={() => onChange(c)}>
              {c}
            </OptionRow>
          ))}
        </div>
      );
    case 'multi_choice': {
      const arr = Array.isArray(value) ? value : [];
      return (
        <div style={{ display: 'grid', gap: 8 }}>
          {(question.choices ?? []).map((c) => (
            <OptionRow
              key={c}
              multi
              selected={arr.includes(c)}
              onClick={() =>
                onChange(arr.includes(c) ? arr.filter((x) => x !== c) : [...arr, c])
              }
            >
              {c}
            </OptionRow>
          ))}
        </div>
      );
    }
    case 'short_text':
      return (
        <input
          className="mx-input"
          maxLength={200}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'long_text':
      return (
        <textarea
          className="mx-textarea"
          rows={4}
          maxLength={2000}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

/** Saknar den obligatoriska frågan ett svar? En matris kräver alla rader. */
function isMissing(q: SurveyQuestion, v: SurveyAnswerValue | undefined): boolean {
  if (!q.required || q.type === 'section') return false;
  if (v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length < (q.rows ?? []).length;
  return typeof v === 'string' && v.trim() === '';
}

export function SurveyRunner({
  slug,
  questions,
  thankYou,
  preview = false
}: {
  slug: string;
  questions: SurveyQuestion[];
  thankYou: string;
  /** Förhandsgranskning i byggaren — inget skickas. */
  preview?: boolean;
}) {
  const [answers, setAnswers] = useState<SurveyAnswers>({});
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channel = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('utm_source') || '';
  }, []);

  const pages = useMemo(() => splitSurveyPages(questions), [questions]);
  const pageIndex = Math.min(page, Math.max(0, pages.length - 1));
  const current = pages[pageIndex] ?? [];
  const isLast = pageIndex >= pages.length - 1;

  // Svar på frågor som dolts av ett villkor räknas inte (servern gör samma sak).
  const visibleAnswers = useMemo(() => {
    const out: SurveyAnswers = {};
    for (const q of questions) {
      if (q.type === 'section' || !isSurveyQuestionVisible(q, out)) continue;
      const v = answers[q.id];
      if (v !== undefined) out[q.id] = v;
    }
    return out;
  }, [questions, answers]);

  // Löpande numrering över de frågor som faktiskt visas.
  const numbers = useMemo(() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const q of questions) {
      if (q.type === 'section' || !isSurveyQuestionVisible(q, visibleAnswers)) continue;
      map.set(q.id, ++n);
    }
    return map;
  }, [questions, visibleAnswers]);

  const set = (id: string, v: SurveyAnswerValue | undefined) =>
    setAnswers((prev) => {
      const next = { ...prev };
      if (v === undefined) delete next[id];
      else next[id] = v;
      return next;
    });

  function firstMissing(list: SurveyQuestion[]): SurveyQuestion | undefined {
    return list.find((q) => isSurveyQuestionVisible(q, visibleAnswers) && isMissing(q, visibleAnswers[q.id]));
  }

  function toTop() {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const missing = firstMissing(current);
    if (missing) {
      setError(
        missing.type === 'matrix'
          ? `Svara på alla påståenden under "${missing.prompt}".`
          : `Frågan "${missing.prompt}" är obligatorisk.`
      );
      return;
    }
    if (!isLast) {
      setPage(pageIndex + 1);
      toTop();
      return;
    }
    if (preview) {
      setDone(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/public/u/${encodeURIComponent(slug)}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: visibleAnswers, channel })
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Något gick fel.');
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Något gick fel.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div style={{ textAlign: 'center', padding: '24px 0' }}>
        <div className="mx-disp mx-fw-6" style={{ fontSize: 20, marginBottom: 8 }}>
          {thankYou}
        </div>
        {preview && (
          <button
            type="button"
            className="mx-btn mx-sm"
            onClick={() => {
              setDone(false);
              setAnswers({});
              setPage(0);
            }}
          >
            Börja om förhandsgranskningen
          </button>
        )}
      </div>
    );
  }

  const shown = current.filter((q) => q.type === 'section' || isSurveyQuestionVisible(q, visibleAnswers));

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 26 }}>
      {pages.length > 1 && (
        <div>
          <div className="mx-t-xs mx-muted mx-mono" style={{ marginBottom: 6 }}>
            Sida {pageIndex + 1} av {pages.length}
          </div>
          <div
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={pages.length}
            aria-valuenow={pageIndex + 1}
            style={{ height: 4, borderRadius: 99, background: 'var(--mx-paper-2)' }}
          >
            <div
              style={{
                width: `${((pageIndex + 1) / pages.length) * 100}%`,
                height: '100%',
                borderRadius: 99,
                background: ACCENT,
                transition: 'width 200ms ease'
              }}
            />
          </div>
        </div>
      )}
      {shown.map((q) =>
        q.type === 'section' ? (
          <div key={q.id}>
            <h2 className="mx-disp mx-fw-6" style={{ fontSize: 18, margin: 0 }}>
              {q.prompt}
            </h2>
            {q.help && (
              <p className="mx-muted mx-t-13" style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>
                {q.help}
              </p>
            )}
          </div>
        ) : (
          <fieldset key={q.id} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 10, minWidth: 0 }}>
            <legend className="mx-disp mx-fw-6" style={{ fontSize: 15, marginBottom: 2 }}>
              <span className="mx-muted mx-mono mx-t-xs" style={{ marginRight: 8 }}>
                {String(numbers.get(q.id) ?? 0).padStart(2, '0')}
              </span>
              {q.prompt}
              {q.required && <span aria-label="obligatorisk"> *</span>}
            </legend>
            {q.help && (
              <div className="mx-muted mx-t-12" style={{ marginTop: -4, whiteSpace: 'pre-wrap' }}>
                {q.help}
              </div>
            )}
            <SurveyInput question={q} value={answers[q.id]} onChange={(v) => set(q.id, v)} />
          </fieldset>
        )
      )}
      {error && (
        <div
          role="alert"
          className="mx-t-13"
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--movexum-pastell-orange)',
            color: 'var(--movexum-morkorange)'
          }}
        >
          {error}
        </div>
      )}
      <div className="mx-flex mx-gap-2 mx-wrap">
        {pageIndex > 0 && (
          <button
            type="button"
            className="mx-btn"
            onClick={() => {
              setError(null);
              setPage(pageIndex - 1);
              toTop();
            }}
          >
            Tillbaka
          </button>
        )}
        <button type="submit" className="mx-btn mx-primary" disabled={busy}>
          {!isLast ? 'Nästa' : busy ? 'Skickar…' : preview ? 'Skicka (förhandsgranskning)' : 'Skicka in'}
        </button>
      </div>
    </form>
  );
}
