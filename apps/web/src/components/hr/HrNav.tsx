'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/proto/Icon';
import type { HrPart } from '@/lib/hr/parts';

/**
 * Navigeringen inom Personal: en rad knappar med ikon, en per del. Raden
 * rullar i sidled på smal skärm. Aktiv del markeras med brandfärg.
 */
export function HrNav({ parts, badges = {} }: { parts: HrPart[]; badges?: Record<string, number> }) {
  const pathname = usePathname();
  const items = [{ key: 'oversikt', href: '/personal', short: 'Översikt', icon: 'home' }, ...parts];
  return (
    <nav
      aria-label="Delar av Personal"
      className="-mx-1 mb-6 overflow-x-auto pb-1 [scrollbar-width:none] sm:overflow-visible [&::-webkit-scrollbar]:hidden"
    >
      {/* Mobil: en rad som sveps i sidled (utan synlig scrollbar). Från sm: radbryts — ingen horisontell scroll. */}
      <ul className="flex min-w-max items-center gap-1.5 px-1 sm:min-w-0 sm:flex-wrap">
        {items.map((item) => {
          const active = item.href === '/personal' ? pathname === '/personal' : pathname.startsWith(item.href);
          const badge = badges[item.key] ?? 0;
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-[13px] font-semibold transition focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila ${
                  active
                    ? 'border-brand bg-brand text-brand-foreground'
                    : 'border-default bg-surface text-foreground-muted hover:border-strong hover:text-foreground'
                }`}
              >
                <Icon name={item.icon} size={15} stroke={1.8} />
                {item.short}
                {badge > 0 && (
                  <span
                    className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ${
                      active ? 'bg-brand-foreground text-brand' : 'bg-brand text-brand-foreground'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
