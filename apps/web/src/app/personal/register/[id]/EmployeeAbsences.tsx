'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { AbsenceView } from '@/lib/hr/views.server';
import { AbsenceRow } from '../../ledighet/LeaveWorkspace';

export function EmployeeAbsences({ absences, today }: { absences: AbsenceView[]; today: string }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  return (
    <ul className="space-y-2">
      {absences.slice(0, 40).map((a) => (
        <AbsenceRow key={a.id} a={a} today={today} compact onChanged={() => startTransition(() => router.refresh())} />
      ))}
    </ul>
  );
}
