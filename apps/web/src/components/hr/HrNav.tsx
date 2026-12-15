'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { HrPart } from '@/lib/hr/parts';

/**
 * Navigeringen inom Personal: en rad textflikar, en per del, med en tunn
 * linje under den aktiva. Raden rullar i sidled på smal skärm (utan synlig
 * rullningslist).
 */
export function HrNav({ parts, badges = {} }: { parts: HrPart[]; badges?: Record<string, number> }) {
  const pathname = usePathname();
  const items = [{ key: 'oversikt', href: '/personal', short: 'Översikt', icon: 'home' }, ...parts];
  return (
    <nav aria-label="Delar av Personal" className="mx-scroll-hide -mx-1 mb-8 overflow-x-auto border-b border-default">
      <ul className="flex min-w-max items-center gap-6 px-1">
        {items.map((item) => {
          const active = item.href === '/personal' ? pathname === '/personal' : pathname.startsWith(item.href);
          const badge = badges[item.key] ?? 0;
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-3 pt-1 text-[14px] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
                  active
                    ? 'border-foreground font-semibold text-foreground'
                    : 'border-transparent font-medium text-foreground-muted hover:text-foreground'
                }`}
              >
                {item.short}
                {badge > 0 && (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-foreground px-1.5 text-[11px] font-bold tabular-nums text-foreground-inverse">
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
