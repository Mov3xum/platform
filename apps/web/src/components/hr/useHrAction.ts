'use client';

import { useCallback, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { HrApiResult } from '@/lib/hr/client';

/**
 * Ett anrop i taget mot personalmodulens routes: upptaget-läge, felbesked och
 * omläsning av sidan när anropet gått igenom. `run` svarar true när det gick.
 */
export function useHrAction() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = useCallback(
    async (call: () => Promise<HrApiResult>, success?: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      setDone(null);
      const res = await call();
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
        return false;
      }
      if (success) setDone(success);
      startTransition(() => router.refresh());
      return true;
    },
    [router]
  );

  return { busy, error, done, run, setError, setDone };
}
