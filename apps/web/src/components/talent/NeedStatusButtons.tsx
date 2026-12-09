'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { TALENT_NEED_STATUS_LABELS, isPrimaryNeedTransition, needTransitionLabel, needTransitionsFor, type TalentNeedStatus } from '@platform/shared';
import { actionErrorMessage } from '@/lib/action-error';
import { deleteTalentNeedAction, setTalentNeedStatusAction } from '@/lib/actions/talent';
import { Notice, btnDanger, btnGhost, btnPrimary, inputClass, labelClass } from './ui';

interface Props {
  needId: string;
  status: TalentNeedStatus;
  party: 'company' | 'staff';
  /** Vart sidan går efter borttagning. */
  afterDelete: string;
}

/**
 * Statusknappar för ett behov (§ 54.6). Vilka steg som visas och vad
 * knapparna heter kommer ur statusmaskinen i `@platform/shared`
 * (`needTransitionsFor`, `needTransitionLabel`) — samma regler som servern
 * prövar. Efter ett klick är alla knappar låsta tills sidan lästs om med
 * den nya statusen, så samma steg inte kan skickas två gånger.
 */
export function NeedStatusButtons({ needId, status, party, afterDelete }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [going, setGoing] = useState<TalentNeedStatus | 'delete' | null>(null);
  const targets = needTransitionsFor(status, party);
  const needsNote = party === 'staff' && targets.includes('draft') && status !== 'closed';

  function go(to: TalentNeedStatus) {
    if (pending) return;
    if (to === 'closed' && !window.confirm('Avsluta behovet? Det syns inte längre för studenter. Ni kan öppna det igen som utkast.')) return;
    setError(null);
    setGoing(to);
    // `router.refresh()` ligger i samma transition: `pending` är sant tills
    // sidan visar den nya statusen (och därmed de nya knapparna).
    start(async () => {
      try {
        const res = await setTalentNeedStatusAction(needId, to, note || undefined);
        if (res.error) setError(res.error);
        else {
          setNote('');
          router.refresh();
        }
      } catch (err) {
        setError(actionErrorMessage(err, 'Kunde inte ändra status.'));
      }
    });
  }

  function remove() {
    if (pending) return;
    if (!window.confirm('Ta bort behovet? Det går inte att ångra.')) return;
    setError(null);
    setGoing('delete');
    start(async () => {
      try {
        const res = await deleteTalentNeedAction(needId);
        if (res.error) setError(res.error);
        else router.push(afterDelete);
      } catch (err) {
        setError(actionErrorMessage(err, 'Kunde inte ta bort behovet.'));
      }
    });
  }

  return (
    <div className="space-y-3">
      {needsNote ? (
        <label className="block">
          <span className={labelClass}>Meddelande till bolaget (valfritt — följer med när ni publicerar eller skickar tillbaka)</span>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className={inputClass} />
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {targets.map((to) => (
          <button
            key={to}
            type="button"
            onClick={() => go(to)}
            disabled={pending}
            className={isPrimaryNeedTransition(status, to) ? btnPrimary : btnGhost}
            title={`Ny status: ${TALENT_NEED_STATUS_LABELS[to]}`}
          >
            {pending && going === to ? 'Vänta…' : needTransitionLabel(status, to, party)}
          </button>
        ))}
        {(party === 'staff' || status === 'draft') && (
          <button type="button" onClick={remove} disabled={pending} className={btnDanger}>
            Ta bort
          </button>
        )}
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
    </div>
  );
}
