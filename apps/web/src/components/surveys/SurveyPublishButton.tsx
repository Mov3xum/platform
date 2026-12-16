'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setSurveyPublishedAction } from '@/lib/actions/surveys';
import { actionErrorMessage } from '@/lib/action-error';

// Publicera/stäng en enkät direkt i listan under Utvärdering. Servern prövar
// behörigheten; knappen är bara en genväg till samma val som i byggaren.

export function SurveyPublishButton({ id, name, active }: { id: string; name: string; active: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    const next = !active;
    const question = next
      ? `Publicera "${name}"? Enkäten blir öppen för svar på sin länk. Gå igenom frågorna i byggaren först om du inte har gjort det.`
      : `Stänga "${name}"? Länken tar inte emot fler svar.`;
    if (!window.confirm(question)) return;
    setError(null);
    startTransition(async () => {
      try {
        const res = await setSurveyPublishedAction({ id, publish: next, confirmed: true });
        if (!res.ok) setError(res.error);
        else router.refresh();
      } catch (err) {
        setError(actionErrorMessage(err, 'Det gick inte att ändra enkäten. Försök igen.'));
      }
    });
  }

  return (
    <>
      {error && (
        <span role="alert" className="mx-t-12" style={{ color: 'var(--movexum-morkorange)' }}>
          {error}
        </span>
      )}
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        className={active ? 'mx-btn mx-sm' : 'mx-btn mx-sm mx-primary'}
      >
        {pending ? (active ? 'Stänger…' : 'Publicerar…') : active ? 'Stäng' : 'Publicera'}
      </button>
    </>
  );
}
