'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { deleteSavedMeetingAction } from '@/lib/actions/meetings';
import { actionErrorMessage } from '@/lib/action-error';

/** Tar bort kortet ur Mina möten — anteckningen/filen finns kvar. */
export function DeleteMeetingButton({ meetingId }: { meetingId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (
            !window.confirm(
              'Ta bort mötet ur Mina möten? Anteckningen på bolagskortet eller filen i Filer finns kvar.'
            )
          ) {
            return;
          }
          setError(null);
          start(async () => {
            try {
              const res = await deleteSavedMeetingAction(meetingId);
              if (res.error) setError(res.error);
              else router.push('/mina-moten');
            } catch (err) {
              setError(actionErrorMessage(err, 'Kunde inte ta bort mötet.'));
            }
          });
        }}
        className="rounded-full px-3 py-1.5 text-sm font-medium text-movexum-morkorange transition hover:bg-movexum-pastell-orange disabled:opacity-50"
      >
        {pending ? 'Tar bort…' : 'Ta bort ur Mina möten'}
      </button>
      {error ? <span className="text-xs text-movexum-morkorange">{error}</span> : null}
    </span>
  );
}
