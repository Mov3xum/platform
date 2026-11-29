import 'server-only';
import type PocketBase from 'pocketbase';
import {
  MEETING_KIND_LABELS,
  meetingProtocolCounts,
  meetingProtocolSummary,
  meetingSubjectLabel,
  meetingWallDuration,
  normalizeMeetingCounterpart,
  normalizeMeetingKind,
  normalizeMeetingParticipants,
  splitMeetingNoteBody,
  type MeetingKind
} from '@platform/shared';
import { MEETING_COLLECTION, type MeetingRow } from './access';

/**
 * Mina möten (CLAUDE.md § 34.6) — läsvägen. Allt läses med användarens egen
 * token: `meeting_transcripts` och `user_files` är strikt ägaren-bara, och
 * anteckningarna filtreras på `author` = den inloggade (RLS § 21 gäller
 * ovanpå). Inga nya datavägar — korten visar coachens EGNA möten.
 *
 * Två källor:
 *   1. Arkivet — mötesrader med status `saved` (sparade efter § 34.6), med
 *      protokollet som sammanfattning och länk till anteckningen/filen.
 *   2. Tidigare sparade möten (före arkivet fanns): coachens egna
 *      mötesanteckningar på bolagskort och mötesfiler i Filer, igenkända på
 *      rubriken "Mötesanteckning". Dubbletter mot arkivet tas bort.
 */

export interface MyMeetingCard {
  /** Nyckel för listan (`m:<id>`, `n:<id>`, `f:<id>`). */
  key: string;
  source: 'archive' | 'note' | 'file';
  /** Detaljsidan för arkivet, annars anteckningen/filen direkt. */
  href: string;
  kind: MeetingKind;
  kindLabel: string;
  title: string;
  subject: string;
  /** ISO-datum när mötet hölls (start), annars när det sparades. */
  date: string;
  durationSeconds: number | null;
  participants: string[];
  summary: string;
  decisions: number;
  actions: number;
}

export interface MyMeetingsResult {
  cards: MyMeetingCard[];
  /** Möten som spelats in men inte sparats än (granskas i chatten). */
  unsavedCount: number;
  /** Läsfel per källa (PII-fritt) — visas som banner, aldrig som "inga möten". */
  notices: string[];
}

const ARCHIVE_FIELDS =
  'id,tenant,owner,startup,status,kind,counterpart,title,started_at,ended_at,participants,summary,saved_at,saved_note,saved_file,duration_seconds,created,updated';

function legacyTitle(firstLine: string): string {
  // "Mötesanteckning — Titel (2026-11-01, 45 min)" → "Titel"
  const m = /^#?\s*Mötesanteckning(?:\s+—\s+(.+?))?(?:\s+\(\d{4}-\d{2}-\d{2}[^)]*\))?\s*$/.exec(firstLine.trim());
  return m?.[1]?.trim() ?? '';
}

function legacyDate(text: string, fallback: string): string {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(text.slice(0, 300));
  return m ? `${m[1]}T12:00:00.000Z` : fallback;
}

async function startupNames(pb: PocketBase, tenant: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = Array.from(new Set(ids.filter(Boolean))).slice(0, 200);
  for (let i = 0; i < unique.length; i += 40) {
    const group = unique.slice(i, i + 40);
    const filter = group.map((_, n) => `id = {:id${n}}`).join(' || ');
    const params = Object.fromEntries(group.map((id, n) => [`id${n}`, id]));
    try {
      const res = await pb.collection('startups').getList<{ id: string; name?: string; tenant?: string }>(1, 40, {
        filter: pb.filter(filter, params),
        fields: 'id,name,tenant'
      });
      for (const s of res.items) {
        if (String(s.tenant ?? '') === tenant) out.set(s.id, s.name || '');
      }
    } catch {
      /* namnen är kosmetiska */
    }
  }
  return out;
}

export async function listMyMeetings(
  pb: PocketBase,
  user: { id: string; tenant: string }
): Promise<MyMeetingsResult> {
  const notices: string[] = [];

  const [archiveRes, unsavedRes, notesRes, filesRes] = await Promise.all([
    pb
      .collection(MEETING_COLLECTION)
      .getList<MeetingRow>(1, 200, {
        filter: pb.filter('owner = {:me} && tenant = {:t} && status = "saved"', { me: user.id, t: user.tenant }),
        sort: '-updated',
        fields: ARCHIVE_FIELDS
      })
      .then((r) => r.items, () => null),
    pb
      .collection(MEETING_COLLECTION)
      .getList(1, 1, {
        filter: pb.filter('owner = {:me} && (status = "recording" || status = "ended")', { me: user.id }),
        fields: 'id'
      })
      .then((r) => r.totalItems, () => 0),
    pb
      .collection('notes')
      .getList<{ id: string; startup: string; body: string; created: string }>(1, 100, {
        filter: pb.filter('author = {:me} && body ~ {:q}', { me: user.id, q: 'Mötesanteckning' }),
        sort: '-created',
        fields: 'id,startup,body,created'
      })
      .then((r) => r.items, () => null),
    pb
      .collection('user_files')
      .getList<{ id: string; filename?: string; extracted_text?: string; created: string; tenant?: string }>(1, 60, {
        filter: pb.filter('owner = {:me} && filename ~ {:q}', { me: user.id, q: 'Mötesanteckning' }),
        sort: '-created',
        fields: 'id,filename,extracted_text,created,tenant'
      })
      .then((r) => r.items, () => null)
  ]);

  if (archiveRes === null) notices.push('Sparade möten kunde inte läsas just nu.');
  if (notesRes === null) notices.push('Mötesanteckningar på bolagskort kunde inte läsas just nu.');
  if (filesRes === null) notices.push('Mötesfiler i Filer kunde inte läsas just nu.');

  const archive = (archiveRes ?? []).filter((r) => r.owner === user.id && r.tenant === user.tenant);
  const linkedNotes = new Set(archive.map((r) => r.saved_note).filter(Boolean));
  const linkedFiles = new Set(archive.map((r) => r.saved_file).filter(Boolean));
  const notes = (notesRes ?? []).filter((n) => !linkedNotes.has(n.id));

  const names = await startupNames(pb, user.tenant, [
    ...archive.map((r) => r.startup || ''),
    ...notes.map((n) => n.startup)
  ]);

  const cards: MyMeetingCard[] = [];

  for (const r of archive) {
    const kind = normalizeMeetingKind(r.kind);
    const counterpart = normalizeMeetingCounterpart(r.counterpart);
    const summary = r.summary ?? '';
    const counts = meetingProtocolCounts(summary);
    cards.push({
      key: `m:${r.id}`,
      source: 'archive',
      href: `/mina-moten/${r.id}`,
      kind,
      kindLabel: MEETING_KIND_LABELS[kind],
      title: (r.title || '').trim(),
      subject: meetingSubjectLabel({ kind, startupName: names.get(r.startup || ''), counterpart }),
      date: r.started_at || r.saved_at || r.created || r.updated,
      durationSeconds:
        typeof r.duration_seconds === 'number' && r.duration_seconds > 0
          ? r.duration_seconds
          : meetingWallDuration(r.started_at, r.ended_at),
      participants: normalizeMeetingParticipants(r.participants),
      summary: meetingProtocolSummary(summary),
      decisions: counts.decisions,
      actions: counts.actions
    });
  }

  for (const n of notes) {
    const { main } = splitMeetingNoteBody(n.body);
    const [firstLine = '', ...rest] = main.split('\n');
    if (!/^Mötesanteckning/.test(firstLine.trim())) continue;
    const protocol = rest.join('\n');
    const counts = meetingProtocolCounts(protocol);
    cards.push({
      key: `n:${n.id}`,
      source: 'note',
      href: `/startups/${n.startup}#notes`,
      kind: 'startup',
      kindLabel: MEETING_KIND_LABELS.startup,
      title: legacyTitle(firstLine),
      subject: names.get(n.startup) || 'Bolagskort',
      date: legacyDate(firstLine, n.created),
      durationSeconds: null,
      participants: [],
      summary: meetingProtocolSummary(protocol),
      decisions: counts.decisions,
      actions: counts.actions
    });
  }

  for (const f of filesRes ?? []) {
    if (linkedFiles.has(f.id) || (f.tenant && f.tenant !== user.tenant)) continue;
    const text = f.extracted_text ?? '';
    const transcriptAt = text.indexOf('## Transkript');
    const head = transcriptAt >= 0 ? text.slice(0, transcriptAt) : text;
    const [firstLine = '', meta = '', ...rest] = head.split(/\n\s*\n/);
    const kind: MeetingKind = /Externt möte/.test(meta) ? 'external' : 'internal';
    const titleParts = firstLine.replace(/^#\s*Mötesanteckning\s*—\s*/, '').split(' — ');
    const protocol = rest.filter((b) => !/^Deltagare:/.test(b) && !/^_Genererat/.test(b)).join('\n\n');
    const counts = meetingProtocolCounts(protocol);
    cards.push({
      key: `f:${f.id}`,
      source: 'file',
      href: `/api/files/${encodeURIComponent(f.id)}`,
      kind,
      kindLabel: MEETING_KIND_LABELS[kind],
      title: (titleParts[1] ?? '').trim(),
      subject: (titleParts[0] ?? '').trim() || MEETING_KIND_LABELS[kind],
      date: legacyDate(meta, f.created),
      durationSeconds: null,
      participants: [],
      summary: meetingProtocolSummary(protocol),
      decisions: counts.decisions,
      actions: counts.actions
    });
  }

  cards.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { cards, unsavedCount: unsavedRes, notices };
}

export interface MyMeetingDetail {
  id: string;
  kind: MeetingKind;
  kindLabel: string;
  title: string;
  subject: string;
  startupId?: string;
  date: string;
  durationSeconds: number | null;
  participants: string[];
  protocol: string;
  transcript: string;
  noteId?: string;
  fileId?: string;
  /** Anteckningen/filen finns inte längre (raderad) — kortet lever kvar. */
  sourceMissing: boolean;
}

/** Ett sparat möte med protokoll och transkript (ägaren verifieras av anroparen). */
export async function loadMyMeetingDetail(
  pb: PocketBase,
  row: MeetingRow,
  user: { tenant: string }
): Promise<MyMeetingDetail> {
  const kind = normalizeMeetingKind(row.kind);
  const counterpart = normalizeMeetingCounterpart(row.counterpart);
  let startupName = '';
  let transcript = '';
  let sourceMissing = false;

  if (row.startup) {
    startupName = (await startupNames(pb, user.tenant, [row.startup])).get(row.startup) ?? '';
  }
  if (row.saved_note) {
    try {
      const note = await pb
        .collection('notes')
        .getOne<{ body: string; transcript?: string }>(row.saved_note, { fields: 'body,transcript' });
      transcript = note.transcript?.trim() || splitMeetingNoteBody(note.body).transcript;
    } catch {
      sourceMissing = true;
    }
  } else if (row.saved_file) {
    try {
      const file = await pb
        .collection('user_files')
        .getOne<{ extracted_text?: string }>(row.saved_file, { fields: 'extracted_text' });
      const text = file.extracted_text ?? '';
      const at = text.indexOf('## Transkript');
      if (at >= 0) {
        transcript = text
          .slice(at)
          .replace(/^## Transkript[^\n]*\n/, '')
          .replace(/\n\s*_Genererat med stöd av AI[\s\S]*$/, '')
          .trim();
      }
    } catch {
      sourceMissing = true;
    }
  }

  return {
    id: row.id,
    kind,
    kindLabel: MEETING_KIND_LABELS[kind],
    title: (row.title || '').trim(),
    subject: meetingSubjectLabel({ kind, startupName, counterpart }),
    startupId: row.startup || undefined,
    date: row.started_at || row.saved_at || row.updated,
    durationSeconds:
      typeof row.duration_seconds === 'number' && row.duration_seconds > 0
        ? row.duration_seconds
        : meetingWallDuration(row.started_at, row.ended_at),
    participants: normalizeMeetingParticipants(row.participants),
    protocol: row.summary ?? '',
    transcript,
    noteId: row.saved_note || undefined,
    fileId: row.saved_file || undefined,
    sourceMissing
  };
}
