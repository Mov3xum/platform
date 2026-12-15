import Link from 'next/link';

// Utvärderingens egna sidor (CLAUDE.md § 72): en motor, tre sidor. Enkäter till
// deltagare och bolag, interna enkäter till personalen, och mallarna båda
// utgår från.

export type SurveySection = 'externa' | 'personal' | 'mallar';

const ITEMS: { id: SurveySection; label: string; href: string }[] = [
  { id: 'externa', label: 'Deltagare och bolag', href: '/inflode/utvardering' },
  { id: 'personal', label: 'Personal', href: '/inflode/utvardering/personal' },
  { id: 'mallar', label: 'Mallar', href: '/inflode/utvardering/mallar' }
];

export function SurveySectionNav({
  active,
  counts = {}
}: {
  active: SurveySection | null;
  counts?: Partial<Record<SurveySection, number>>;
}) {
  return (
    <nav aria-label="Utvärdering" className="mx-flex mx-gap-2 mx-wrap" style={{ marginBottom: 16 }}>
      {ITEMS.map((item) => {
        const on = item.id === active;
        const n = counts[item.id];
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={on ? 'page' : undefined}
            className={`mx-btn mx-sm${on ? ' mx-primary' : ''}`}
          >
            {item.label}
            {typeof n === 'number' && <span className="mx-mono mx-t-xs"> {n}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
