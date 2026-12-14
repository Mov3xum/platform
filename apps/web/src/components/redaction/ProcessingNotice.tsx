'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Notice, apiJson, btnGhost } from './ui';

/**
 * Ärendet står på "maskad fil skapas" — antingen pågår det i en annan flik,
 * eller så stängdes fliken innan filen blev klar. Inget är förlorat:
 * maskningarna är sparade och arbetet kan fortsätta.
 */
export function ProcessingNotice({ redactionId }: { redactionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resume() {
    setBusy(true);
    const res = await apiJson(`/api/procurements/redactions/${redactionId}/export`, 'POST', { action: 'cancel' });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else router.refresh();
  }

  return (
    <div className="max-w-xl space-y-3">
      {error && <Notice kind="error">{error}</Notice>}
      <Notice kind="warning">
        En maskad fil höll på att skapas för den här handlingen. Om det pågår i en annan flik: låt den bli klar. Annars
        kan du fortsätta redigera — maskningarna är sparade.
      </Notice>
      <button type="button" className={btnGhost} onClick={resume} disabled={busy}>
        Fortsätt redigera
      </button>
    </div>
  );
}
