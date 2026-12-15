'use client';

import { useMemo, useState } from 'react';
import {
  HOME_WINDOW_OPTIONS,
  buildHomeTimeline,
  homeWindowLabel,
  type HomeAgendaItem,
  type HomeWindowDays
} from '@platform/shared';
import type { HomeAgendaEntry } from '@/lib/home/types';
import { HomeTimelineStrip } from './HomeTimeline';
import { Panel, Segmented } from './insights/Panel';

/**
 * Kalendern på Översikt (CLAUDE.md § 37.1/§ 37.7): årshjulet och
 * eventkalendern som band på en dagslinjal. Servern läser alltid 30 dagar;
 * fönstret (7 · 14 · månad) byts här utan ny sidladdning. Datum kommer som
 * nycklar (ÅÅÅÅ-MM-DD) och görs om till lokala datum i webbläsaren.
 */

function toDate(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function HomeCalendar({
  entries,
  todayKey,
  initialDays
}: {
  entries: HomeAgendaEntry[];
  todayKey: string;
  initialDays: HomeWindowDays;
}) {
  const [days, setDays] = useState<HomeWindowDays>(initialDays);
  const items = useMemo<HomeAgendaItem[]>(
    () =>
      entries.map((e) => ({
        id: e.id,
        title: e.title,
        start: toDate(e.startKey),
        end: e.endKey ? toDate(e.endKey) : undefined,
        allDay: e.source !== 'event',
        source: e.source,
        href: e.href,
        meta: e.source === 'event' ? [e.time, e.meta].filter(Boolean).join(' · ') : e.meta
      })),
    [entries]
  );
  const timeline = useMemo(() => buildHomeTimeline(items, toDate(todayKey), days), [items, todayKey, days]);

  return (
    <Panel
      eyebrow="Kalender"
      title={homeWindowLabel(days)}
      href="/arshjul"
      linkLabel="Årshjulet"
      actions={
        <>
          <span className="hidden items-center gap-3 text-[11.5px] text-foreground-subtle md:flex">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-2 rounded-full bg-brand" />
              Årshjulet
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-2 rounded-full bg-movexum-lila dark:bg-movexum-ljuslila" />
              Event
            </span>
          </span>
          <Segmented
            size="sm"
            label="Kalenderfönster"
            value={days}
            onChange={setDays}
            options={HOME_WINDOW_OPTIONS.map((d) => ({ value: d, label: d === 30 ? 'Månad' : `${d} dagar` }))}
          />
        </>
      }
    >
      <HomeTimelineStrip timeline={timeline} />
    </Panel>
  );
}
