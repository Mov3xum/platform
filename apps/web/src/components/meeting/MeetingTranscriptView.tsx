import { parseMeetingTranscript, type MeetingTranscriptEntry } from '@platform/shared';

/**
 * Mötestranskript som tabell: tid · talare · text (CLAUDE.md § 34.6). Läser
 * det sparade transkriptet (även för hand redigerat) via den rena tolkningen
 * `parseMeetingTranscript`. Ren presentation — ingen state, renderas på servern
 * och i klienten. Talaretiketterna är anonyma ("Talare 1") eller namn som
 * coachen själv satt; ingen röstidentifiering görs (§ 34.4).
 */
export function MeetingTranscriptView({
  transcript,
  entries
}: {
  transcript?: string;
  entries?: MeetingTranscriptEntry[];
}) {
  const rows = entries ?? parseMeetingTranscript(transcript ?? '');
  if (rows.length === 0) {
    return <p className="text-sm text-foreground-subtle">Transkriptet är tomt.</p>;
  }
  const hasTimes = rows.some((r) => r.time);
  const hasSpeakers = rows.some((r) => r.speaker);
  let lastSpeaker: string | undefined;

  return (
    <ol className="divide-y divide-default">
      {rows.map((row, i) => {
        if (row.kind === 'gap') {
          lastSpeaker = undefined;
          return (
            <li key={i} className="py-2 text-xs italic text-movexum-morkorange dark:text-movexum-orange">
              {row.text}
            </li>
          );
        }
        // Upprepa inte samma talare rad efter rad — det gör texten svårläst.
        const showSpeaker = row.speaker && row.speaker !== lastSpeaker;
        lastSpeaker = row.speaker ?? (row.turn ? undefined : lastSpeaker);
        return (
          <li
            key={i}
            className={`grid gap-x-3 py-2 text-sm ${
              hasTimes ? 'grid-cols-[3.75rem_minmax(0,1fr)]' : 'grid-cols-1'
            }`}
          >
            {hasTimes ? (
              <span className="mx-tnum pt-0.5 text-xs text-foreground-subtle">{row.time ?? ''}</span>
            ) : null}
            <div className="min-w-0">
              {showSpeaker ? (
                <p className="text-xs font-semibold text-foreground">{row.speaker}</p>
              ) : hasSpeakers && row.turn ? (
                <p className="text-xs font-semibold text-foreground-subtle">Annan talare</p>
              ) : null}
              <p className="whitespace-pre-wrap leading-relaxed text-foreground-muted">{row.text}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Kort beskrivning av transkriptet för utfällningens rubrik. */
export function describeTranscript(entries: MeetingTranscriptEntry[]): string {
  const lines = entries.filter((e) => e.kind === 'line');
  const speakers = new Set(lines.map((l) => l.speaker).filter(Boolean));
  const last = [...lines].reverse().find((l) => l.time);
  const parts = [`${lines.length} avsnitt`];
  if (speakers.size > 0) parts.push(`${speakers.size} talare`);
  if (last?.time) parts.push(`till ${last.time}`);
  return parts.join(' · ');
}

/**
 * Transkriptet bakom en utfällning — stängd som standard så att protokollet
 * är det man ser på bolagskortet.
 */
export function MeetingTranscriptDetails({
  transcript,
  defaultOpen = false
}: {
  transcript: string;
  defaultOpen?: boolean;
}) {
  const entries = parseMeetingTranscript(transcript);
  if (entries.length === 0) return null;
  return (
    <details className="group rounded-xl border border-default bg-canvas-subtle/40" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-xs font-semibold text-foreground [&::-webkit-details-marker]:hidden">
        <span>
          Transkript <span className="font-normal text-foreground-subtle">· {describeTranscript(entries)}</span>
        </span>
        <span className="text-foreground-subtle transition group-open:rotate-180" aria-hidden>
          ▾
        </span>
      </summary>
      <div className="max-h-[32rem] overflow-y-auto border-t border-default px-3 pb-2">
        <MeetingTranscriptView entries={entries} />
        <p className="pt-2 text-[11px] text-foreground-subtle">
          AI-transkriberat (Voxtral, Mistral — EU). Talaretiketterna är en språklig gissning eller satta av
          coachen — ingen röstigenkänning.
        </p>
      </div>
    </details>
  );
}
