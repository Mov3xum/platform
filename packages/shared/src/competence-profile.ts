// CLAUDE.md § 29.7 — sidan "Mina kompetenser" (/mina-kompetenser): ren logik
// för profilens fullständighet, grupperingen per nivå och listan över de
// pågående team personen ingår i. Ingen IO — delas av sidan och testerna.

import {
  ACTIVE_MISSION_STATUSES,
  COMPETENCE_LEVELS,
  COMPETENCE_PROFILE_STALE_DAYS,
  competenceProfileStatus,
  missionMembers,
  type CompetenceLevel,
  type MissionLoadRow,
  type UserCompetenceTag
} from './competence-tags';

/** Så många hashtags behövs för att teamförslaget ska ha något att gå på. */
export const COMPETENCE_PROFILE_MIN_TAGS = 3;

export type CompetenceChecklistKey = 'title' | 'tags' | 'depth' | 'bio' | 'interests' | 'fresh';

export interface CompetenceChecklistItem {
  key: CompetenceChecklistKey;
  label: string;
  done: boolean;
  /** Vad som saknas, i klartext. Tom när punkten är klar. */
  hint: string;
  /** Punkter som påverkar teamförslaget direkt. */
  required: boolean;
}

export interface CompetenceProfileInput {
  title: string;
  bio: string;
  tags: readonly UserCompetenceTag[];
  developmentInterests: readonly string[];
  /** När kompetenserna senast sparades (ISO) eller null. */
  updatedAt: string | null;
}

/**
 * Hur komplett profilen är. Obligatoriska punkter (titel, minst tre hashtags,
 * minst en "Stark"/"Expert", aktuell) styr teamförslaget; övriga gör profilen
 * lättare att förstå för kollegor. `percent` räknar alla punkter lika.
 */
export function competenceProfileChecklist(
  input: CompetenceProfileInput,
  now: Date = new Date()
): { items: CompetenceChecklistItem[]; percent: number; requiredDone: boolean } {
  const tagCount = input.tags.length;
  const deep = input.tags.some((t) => t.level === 'strong' || t.level === 'expert');
  const status = competenceProfileStatus(input.updatedAt, tagCount > 0, now);
  const items: CompetenceChecklistItem[] = [
    {
      key: 'title',
      label: 'Yrkestitel',
      done: input.title.trim().length > 0,
      hint: 'Skriv din yrkestitel — den står bredvid ditt namn i teamförslagen.',
      required: true
    },
    {
      key: 'tags',
      label: `Minst ${COMPETENCE_PROFILE_MIN_TAGS} kompetenser`,
      done: tagCount >= COMPETENCE_PROFILE_MIN_TAGS,
      hint:
        tagCount === 0
          ? 'Lägg till dina kompetenser — utan dem föreslås du inte till team.'
          : `Du har ${tagCount}. Lägg till ${COMPETENCE_PROFILE_MIN_TAGS - tagCount} till.`,
      required: true
    },
    {
      key: 'depth',
      label: 'Minst en kompetens på nivån Stark eller Expert',
      done: deep,
      hint: 'Höj nivån på det du kan bäst — nivån avgör vem som föreslås som ansvarig.',
      required: true
    },
    {
      key: 'fresh',
      label: 'Uppdaterad det senaste halvåret',
      done: status === 'fresh',
      hint:
        status === 'stale'
          ? `Senast sparad för mer än ${COMPETENCE_PROFILE_STALE_DAYS} dagar sedan. Gå igenom och spara.`
          : 'Spara profilen så att teamförslagen vet att den är aktuell.',
      required: true
    },
    {
      key: 'bio',
      label: 'Kort om dig',
      done: input.bio.trim().length >= 20,
      hint: 'Några meningar om bakgrund och specialitet hjälper den som sätter ihop teamet.',
      required: false
    },
    {
      key: 'interests',
      label: 'Något du vill utvecklas inom',
      done: input.developmentInterests.length > 0,
      hint: 'Då kan du föreslås som den som lär sig i ett team.',
      required: false
    }
  ];
  const done = items.filter((i) => i.done).length;
  return {
    items: items.map((i) => (i.done ? { ...i, hint: '' } : i)),
    percent: Math.round((done / items.length) * 100),
    requiredDone: items.every((i) => !i.required || i.done)
  };
}

/** Taggarna per nivå, högsta nivån först, i bokstavsordning inom nivån. */
export function competenceTagsByLevel(
  tags: readonly UserCompetenceTag[],
  labelOf: (slug: string) => string = (s) => s
): Array<{ level: CompetenceLevel; tags: UserCompetenceTag[] }> {
  return [...COMPETENCE_LEVELS]
    .reverse()
    .map((level) => ({
      level,
      tags: tags
        .filter((t) => t.level === level)
        .sort((a, b) => labelOf(a.tag).localeCompare(labelOf(b.tag), 'sv'))
    }));
}

/** De hashtags som visas först för kollegor: högsta nivå först, högst `max`. */
export function topCompetenceTags(
  tags: readonly UserCompetenceTag[],
  max = 6,
  labelOf: (slug: string) => string = (s) => s
): UserCompetenceTag[] {
  return competenceTagsByLevel(tags, labelOf)
    .flatMap((g) => g.tags)
    .slice(0, Math.max(0, max));
}

export interface MyTeamRow extends MissionLoadRow {
  id: string;
  title?: string | null;
}

export interface MyTeam {
  id: string;
  title: string;
  status: string;
  leading: boolean;
}

/**
 * De pågående uppdrag personen ingår i — samma medlemsregel och samma
 * statusar som belastningen (`missionMembers`), så listan och "2 av 3 team"
 * räknar samma sak. Ansvarig först, därefter titel.
 */
export function myActiveTeams(rows: readonly MyTeamRow[], userId: string): MyTeam[] {
  if (!userId) return [];
  const out: MyTeam[] = [];
  for (const r of rows) {
    if (!(ACTIVE_MISSION_STATUSES as readonly string[]).includes(r.status)) continue;
    const members = missionMembers(r);
    if (!members.has(userId)) continue;
    out.push({
      id: r.id,
      title: (r.title || '').trim() || 'Namnlöst team',
      status: r.status,
      leading: members.get(userId) === true
    });
  }
  return out.sort(
    (a, b) => Number(b.leading) - Number(a.leading) || a.title.localeCompare(b.title, 'sv')
  );
}
