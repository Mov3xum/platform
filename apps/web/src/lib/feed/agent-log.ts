import 'server-only';
import type PocketBase from 'pocketbase';
import {
  STUDENT_PROFILE_STATUS_LABELS,
  TALENT_NEED_STATUS_LABELS,
  TALENT_OUTCOME_LABELS,
  isStudentProfileStatus,
  isTalentNeedStatus,
  isTalentOutcome
} from '@platform/shared';

import { escFilter } from '@/lib/pb-filter';
import { ACTIVITY_OUTCOME_LABELS, isActivityOutcome, isOrgPostKind, orgPostHomePath } from '@platform/shared';

/**
 * Samlad händelselogg för aktivitetsfeeden (CLAUDE.md § 32).
 *
 * Läser `agent_actions` — det delade skrivlagrets append-only-audit (§ 16) —
 * och översätter raderna till klickbara feed-poster: årshjulet,
 * Startupkompassen, workshops och bolagsfält-ändringar. Detta är INGEN ny
 * dataväg: läsningen sker med användarens egen token så PB-reglerna gäller
 * (admin/incubator_lead ser tenantens logg, övriga sina egna rader), och
 * before/after-värdena i loggen är redan PII-fria (skrivlagrets ansvar,
 * § 16). Rader för `activities` hoppas över — de syns redan som egna
 * aktivitetsposter i feeden (ingen dubblett).
 */

export interface AgentLogEntry {
  id: string;
  /** Färdigformulerad svensk rubrik ("Ny modul i Startupkompassen: …"). */
  title: string;
  /** Sekundär etikett (datum, fält, flödestyp …). */
  detail?: string;
  /** Vem som utförde åtgärden (visningsnamn, internt). */
  actorName?: string;
  /** true när åtgärden utfördes av AI-agenten i chatten (art. 13-transparens). */
  viaAgent: boolean;
  created: string;
  /** Relativ intern länk — gör raden klickbar. */
  href?: string;
  /** Ikonnamn i `components/proto/Icon`. */
  icon: string;
  /** Källrad i loggen — låter den personliga feeden (§ 32) dedupa direkta rader. */
  collection?: string;
  recordId?: string;
  actionType?: 'create' | 'update' | 'revert';
}

interface AgentActionRow {
  id: string;
  actor_kind?: 'user' | 'agent';
  action_type?: 'create' | 'update' | 'revert';
  collection?: string;
  record_id?: string;
  field?: string;
  after_value?: unknown;
  created: string;
  expand?: { actor?: { display_name?: string; email?: string } };
}

const MONTH_NAMES = [
  'januari',
  'februari',
  'mars',
  'april',
  'maj',
  'juni',
  'juli',
  'augusti',
  'september',
  'oktober',
  'november',
  'december'
];

/** Svenska etiketter för de fält skrivlagret kan ändra. */
const FIELD_LABELS: Record<string, string> = {
  groups: 'grupper',
  question_order: 'frågornas ordning',
  screening_facts: 'de manuella svaren i Bedömning excellens',
  register: 'registeruppgifterna',
  title: 'titeln',
  month: 'månaden',
  day: 'dagen',
  year: 'året',
  tags: 'taggarna',
  category: 'kategorin',
  responsible: 'ansvarig',
  notes: 'anteckningarna',
  next_step: 'nästa steg',
  irl_level: 'IRL-nivån',
  name: 'namnet',
  description: 'beskrivningen',
  intro_message: 'välkomsttexten',
  success_message: 'tacktexten',
  target_audience: 'målgruppen',
  consent_note: 'samtyckestexten',
  flow_type: 'flödestypen',
  status: 'statusen'
};

const FLOW_LABELS: Record<string, string> = {
  chat: 'AI-chatt',
  wizard: 'formulär',
  quiz: 'quiz'
};

/** Anslagstavlans inläggstyper (§ 37). */
const ORG_POST_KIND_LABELS: Record<string, string> = {
  news: 'nyhet',
  notice: 'info',
  instruction: 'instruktion',
  celebration: 'firande',
  training: 'internutbildning'
};

/** Kanban-kolumnernas etiketter (§ 15.7). */
const TASK_COLUMN_LABELS: Record<string, string> = {
  backlog: 'Backlogg',
  open: 'Att göra',
  in_progress: 'Pågår',
  review: 'Granskas',
  blocked: 'Blockerad',
  done: 'Klar'
};

function trunc(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Mål & genomförande på en aktivitet (§ 53.4): koppling till mål eller
 * utfall. Null för alla andra rader (de mappas som förut).
 */
function activityGoalEntry(
  row: { field?: string },
  after: Record<string, unknown>,
  prefix: string,
  href: string
): MappedEntry | null {
  const title = str(after.title);
  const name = title ? `"${title}"` : 'en aktivitet';
  if (row.field === 'outcome_verdict') {
    const outcome = after.outcome;
    return {
      title: isActivityOutcome(outcome)
        ? `${prefix}: ${name} — ${ACTIVITY_OUTCOME_LABELS[outcome].toLowerCase()}`
        : `${prefix}: ${name} öppnades igen`,
      detail: typeof after.attended === 'number' ? `${after.attended} närvarande` : undefined,
      href,
      icon: 'target'
    };
  }
  if (row.field === 'goal_indicators') {
    const count = Array.isArray(after.indicators) ? after.indicators.length : 0;
    return {
      title: `${prefix}: ${name} kopplades till ${count} målindikator${count === 1 ? '' : 'er'}`,
      href,
      icon: 'target'
    };
  }
  return null;
}

function fieldLabel(field?: string): string {
  if (!field) return 'ett fält';
  return FIELD_LABELS[field] ?? field;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Batch-uppslag av rader per id (max 30) med användarens token — RLS gäller.
 * Fail-soft: kan raderna inte läsas returneras en tom map och feed-posten
 * renderas utan namn/länk-berikning.
 */
async function lookupByIds<T extends { id: string }>(
  pb: PocketBase,
  collection: string,
  tenant: string,
  ids: string[],
  fields: string
): Promise<Map<string, T>> {
  const unique = Array.from(new Set(ids.filter(Boolean))).slice(0, 30);
  if (unique.length === 0) return new Map();
  const idFilter = unique.map((id) => `id = "${escFilter(id)}"`).join(' || ');
  try {
    const res = await pb.collection(collection).getList<T>(1, unique.length, {
      filter: `tenant = "${escFilter(tenant)}" && (${idFilter})`,
      fields
    });
    return new Map(res.items.map((r) => [r.id, r]));
  } catch {
    return new Map();
  }
}

interface MappedEntry {
  title: string;
  detail?: string;
  href?: string;
  icon: string;
}

function annualWheelDateDetail(after: Record<string, unknown>): string | undefined {
  const year = Number(after.year);
  if (!Number.isFinite(year)) return undefined;
  const month = Number(after.month);
  if (Number.isFinite(month) && month >= 1 && month <= 12) {
    return `${MONTH_NAMES[month - 1]} ${year}`;
  }
  return String(year);
}

function mapRow(
  row: AgentActionRow,
  moduleById: Map<string, { id: string; slug?: string; name?: string }>,
  startupById: Map<string, { id: string; name?: string }>
): MappedEntry | null {
  const after = asRecord(row.after_value);
  const action = row.action_type ?? 'update';
  // "ändrades"/"togs bort" osv. fungerar oavsett genus — undvik en/ett-fel.
  const changedVerb = action === 'revert' ? 'återställdes' : 'ändrades';

  switch (row.collection) {
    case 'annual_wheel_items': {
      const goalEntry = activityGoalEntry(row, after, 'Årshjulet', '/arshjul');
      if (goalEntry) return goalEntry;
      if (action === 'create') {
        return {
          title: `Ny aktivitet i årshjulet: "${str(after.title) || 'utan titel'}"`,
          detail: annualWheelDateDetail(after),
          href: '/arshjul',
          icon: 'calendar'
        };
      }
      const isTitle = row.field === 'title' && str(row.after_value);
      return {
        title: isTitle
          ? `Årshjulet: "${str(row.after_value)}" ${changedVerb}`
          : `Årshjulet: en aktivitet ${changedVerb}`,
        detail: isTitle ? undefined : fieldLabel(row.field),
        href: '/arshjul',
        icon: 'calendar'
      };
    }

    case 'annual_wheel_categories': {
      const label = str(after.label);
      if (action === 'create') {
        return {
          title: `Ny kategori i årshjulet: "${label || 'utan namn'}"`,
          href: '/arshjul',
          icon: 'calendar'
        };
      }
      if (after.deleted === true) {
        return { title: 'Årshjulet: en kategori togs bort', href: '/arshjul', icon: 'calendar' };
      }
      return {
        title: label
          ? `Årshjulet: kategorin "${label}" ${changedVerb}`
          : `Årshjulet: en kategori ${changedVerb}`,
        href: '/arshjul',
        icon: 'calendar'
      };
    }

    case 'compass_modules': {
      const mod = row.record_id ? moduleById.get(row.record_id) : undefined;
      const name = str(after.name) || mod?.name || '';
      const slug = mod?.slug || str(after.slug);
      const href = slug ? `/startupkompassen/admin/modules/${slug}` : '/startupkompassen/admin/modules';
      if (action === 'create') {
        const flow = FLOW_LABELS[str(after.flow_type)];
        return {
          title: `Ny modul i Startupkompassen: "${name || 'utan namn'}"`,
          detail: flow,
          href,
          icon: 'compass'
        };
      }
      return {
        title: name
          ? `Startupkompassen: modulen "${name}" ${changedVerb}`
          : `Startupkompassen: en modul ${changedVerb}`,
        detail: fieldLabel(row.field),
        href,
        icon: 'compass'
      };
    }

    case 'compass_questions': {
      const moduleId = str(after.module);
      const mod = moduleId ? moduleById.get(moduleId) : undefined;
      const href = mod?.slug ? `/startupkompassen/admin/modules/${mod.slug}` : '/startupkompassen/admin/modules';
      return {
        title: mod?.name
          ? `Ny fråga i modulen "${mod.name}"`
          : 'Ny fråga i en Startupkompass-modul',
        detail: 'Startupkompassen',
        href,
        icon: 'compass'
      };
    }

    case 'surveys': {
      const href = row.record_id ? `/inflode/utvardering/${row.record_id}` : '/inflode/utvardering';
      const name = str(after.name);
      if (action === 'create') {
        return {
          title: `Ny enkät under Utvärdering: "${name || 'utan namn'}"`,
          detail: after.link_label
            ? `följer upp ${str(after.link_label)}`
            : after.audience === 'staff'
              ? 'intern enkät till personalen · opublicerad'
              : 'opublicerad',
          href,
          icon: 'compass'
        };
      }
      if (row.field === 'export') {
        const n = typeof after.exported === 'number' ? after.exported : null;
        return {
          title: name ? `Utvärdering: resultatet för "${name}" exporterades` : 'Utvärdering: ett resultat exporterades',
          detail: n !== null ? `${n} inskick till Excel` : 'Excel',
          href: `${href}?vy=resultat`,
          icon: 'compass'
        };
      }
      if (row.field === 'is_active' && typeof after.is_active === 'boolean') {
        const verb = after.is_active ? 'publicerades' : 'stängdes för svar';
        return {
          title: name ? `Utvärdering: enkäten "${name}" ${verb}` : `Utvärdering: en enkät ${verb}`,
          href,
          icon: 'compass'
        };
      }
      return {
        title: name ? `Utvärdering: enkäten "${name}" ${changedVerb}` : `Utvärdering: en enkät ${changedVerb}`,
        href,
        icon: 'compass'
      };
    }

    case 'workshops': {
      if (action === 'create') {
        return {
          title: `Ny workshop: "${str(after.title) || 'utan titel'}"`,
          detail: after.status === 'draft' ? 'utkast' : undefined,
          href: '/education',
          icon: 'cap'
        };
      }
      return { title: `En workshop ${changedVerb}`, href: '/education', icon: 'cap' };
    }

    case 'startups': {
      const startup = row.record_id ? startupById.get(row.record_id) : undefined;
      const name = startup?.name;
      return {
        title: name
          ? `${name}: ${fieldLabel(row.field)} ${changedVerb}`
          : `Ett bolag: ${fieldLabel(row.field)} ${changedVerb}`,
        href: row.record_id ? `/startups/${row.record_id}` : undefined,
        icon: 'pencil'
      };
    }

    // KTH IRL på bolagskortet (en ny bedömning per tillfälle).
    case 'startup_readiness_assessments': {
      const sid = str(after.startup);
      const name = str(after.startup_name);
      const avg = typeof after.average === 'number' ? after.average : null;
      return {
        title: `${name ? `${name}: ` : ''}ny IRL-bedömning`,
        detail: avg !== null ? `Snitt ${avg.toLocaleString('sv-SE')} av 9` : undefined,
        href: sid ? `/startups/${sid}/utveckling#irl` : undefined,
        icon: 'target'
      };
    }

    // Workshop-tilldelningar skapar redan en egen activities-rad i feeden
    // (skrivlagret speglar UI-flödet) — loggraden vore en dubblett.
    case 'workshop_assignments':
      return null;

    case 'education_document_assignments': {
      const startupId = str(after.startup);
      return {
        title: `Utbildningsdokument tilldelat: "${str(after.document_title) || 'dokument'}"`,
        detail: str(after.startup_name) || undefined,
        href: startupId ? `/startups/${startupId}` : undefined,
        icon: 'doc'
      };
    }

    case 'tasks': {
      if (action === 'create') {
        const startupId = str(after.startup);
        const missionId = str(after.mission);
        const procurementId = str(after.procurement);
        return {
          title: `Nytt kanban-kort: "${trunc(str(after.description), 60) || 'uppgift'}"`,
          href: startupId
            ? `/startups/${startupId}/aktiviteter`
            : missionId
              ? `/uppdrag/${missionId}`
              : procurementId
                ? `/upphandlingar/${procurementId}`
                : '/inkorg',
          icon: 'check'
        };
      }
      const column = TASK_COLUMN_LABELS[str(row.after_value)] ?? str(row.after_value);
      return {
        title: column
          ? `Ett kanban-kort flyttades till ${column}`
          : `Ett kanban-kort ${changedVerb}`,
        href: '/inkorg',
        icon: 'check'
      };
    }

    case 'event_signups': {
      // Inbjudningar (§ 53.5) — bara antal, aldrig mottagare.
      const title = str(after.title);
      const name = title ? `"${title}"` : 'ett event';
      const href = row.record_id ? `/inflode/inbjudningar/${row.record_id}` : '/inflode/inbjudningar';
      if (row.field === 'invitations') {
        return { title: `Inbjudningar till ${name}: ${Number(after.invited) || 0} inbjudna`, href, icon: 'send' };
      }
      if (row.field === 'invitation_removed') {
        return { title: `En inbjudan till ${name} togs bort`, href, icon: 'send' };
      }
      if (row.field === 'invitation_sent' || row.field === 'invitation_reminder') {
        return {
          title: `${row.field === 'invitation_reminder' ? 'Påminnelse' : 'Inbjudan'} skickad till ${name}`,
          detail: `${Number(after.sent) || 0} mejl`,
          href,
          icon: 'send'
        };
      }
      return null;
    }

    case 'incubator_events': {
      const goalEntry = activityGoalEntry(row, after, 'Event', row.record_id ? `/inflode/events/${row.record_id}` : '/inflode/events');
      if (goalEntry) return goalEntry;
      if (row.field === 'details') {
        const changed = Array.isArray(after.changed) ? after.changed.filter((c): c is string => typeof c === 'string') : [];
        return {
          title: `Event: "${str(after.name) || 'utan namn'}" ${changedVerb}`,
          detail: changed.length ? changed.join(', ') : undefined,
          href: row.record_id ? `/inflode/events/${row.record_id}` : '/inflode/events',
          icon: 'calendar'
        };
      }
      const starts = str(after.starts_at);
      return {
        title: `Nytt event: "${str(after.name) || 'utan namn'}"`,
        detail: starts ? new Date(starts).toLocaleString('sv-SE').slice(0, 16) : undefined,
        href: row.record_id ? `/inflode/events/${row.record_id}` : '/inflode/events',
        icon: 'calendar'
      };
    }

    case 'missions': {
      // Team → aktiviteter (§ 29.8): kopplingen ändrades på teamkortet.
      if (row.field === 'activities') {
        const n = (Number(after.wheel_items) || 0) + (Number(after.events) || 0);
        return {
          title: `Team: "${str(after.title) || 'utan titel'}" kopplades till ${n} aktivitet${n === 1 ? '' : 'er'}`,
          detail: Array.isArray(after.activities) ? after.activities.filter(Boolean).slice(0, 4).join(', ') || undefined : undefined,
          href: row.record_id ? `/uppdrag/${row.record_id}` : '/uppdrag',
          icon: 'target'
        };
      }
      const startupName = str(after.startup_name);
      return {
        title: `Nytt uppdrag: "${str(after.title) || 'utan titel'}"`,
        detail: startupName ? `utkast · ${startupName}` : 'utkast',
        href: row.record_id ? `/uppdrag/${row.record_id}` : '/uppdrag',
        icon: 'target'
      };
    }

    case 'de_minimis_stod': {
      const startupId = str(after.startup);
      const belopp = Number(after.belopp_eur);
      return {
        title: `De minimis-stöd registrerat: ${str(after.stodgivare) || 'stödgivare'}`,
        detail: [
          Number.isFinite(belopp) ? `${belopp.toLocaleString('sv-SE')} EUR` : null,
          str(after.startup_name) || null
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
        href: startupId ? `/de-minimis/${startupId}` : '/de-minimis',
        icon: 'shield'
      };
    }

    case 'startup_kpis': {
      const startupId = str(after.startup);
      return {
        title: `KPI registrerad: ${str(after.kpi_name) || 'nyckeltal'}`,
        detail: str(after.startup_name) || undefined,
        href: startupId ? `/startups/${startupId}` : undefined,
        icon: 'graph'
      };
    }

    case 'capital_rounds': {
      const startupId = str(after.startup);
      const amount = Number(after.amount_sek);
      return {
        title: `Kapital registrerat: ${str(after.source) || 'finansiär'}`,
        detail: [
          Number.isFinite(amount) ? `${amount.toLocaleString('sv-SE')} kr` : null,
          str(after.startup_name) || null
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
        href: startupId ? `/startups/${startupId}` : undefined,
        icon: 'graph'
      };
    }

    case 'tool_schedules': {
      const toolId = str(after.tool);
      return {
        title: `Agent schemalagd: ${str(after.tool_name) || 'AI-agent'}`,
        detail: str(after.cron_expression) || undefined,
        href: toolId ? `/toolbox/${toolId}` : '/toolbox',
        icon: 'clock'
      };
    }

    case 'org_posts': {
      const title = str(after.title);
      const kind = str(after.kind);
      const homeHref = isOrgPostKind(kind) ? orgPostHomePath(kind) : '/hem';
      if (action === 'create') {
        return {
          title:
            kind === 'training'
              ? `Ny internutbildning: "${title || 'utan rubrik'}"`
              : kind === 'instruction'
                ? `Ny instruktion: "${title || 'utan rubrik'}"`
                : `Nytt på anslagstavlan: "${title || 'utan rubrik'}"`,
          detail: ORG_POST_KIND_LABELS[kind],
          href: homeHref,
          icon: kind === 'training' ? 'cap' : 'home'
        };
      }
      if (after.deleted === true) {
        return { title: `Anslagstavlan: "${title || 'ett inlägg'}" togs bort`, href: '/hem', icon: 'home' };
      }
      if (row.field === 'pinned') {
        return {
          title: after.pinned === true
            ? `Anslagstavlan: "${title || 'ett inlägg'}" fästes`
            : `Anslagstavlan: "${title || 'ett inlägg'}" lossades`,
          href: '/hem',
          icon: 'home'
        };
      }
      return {
        title: title
          ? `Anslagstavlan: "${title}" ${changedVerb}`
          : `Anslagstavlan: ett inlägg ${changedVerb}`,
        href: '/hem',
        icon: 'home'
      };
    }

    // Målstyrning & verksamhetsplan (§ 42).
    case 'goal_periods': {
      const year = str(after.year);
      const href = year ? `/mal?ar=${year}` : '/mal';
      if (action === 'create') return { title: `Nytt verksamhetsår: ${year || 'år'}`, href, icon: 'target' };
      if (after.deleted === true) {
        return { title: `Verksamhetsår ${year} borttaget`, detail: after.goals ? `${str(after.goals)} mål` : undefined, href: '/mal', icon: 'target' };
      }
      const field = str(row.field);
      if (field === 'year' || field === 'title') {
        return { title: `Verksamhetsår ${year} redigerat`, detail: str(after.title) || undefined, href, icon: 'target' };
      }
      return { title: `Verksamhetsår ${year}: status ${changedVerb}`, detail: str(after.status) || undefined, href, icon: 'target' };
    }
    case 'goals': {
      const year = str(after.year);
      const href = `/mal${year ? `?ar=${year}&` : '?'}mal=${row.record_id ?? ''}`;
      const kindLabel = str(after.kind) === 'personal' ? 'Personligt mål' : 'Mål';
      if (action === 'create') {
        return {
          title: `Nytt ${kindLabel.toLowerCase()}: "${str(after.title) || 'utan titel'}"`,
          detail: str(after.owner_team) || undefined,
          href,
          icon: 'target'
        };
      }
      if (after.deleted === true) {
        return { title: `${kindLabel} "${str(after.title) || ''}" borttaget`, href: year ? `/mal?ar=${year}` : '/mal', icon: 'target' };
      }
      const GOAL_FIELD_LABELS: Record<string, string> = {
        title: 'titel',
        description: 'beskrivning',
        owner_team: 'team',
        focus_area: 'fokusområde',
        kind: 'måltyp',
        owner_user: 'ägare',
        level: 'nivå',
        parent_goal: 'överliggande mål',
        responsible: 'ansvarig',
        subteam: 'delteam'
      };
      const field = str(row.field)
        .split(',')
        .map((f) => GOAL_FIELD_LABELS[f.trim()] ?? f.trim())
        .filter(Boolean)
        .join(', ');
      return { title: `${kindLabel} "${str(after.title) || ''}": ${field || 'fält'} ${changedVerb}`, href, icon: 'target' };
    }
    case 'goal_indicators': {
      const goalId = str(after.goal);
      const href = goalId ? `/mal?mal=${goalId}` : '/mal';
      if (after.deleted === true) {
        return { title: `Indikator "${str(after.label) || 'indikator'}" borttagen`, detail: str(after.goal_title) || undefined, href, icon: 'target' };
      }
      if (action === 'update') {
        return { title: `Indikator "${str(after.label) || 'indikator'}" ${changedVerb}`, detail: str(after.goal_title) || undefined, href, icon: 'target' };
      }
      return {
        title: `Ny indikator: "${str(after.label) || 'indikator'}"`,
        detail: str(after.goal_title) || undefined,
        href,
        icon: 'target'
      };
    }
    case 'goal_status_entries': {
      const status = str(after.status);
      const label: Record<string, string> = { on_track: 'I fas', delayed: 'Försenad', not_started: 'Ej startad', done: 'Klar' };
      const goalId = str(after.goal);
      const year = str(after.year);
      const q = str(after.quarter);
      return {
        title: `Q${q}: "${str(after.indicator_label) || 'indikator'}" → ${label[status] ?? status}`,
        detail: str(after.goal_title) || undefined,
        href: `/mal${year ? `?ar=${year}&q=${q}&` : `?q=${q}&`}mal=${goalId}`,
        icon: 'target'
      };
    }
    // Kontaktboken (§ 45). Aldrig e-post/telefon i loggen — bara namn/organisation.
    case 'contacts': {
      const name = str(after.name) || 'en kontakt';
      const href = row.record_id ? `/kontakter/${row.record_id}` : '/kontakter';
      if (action === 'create') {
        return {
          title: `Ny kontakt i kontaktboken: ${name}`,
          detail: str(after.organization) || undefined,
          href,
          icon: 'user'
        };
      }
      if (after.deleted === true) {
        return { title: `Kontaktboken: ${name} togs bort`, href: '/kontakter', icon: 'user' };
      }
      const field = str(row.field);
      return {
        title: `Kontaktboken: ${name} — ${field ? FIELD_LABELS[field] ?? field : 'uppgifter'} ${changedVerb}`,
        href,
        icon: 'user'
      };
    }
    case 'contact_requests': {
      const name = str(after.contact_name) || 'en kontakt';
      const contactId = str(after.contact);
      const href = contactId ? `/kontakter/${contactId}?request=${row.record_id ?? ''}` : '/kontakter/forfragningar';
      const startupName = str(after.startup_name);
      if (action === 'create') {
        const status = str(after.status);
        return {
          title:
            status === 'approved'
              ? `Kontakt använd: ${name}${startupName ? ` → ${startupName}` : ''}`
              : `Förfrågan om kontakt: ${name}${startupName ? ` → ${startupName}` : ''}`,
          detail: str(after.purpose) || undefined,
          href,
          icon: 'send'
        };
      }
      const value = str(after.value);
      return {
        title:
          value === 'approved'
            ? `Förfrågan godkänd: ${name}${startupName ? ` → ${startupName}` : ''}`
            : value === 'declined'
              ? `Förfrågan avböjd: ${name}`
              : value === 'withdrawn'
                ? `Förfrågan återkallad: ${name}`
                : `Förfrågan om ${name} ${changedVerb}`,
        href,
        icon: value === 'approved' ? 'check' : 'send'
      };
    }
    // Kompetens-hashtags (§ 29.7) — tenantens vokabulär.
    case 'competence_tags': {
      const slug = str(after.slug);
      const tag = slug ? `#${slug}` : 'en hashtag';
      const href = '/installningar/kompetenser';
      if (after.deleted === true) return { title: `Hashtag borttagen: ${tag}`, href, icon: 'trash' };
      if (action === 'create') {
        return {
          title: str(after.status) === 'approved' ? `Hashtag tillagd: ${tag}` : `Hashtag föreslagen: ${tag}`,
          href,
          icon: 'star'
        };
      }
      const field = str(row.field);
      if (field === 'status') {
        return {
          title: str(after.status) === 'approved' ? `Hashtag godkänd: ${tag}` : `Hashtag åter föreslagen: ${tag}`,
          href,
          icon: 'check'
        };
      }
      return { title: `Hashtag ${tag} ${changedVerb}`, href, icon: 'edit3' };
    }
    // Teamtak (§ 29.7) — ledningen ändrade max antal pågående team per person.
    case 'team_cap': {
      const cap = typeof after.max_active_teams_per_person === 'number' ? after.max_active_teams_per_person : null;
      return {
        title: cap ? `Teamtak ändrat till ${cap} pågående team per person` : 'Teamtak återställt till standard',
        href: '/installningar/kompetenser',
        icon: 'people'
      };
    }
    // Impact Navigator (§ 56) — hållbarhetsanalys per bolag.
    case 'sustainability_assessments': {
      const name = str(after.startup_name) || 'bolaget';
      const version = str(after.version);
      const startupId = str(after.startup);
      const href = startupId ? `/impactnavigator/${startupId}` : '/impactnavigator';
      const vLabel = version ? ` (version ${version})` : '';
      if (action === 'create') {
        return { title: `Impact Navigator: ny analys startad för ${name}${vLabel}`, href, icon: 'globe' };
      }
      const field = str(row.field);
      if (field === 'materiality') return { title: `Impact Navigator: väsentlighetsanalys klar för ${name}${vLabel}`, detail: 'Väntar på granskning', href, icon: 'globe' };
      if (field === 'materiality_confirmed') return { title: `Impact Navigator: väsentligheten bekräftad för ${name}${vLabel}`, href, icon: 'check' };
      if (field === 'sufficiency') {
        const q = Number(after.questions);
        return { title: `Impact Navigator: underlaget prövat för ${name}${vLabel}`, detail: q > 0 ? `${q} kompletteringsfrågor` : undefined, href, icon: 'globe' };
      }
      if (field === 'dashboard') {
        return { title: `Impact Navigator: ${after.update === true ? 'uppdaterad slutanalys' : 'slutanalys klar'} för ${name}${vLabel}`, detail: str(after.impact_level) || undefined, href, icon: 'sparkle' };
      }
      return { title: `Impact Navigator: analysen för ${name} ${changedVerb}`, href, icon: 'globe' };
    }
    case 'sustainability_gap_questions': {
      const startupId = str(after.startup);
      return {
        title: `Impact Navigator: kompletteringsfråga ${str(after.status) === 'not_available' ? 'markerad som ej tillgänglig' : 'besvarad'}`,
        detail: str(after.aspect_code) || undefined,
        href: startupId ? `/impactnavigator/${startupId}` : '/impactnavigator',
        icon: 'message'
      };
    }
    case 'sustainability_update_events': {
      const startupId = str(after.startup);
      return {
        title: `Impact Navigator: uppdatering inlämnad för ${str(after.startup_name) || 'bolaget'}`,
        detail: str(after.version) ? `Version ${str(after.version)}` : undefined,
        href: startupId ? `/impactnavigator/${startupId}` : '/impactnavigator',
        icon: 'rotate-ccw'
      };
    }
    case 'sustainability_documents': {
      const startupId = str(after.startup);
      const href = startupId ? `/impactnavigator/${startupId}` : '/impactnavigator';
      if (after.deleted === true) return { title: 'Impact Navigator: underlag borttaget', href, icon: 'trash' };
      return { title: `Impact Navigator: underlag uppladdat för ${str(after.startup_name) || 'bolaget'}`, href, icon: 'upload' };
    }
    // Export Lab (§ 58) — internationaliseringsanalys per bolag.
    case 'export_assessments': {
      const name = str(after.startup_name) || 'bolaget';
      const version = str(after.version);
      const startupId = str(after.startup);
      const href = startupId ? `/exportlab/${startupId}` : '/exportlab';
      const vLabel = version ? ` (version ${version})` : '';
      if (after.deleted === true) return { title: `Export Lab: analysen för ${name} togs bort`, href: '/exportlab', icon: 'trash' };
      if (action === 'create') return { title: `Export Lab: ny exportanalys startad för ${name}${vLabel}`, href, icon: 'compass' };
      const field = str(row.field);
      if (field === 'profile') return { title: `Export Lab: exportprofil klar för ${name}${vLabel}`, detail: 'Marknaderna väntar på granskning', href, icon: 'compass' };
      if (field === 'markets_confirmed') return { title: `Export Lab: marknaderna bekräftade för ${name}${vLabel}`, href, icon: 'check' };
      if (field === 'sufficiency') {
        const q = Number(after.questions);
        return { title: `Export Lab: underlaget prövat för ${name}${vLabel}`, detail: q > 0 ? `${q} kompletteringsfrågor` : undefined, href, icon: 'compass' };
      }
      if (field === 'plan') return { title: `Export Lab: ${after.update === true ? 'uppdaterad exportplan' : 'exportplan klar'} för ${name}${vLabel}`, detail: str(after.readiness) || undefined, href, icon: 'sparkle' };
      return { title: `Export Lab: analysen för ${name} ${changedVerb}`, href, icon: 'compass' };
    }
    case 'export_update_events': {
      const startupId = str(after.startup);
      return { title: `Export Lab: uppdatering inlämnad för ${str(after.startup_name) || 'bolaget'}`, detail: str(after.version) ? `Version ${str(after.version)}` : undefined, href: startupId ? `/exportlab/${startupId}` : '/exportlab', icon: 'rotate-ccw' };
    }
    case 'export_documents': {
      const startupId = str(after.startup);
      const href = startupId ? `/exportlab/${startupId}` : '/exportlab';
      if (after.deleted === true) return { title: 'Export Lab: underlag borttaget', href, icon: 'trash' };
      return { title: `Export Lab: underlag uppladdat för ${str(after.startup_name) || 'bolaget'}`, href, icon: 'upload' };
    }
    // Önskemål & buggar (§ 49) — intern backlog.
    case 'feedback_items': {
      const title = str(after.title) || 'utan rubrik';
      const kindLabel =
        str(after.kind) === 'bug'
          ? 'Bugg'
          : str(after.kind) === 'feature'
            ? 'Önskemål'
            : str(after.kind) === 'change'
              ? 'Ändringsförslag'
              : 'Fråga';
      const areaLabel = str(after.area_label);
      const href = row.record_id ? `/onskemal#kort-${row.record_id}` : '/onskemal';
      if (after.deleted === true) {
        return { title: `${kindLabel} borttaget: "${title}"`, href: '/onskemal', icon: 'trash' };
      }
      if (action === 'create') {
        return {
          title: `${kindLabel} upplagt: "${title}"`,
          detail: areaLabel || undefined,
          href,
          icon: 'help'
        };
      }
      const field = str(row.field);
      if (field === 'answer') {
        return { title: `Svar på "${title}"`, detail: areaLabel || undefined, href, icon: 'message' };
      }
      if (field === 'status') {
        const status = str(after.status);
        const statusTitle =
          status === 'done'
            ? `Klart: "${title}"`
            : status === 'awaiting_feedback'
              ? `Väntar återkoppling: "${title}"`
              : status === 'in_progress'
                ? `Påbörjat: "${title}"`
                : `Återöppnat: "${title}"`;
        return {
          title: statusTitle,
          detail: areaLabel || undefined,
          href,
          icon: status === 'done' ? 'check' : status === 'awaiting_feedback' ? 'eye' : status === 'in_progress' ? 'bolt' : 'help'
        };
      }
      if (field === 'tester') {
        return {
          title: after.has_tester === true ? `Testare utpekad: "${title}"` : `Testare borttagen: "${title}"`,
          detail: areaLabel || undefined,
          href,
          icon: 'user'
        };
      }
      if (field === 'test_note') {
        const result = str(after.test_result);
        return {
          title: result === 'ok' ? `Testat och klart: "${title}"` : `Testat — fungerar inte än: "${title}"`,
          detail: areaLabel || undefined,
          href,
          icon: result === 'ok' ? 'check' : 'alert'
        };
      }
      if (field === 'attachments') {
        const removed = typeof after.removed === 'number' && after.removed > 0;
        return {
          title: removed ? `Bilaga borttagen: "${title}"` : `Bilaga tillagd: "${title}"`,
          detail: areaLabel || undefined,
          href,
          icon: removed ? 'trash' : 'paperclip'
        };
      }
      return { title: `${kindLabel} ${changedVerb}: "${title}"`, detail: areaLabel || undefined, href, icon: 'pencil' };
    }
    case 'goal_import': {
      const created = typeof after.created === 'number' ? after.created : 0;
      const indicators = typeof after.indicators === 'number' ? after.indicators : 0;
      const statuses = typeof after.statuses === 'number' ? after.statuses : 0;
      const year = str(after.year);
      return {
        title: `Mål importerade${year ? ` till ${year}` : ''}: ${created} nya mål, ${indicators} indikatorer${statuses ? `, ${statuses} kvartalsstatusar` : ''}`,
        href: year ? `/mal?ar=${year}` : '/mal',
        icon: 'upload'
      };
    }
    case 'contact_groups': {
      const name = str(after.name) || 'en grupp';
      if (action === 'create') {
        return { title: `Ny grupp i kontaktboken: ${name}`, href: `/kontakter?grupp=${row.record_id ?? ''}`, icon: 'people' };
      }
      if (after.deleted === true) {
        return { title: `Kontaktboken: gruppen ${name} togs bort`, href: '/kontakter/grupper', icon: 'people' };
      }
      const added = typeof after.added === 'number' ? after.added : 0;
      const removed = typeof after.removed === 'number' ? after.removed : 0;
      return {
        title: added
          ? `Kontaktboken: ${added} kontakter lades till i ${name}`
          : removed
            ? `Kontaktboken: ${removed} kontakter togs bort ur ${name}`
            : `Kontaktboken: gruppen ${name} ${changedVerb}`,
        href: `/kontakter?grupp=${row.record_id ?? ''}`,
        icon: 'people'
      };
    }
    // Leads (§ 23, § 65): PII-fritt — aldrig leadets namn, bara vad som hände.
    case 'compass_leads': {
      const href = row.record_id ? `/startupkompassen/leads/${row.record_id}` : '/startupkompassen/leads';
      const status = str(after.status);
      return {
        title: status ? `Ett lead flyttades i uppföljningen (${status})` : 'En anteckning lades till på ett lead',
        href,
        icon: 'compass'
      };
    }
    case 'email_campaigns': {
      const title = str(after.title) || 'en kampanj';
      const href = `/inflode/kampanjer/${row.record_id ?? ''}`;
      if (action === 'create') return { title: `Ny e-postkampanj: ${title}`, href, icon: 'send' };
      if (after.deleted === true) return { title: `E-postkampanjen ${title} togs bort`, href: '/inflode/kampanjer', icon: 'send' };
      switch (row.field) {
        case 'scheduled':
          return { title: `E-postkampanjen ${title} schemalades (${typeof after.recipients === 'number' ? after.recipients : 0} mottagare)`, href, icon: 'send' };
        case 'schedule_cancelled':
          return { title: `Schemaläggningen för ${title} avbröts`, href, icon: 'send' };
        case 'sent': {
          const sent = typeof after.sent === 'number' ? after.sent : 0;
          return { title: `E-postkampanjen ${title} skickades · ${sent} mejl`, href, icon: 'send' };
        }
        case 'test_sent':
          return { title: `Testmejl för ${title} skickades`, href, icon: 'send' };
        default:
          return { title: `E-postkampanjen ${title} ${changedVerb}`, href, icon: 'send' };
      }
    }
    case 'email_suppressions': {
      if (after.deleted === true) return { title: 'En spärr i e-postlistan togs bort', href: '/installningar/e-post', icon: 'shield' };
      return { title: `En adress spärrades för utskick (${str(after.reason) || 'manuellt'})`, href: '/installningar/e-post', icon: 'shield' };
    }
    case 'email_suppression_import': {
      const added = typeof after.added === 'number' ? after.added : 0;
      return { title: `Spärrlista importerad: ${added} nya spärrar`, href: '/installningar/e-post', icon: 'shield' };
    }
    case 'contact_import': {
      const created = typeof after.created === 'number' ? after.created : 0;
      const updated = typeof after.updated === 'number' ? after.updated : 0;
      return {
        title: `Kontakter importerade: ${created} nya, ${updated} uppdaterade`,
        href: '/kontakter',
        icon: 'upload'
      };
    }

    // Upphandlingar & excellens-insatser (§ 39).
    case 'procurements': {
      const href = row.record_id ? `/upphandlingar/${row.record_id}` : '/upphandlingar';
      if (action === 'create') {
        return {
          title: `Ny upphandling: "${str(after.title) || 'utan titel'}"`,
          detail: str(after.supplier) || undefined,
          href,
          icon: 'briefcase'
        };
      }
      const field = str(row.field);
      return {
        title: field
          ? `Upphandling: ${field} ${changedVerb}`
          : `En upphandling ${changedVerb}`,
        detail: field === 'status' ? str(row.after_value) || undefined : undefined,
        href,
        icon: 'briefcase'
      };
    }

    case 'procurement_calloffs': {
      const procurementId = str(after.procurement);
      const startupName = str(after.startup_name);
      const href = procurementId ? `/upphandlingar/${procurementId}` : '/upphandlingar';
      if (action === 'create') {
        return {
          title: `Nytt avrop: ${startupName || 'bolag'}${str(after.procurement_title) ? ` — ${str(after.procurement_title)}` : ''}`,
          detail: str(after.title) || undefined,
          href,
          icon: 'briefcase'
        };
      }
      const field = str(row.field);
      const label =
        field === 'milestone_1_approved_at'
          ? 'Milstolpe 1 godkänd'
          : field === 'milestone_2_approved_at'
            ? 'Milstolpe 2 godkänd'
            : field === 'final_report_received_at'
              ? 'Slutrapport mottagen'
              : field === 'evaluation_score'
                ? 'Avrop utvärderat'
                : field
                  ? `Avrop: ${field} ${changedVerb}`
                  : `Ett avrop ${changedVerb}`;
      return {
        title: startupName ? `${label}: ${startupName}` : label,
        href,
        icon: field === 'evaluation_score' ? 'star' : 'check'
      };
    }

    case 'procurement_rules': {
      const name = str(after.name);
      if (after.deleted === true) {
        return { title: `Uppföljningsregel borttagen: "${name || 'regel'}"`, href: '/upphandlingar/regler', icon: 'gear' };
      }
      return {
        title: action === 'create' ? `Ny uppföljningsregel: "${name || 'regel'}"` : `Uppföljningsregel ${changedVerb}: "${name || 'regel'}"`,
        href: '/upphandlingar/regler',
        icon: 'gear'
      };
    }

    case 'procurement_followups': {
      const created = Number(after.created ?? 0);
      const resolved = Number(after.resolved ?? 0);
      const bits = [
        created > 0 ? `${created} nya uppföljningar` : null,
        resolved > 0 ? `${resolved} auto-stängda` : null
      ].filter(Boolean);
      return {
        title: `Uppföljning: ${str(after.procurement_title) || 'upphandling'}`,
        detail: bits.join(' · ') || undefined,
        href: row.record_id ? `/upphandlingar/${row.record_id}` : '/upphandlingar',
        icon: 'zap'
      };
    }

    // Maskning av anbud (§ 71). Raderna bär bara antal — aldrig titel,
    // filnamn eller anbudsgivare (vilka som lämnat anbud är en skyddad
    // uppgift före tilldelningsbeslutet).
    case 'procurement_redactions': {
      // Fristående ärenden (utan upphandling) ligger under /upphandlingar/maskning.
      const procurementId = str(after.procurement);
      const base = procurementId ? `/upphandlingar/${procurementId}/maskning` : '/upphandlingar/maskning';
      if (after.deleted === true) {
        return { title: 'Ett maskningsärende togs bort', href: base, icon: 'trash' };
      }
      const href = row.record_id ? `${base}/${row.record_id}` : base;
      if (action === 'create') {
        return {
          title: 'En handling lades upp för maskning',
          detail: Number(after.pages) > 0 ? `${Number(after.pages)} sidor` : undefined,
          href,
          icon: 'shield'
        };
      }
      const field = str(row.field);
      if (field === 'output') {
        return {
          title: 'En maskad fil skapades',
          detail: `${Number(after.masks ?? 0)} maskningar · ${Number(after.pages ?? 0)} sidor · kontrollerad`,
          href,
          icon: 'shield'
        };
      }
      if (field === 'shared_with') {
        return { title: 'Åtkomsten till ett maskningsärende ändrades', detail: `${Number(after.shared_count ?? 0)} kollegor`, href, icon: 'shield' };
      }
      if (field === 'keep') {
        return {
          title: after.keep === true ? 'Ett maskningsärende undantogs från gallring' : 'Ett maskningsärende gallras åter automatiskt',
          href,
          icon: 'shield'
        };
      }
      if (field === 'disclosed_at') {
        return { title: 'Utlämnandet av en maskad handling loggades i diariet', href, icon: 'shield' };
      }
      if (field === 'ai_assistant') {
        return {
          title: 'Maskningsassistenten användes med ärendets underlag',
          detail: 'Text ur handlingen eller sekretessbegäran skickades till Mistral (EU) · inget sparas av samtalet',
          href,
          icon: 'sparkle'
        };
      }
      if (field === 'instructions') {
        return {
          title:
            after.cleared === true
              ? 'Instruktionerna till AI:n togs bort ur ett maskningsärende'
              : 'Instruktioner till AI:n sparades i ett maskningsärende',
          href,
          icon: 'pencil'
        };
      }
      if (field === 'claims') {
        return {
          title: after.removed === true ? 'Ett underlag från anbudsgivaren togs bort ur ett maskningsärende' : 'Anbudsgivarens sekretessbegäran lades till i ett maskningsärende',
          href,
          icon: 'shield'
        };
      }
      if (field === 'ai_suggestions') {
        return {
          title: 'Förslag på maskningar hämtades från AI',
          detail: 'Texten skickades till Mistral (EU) · förslagen granskas av en människa',
          href,
          icon: 'sparkle'
        };
      }
      return { title: 'Ett maskningsärende öppnades för ändring', href, icon: 'shield' };
    }

    case 'procurement_documents': {
      const procurementId = str(after.procurement);
      return {
        title: `Upphandlingsunderlag borttaget: "${str(after.filename) || 'dokument'}"`,
        href: procurementId ? `/upphandlingar/${procurementId}` : '/upphandlingar',
        icon: 'doc'
      };
    }

    // Stödcheckar & finansieringsprojekt (§ 46).
    // Bedömning excellens (§ 51.6): körningar på bolagskortet + begäran om komplettering.
    case 'startup_screenings': {
      const name = str(after.startup_name);
      const sid = str(after.startup);
      return {
        title: `${name ? `${name}: ` : ''}bedömning excellens gjord`,
        detail: [str(after.state_aid), str(after.vinnova)].filter(Boolean).join(' · ') || undefined,
        href: sid ? `/startups/${sid}/ekonomi#statsstod` : '/bedomning-excellens',
        icon: 'shield'
      };
    }
    // Ärenden i Bedömning excellens (§ 51.10).
    // Studenter & talang (§ 54) — PII-fritt: rubrik/typ/status, aldrig studentens namn.
    case 'talent_needs': {
      const title = str(after.title) || 'utan rubrik';
      const company = str(after.startup_name);
      const href = row.record_id ? `/talang/behov/${row.record_id}` : '/talang';
      if (after.deleted === true) return { title: `Behov mot studenter borttaget: "${title}"`, href: '/talang', icon: 'trash' };
      if (action === 'create') {
        return { title: `${company ? `${company}: ` : ''}nytt behov mot studenter "${title}"`, detail: isTalentNeedStatus(after.status) ? TALENT_NEED_STATUS_LABELS[after.status] : undefined, href, icon: 'cap' };
      }
      if (row.field === 'status') {
        return { title: `${company ? `${company}: ` : ''}behovet "${title}" — ${(isTalentNeedStatus(after.status) ? TALENT_NEED_STATUS_LABELS[after.status] : 'status').toLowerCase()}`, href, icon: str(after.status) === 'published' ? 'check' : 'cap' };
      }
      return { title: `${company ? `${company}: ` : ''}behovet "${title}" ${changedVerb}`, href, icon: 'cap' };
    }
    case 'talent_interests': {
      const title = str(after.need_title) || 'ett behov';
      const company = str(after.startup_name);
      const href = row.record_id ? '/talang/matchningar' : '/talang';
      if (action === 'create') {
        return { title: `${company ? `${company}: ` : ''}en student föreslogs för "${title}"`, href, icon: 'send' };
      }
      const status = str(after.status);
      const label = status === 'matched' ? 'matchad med en student' : status === 'dialogue' ? 'dialog med en student' : status === 'declined' ? 'en student avböjdes' : `intresse ${changedVerb}`;
      return { title: `${company ? `${company}: ` : ''}"${title}" — ${label}`, detail: isTalentOutcome(after.outcome) ? TALENT_OUTCOME_LABELS[after.outcome] : undefined, href, icon: status === 'matched' ? 'check' : 'cap' };
    }
    case 'student_profiles': {
      if (after.deleted === true) return { title: 'En studentprofil togs bort', href: '/talang/studenter', icon: 'trash' };
      return { title: `En studentprofil — ${(isStudentProfileStatus(after.status) ? STUDENT_PROFILE_STATUS_LABELS[after.status] : 'status').toLowerCase()}`, href: row.record_id ? `/talang/studenter/${row.record_id}` : '/talang/studenter', icon: 'cap' };
    }
    // SPARK – energimatchning (§ 61) — företagsnamn, antal och status; aldrig kontaktpersoner eller fritext.
    case 'spark_interviews': {
      const company = str(after.company_name) || 'ett företag';
      const href = row.record_id ? `/spark/intervjuer/${row.record_id}` : '/spark/intervjuer';
      if (after.deleted === true) return { title: `SPARK: intervjun med ${company} togs bort`, href: '/spark/intervjuer', icon: 'trash' };
      if (row.field === 'applied') {
        return {
          title: `SPARK: ${company} ${after.actor_created === true ? 'lades till i' : 'uppdaterades i'} registret`,
          detail: `${Number(after.needs) || 0} behov · ${Number(after.solutions) || 0} lösningar · ${Number(after.testbeds) || 0} testmiljöer`,
          href,
          icon: 'check'
        };
      }
      if (action === 'create') return { title: `SPARK: ny intervju med ${company}`, href, icon: 'bolt' };
      return { title: `SPARK: intervjun med ${company} ${str(after.status) === 'submitted' ? 'skickades in' : changedVerb}`, href, icon: 'bolt' };
    }
    case 'spark_import':
      return { title: `SPARK: ${Number(after.created) || 0} intervjuer importerades`, detail: `${Number(after.applied) || 0} införda i registret`, href: '/spark/intervjuer', icon: 'upload' };
    case 'spark_actors':
      return { title: `SPARK: aktören ${str(after.name) || ''} ${changedVerb}`.replace(/\s+/g, ' '), href: row.record_id ? `/spark/aktorer/${row.record_id}` : '/spark/aktorer', icon: 'bolt' };
    case 'spark_needs':
    case 'spark_testbeds':
      return { title: `SPARK: status ${changedVerb} på ${row.collection === 'spark_needs' ? `behovet "${str(after.label)}"` : 'en testmiljö'}`, href: '/spark/matchning', icon: 'bolt' };
    case 'spark_solutions': {
      if (row.field === 'ai_suggestion') {
        return { title: `SPARK: AI föreslog TRL och kategori för "${str(after.label)}"`, detail: Number(after.ai_trl) ? `TRL ${Number(after.ai_trl)}` : 'Underlaget räckte inte', href: '/spark/accelerator', icon: 'sparkle' };
      }
      if (row.field === 'accelerator') {
        return { title: `SPARK: "${str(after.label)}" bedömdes inför acceleratorn`, detail: Number(after.trl_assessed) ? `TRL ${Number(after.trl_assessed)}` : undefined, href: '/spark/accelerator', icon: 'star' };
      }
      return { title: `SPARK: status ${changedVerb} på lösningen "${str(after.label)}"`, href: '/spark/matchning?vy=losningar', icon: 'bolt' };
    }
    case 'spark_matches': {
      const href = row.record_id && after.deleted !== true ? `/spark/matchning/${row.record_id}` : '/spark/matchning?vy=tavla';
      if (after.deleted === true) return { title: 'SPARK: en matchning togs bort', href, icon: 'trash' };
      if (action === 'create') {
        return { title: `SPARK: ny matchning föreslagen${str(after.need) && str(after.solution) ? ` — "${str(after.need)}" och "${str(after.solution)}"` : ''}`, href, icon: 'link' };
      }
      if (row.field === 'intro_draft') return { title: 'SPARK: AI skrev ett utkast till introduktion', href, icon: 'sparkle' };
      if (row.field === 'status') return { title: `SPARK: en matchning — ${(str(after.status_label) || 'ny status').toLowerCase()}`, href, icon: str(after.status) === 'completed' ? 'check' : 'link' };
      return { title: `SPARK: en matchning ${changedVerb}`, href, icon: 'link' };
    }
    case 'register_entries': {
      const nr = str(after.designation);
      const href = str(after.case) ? `/diarium/${str(after.case)}` : '/diarium';
      if (action === 'create') return { title: `Diarium: handling ${nr} registrerad manuellt`, href, icon: 'inbox' };
      if (after.voided === true) return { title: `Diarium: handling ${nr} makulerad`, href, icon: 'trash' };
      return { title: `Diarium: sekretessmarkering ${after.secrecy === true ? 'satt' : 'borttagen'} på ${nr}`, href, icon: 'shield' };
    }
    case 'register_cases': {
      const href = row.record_id ? `/diarium/${row.record_id}` : '/diarium';
      return { title: `Diarium: ärende ${str(after.number)} ${str(after.status) === 'closed' ? 'avslutat' : 'öppnat igen'}`, href, icon: str(after.status) === 'closed' ? 'check' : 'inbox' };
    }
    case 'register_disclosures':
      return { title: 'Diarium: ett utlämnande av allmän handling loggades', href: str(after.case) ? `/diarium/${str(after.case)}` : '/diarium?vy=utlamnanden', icon: 'external' };
    case 'record_types':
      return {
        title: `Informationshanteringsplanen: "${str(after.label) || str(after.key)}" ${action === 'create' ? 'lades till' : after.confirmed === true ? 'bekräftades' : 'ändrades'}`,
        href: '/diarium?vy=plan',
        icon: 'doc'
      };
    case 'archive_profiles':
      return { title: 'Arkivbeskrivningen uppdaterades', href: '/diarium?vy=forteckning', icon: 'doc' };
    case 'archive_versions':
      return { title: `Plan och arkivförteckning fastställda som version ${typeof after.version === 'number' ? after.version : ''}`.trim(), href: '/diarium?vy=forteckning', icon: 'check' };
    case 'screening_cases': {
      const name = str(after.subject_name);
      const href = row.record_id ? `/bedomning-excellens?arende=${row.record_id}` : '/bedomning-excellens';
      if (action === 'create') return { title: `${name ? `${name}: ` : ''}ärende i Bedömning excellens skapat`, href, icon: 'shield' };
      const done = str(after.status) === 'done';
      return { title: `${name ? `${name}: ` : ''}ärende i Bedömning excellens ${done ? 'klarmarkerat' : 'öppnat igen'}`, href, icon: done ? 'check' : 'shield' };
    }
    case 'screening_requests': {
      const name = str(after.startup_name);
      const to = str(after.recipient_kind) === 'coach' ? 'coachen' : 'bolaget';
      const href = row.record_id ? `/komplettering/${row.record_id}` : '/bedomning-excellens';
      if (after.closed === true) return { title: `${name ? `${name}: ` : ''}begäran om komplettering avslutad`, href, icon: 'check' };
      if (action === 'create') {
        return {
          title: `${name ? `${name}: ` : ''}begäran om komplettering till ${to}`,
          detail: typeof after.items === 'number' ? `${after.items} punkter` : undefined,
          href,
          icon: 'send'
        };
      }
      return {
        title: `${name ? `${name}: ` : ''}komplettering besvarad`,
        detail: typeof after.answered === 'number' ? `${after.answered} av ${after.items ?? '?'} punkter` : undefined,
        href,
        icon: 'check'
      };
    }
    case 'support_check_types': {
      const title = str(after.title);
      if (after.deleted === true) return { title: `Checktyp borttagen: "${title || 'checktyp'}"`, href: '/checkar/typer', icon: 'check' };
      return {
        title: action === 'create' ? `Ny checktyp: "${title || 'checktyp'}"` : `Checktyp ${changedVerb}${row.field ? ` (${fieldLabel(str(row.field))})` : ''}`,
        href: row.record_id ? `/checkar/typer/${row.record_id}` : '/checkar/typer',
        icon: 'check'
      };
    }
    case 'support_check_applications': {
      const href = row.record_id ? `/checkar/${row.record_id}` : '/checkar';
      const startupName = str(after.startup_name);
      const who = startupName ? `${startupName}: ` : '';
      if (action === 'create') {
        return { title: `${who}ny ansökan om ${str(after.check_type_title) || 'stödcheck'}`, detail: str(after.title) || undefined, href, icon: 'check' };
      }
      const field = str(row.field);
      if (field === 'status') {
        const status = str(after.status);
        const label: Record<string, string> = {
          submitted: 'Ansökan inskickad och signerad',
          changes_requested: 'Komplettering begärd',
          under_review: 'Under bedömning',
          approved: `Stödcheck beviljad${typeof after.approved_amount_sek === 'number' ? ` ${Math.round(after.approved_amount_sek).toLocaleString('sv-SE')} kr` : ''}`,
          rejected: 'Ansökan avslagen',
          paid: `Stödcheck utbetald${typeof after.paid_amount_sek === 'number' ? ` ${Math.round(after.paid_amount_sek).toLocaleString('sv-SE')} kr` : ''}`,
          closed: 'Stödcheck avslutad',
          withdrawn: 'Ansökan återkallad'
        };
        return {
          title: `${who}${label[status] ?? `status ${changedVerb}`}`,
          detail: str(after.project_title) || undefined,
          href,
          icon: status === 'approved' || status === 'paid' ? 'shield' : 'check'
        };
      }
      const fieldTitle: Record<string, string> = {
        coach_statement: 'Coachutlåtande lämnat',
        controller_statement: 'Controllerutlåtande lämnat',
        assessment_score: 'Ansökan bedömd',
        funding: 'Finansiering satt',
        final_report_received_at: 'Slutrapport mottagen',
        draft: 'Ansökan uppdaterad'
      };
      return { title: `${who}${fieldTitle[field] ?? `ansökan ${changedVerb}`}`, href, icon: 'check' };
    }
    case 'support_check_comments': {
      const appId = str(after.application);
      return {
        title: `${str(after.startup_name) ? `${str(after.startup_name)}: ` : ''}${action === 'create' ? (after.visible_to_applicant ? 'kompletteringspunkt' : 'intern kommentar') : 'punkt ' + changedVerb}`,
        href: appId ? `/checkar/${appId}#kommentarer` : '/checkar',
        icon: 'message'
      };
    }
    case 'support_check_documents': {
      const appId = str(after.application);
      return {
        title: after.deleted === true ? `Bilaga borttagen: "${str(after.filename) || 'fil'}"` : `${str(after.startup_name) ? `${str(after.startup_name)}: ` : ''}bilaga uppladdad — ${str(after.filename) || 'fil'}`,
        href: appId ? `/checkar/${appId}` : '/checkar',
        icon: 'doc'
      };
    }
    case 'support_check_rules': {
      const name = str(after.name);
      if (after.deleted === true) return { title: `Uppföljningsregel borttagen: "${name || 'regel'}"`, href: '/checkar/regler', icon: 'gear' };
      return { title: action === 'create' ? `Ny uppföljningsregel (stödcheckar): "${name || 'regel'}"` : `Uppföljningsregel ${changedVerb}: "${name || 'regel'}"`, href: '/checkar/regler', icon: 'gear' };
    }
    case 'support_check_followups': {
      const created = Number(after.created ?? 0);
      const resolved = Number(after.resolved ?? 0);
      const bits = [created > 0 ? `${created} nya uppföljningar` : null, resolved > 0 ? `${resolved} auto-stängda` : null].filter(Boolean);
      return {
        title: `Uppföljning: ${str(after.startup_name) || 'stödcheck'}${str(after.application_title) ? ` — ${str(after.application_title)}` : ''}`,
        detail: bits.join(' · ') || undefined,
        href: row.record_id ? `/checkar/${row.record_id}` : '/checkar',
        icon: 'zap'
      };
    }
    case 'event_rules': {
      const name = str(after.name);
      if (after.deleted === true) return { title: `Eventrutin borttagen: "${name || 'steg'}"`, href: '/inflode/events/rutiner', icon: 'gear' };
      return {
        title: action === 'create' ? `Ny eventrutin: "${name || 'steg'}"` : `Eventrutin ${changedVerb}: "${name || 'steg'}"`,
        href: '/inflode/events/rutiner',
        icon: 'gear'
      };
    }
    case 'content_items': {
      const title = str(after.title);
      const field = str(row.field);
      if (after.deleted === true) return { title: `Tips borttaget ur nyhetsbrevsinkorgen: "${title || 'tips'}"`, href: '/kommunikation/nyhetsbrev', icon: 'inbox' };
      if (field === 'campaign') return { title: `${Number(after.attached ?? 0)} poster kopplades till ett nyhetsbrev`, href: row.record_id ? `/inflode/kampanjer/${row.record_id}` : '/kommunikation/nyhetsbrev', icon: 'inbox' };
      if (field === 'used') return { title: `Nyhetsbrevet skickat — ${Number(after.used ?? 0)} poster använda`, href: row.record_id ? `/inflode/kampanjer/${row.record_id}` : '/kommunikation/nyhetsbrev', icon: 'send' };
      if (field === 'status') {
        const status = str(after.status);
        const verb = status === 'picked' ? 'valdes till nästa nummer' : status === 'dismissed' ? 'avfärdades' : 'lades tillbaka i inkorgen';
        return { title: `Nyhetsbrevstips ${verb}: "${title || 'tips'}"`, href: '/kommunikation/nyhetsbrev', icon: 'inbox' };
      }
      const source = str(after.source);
      return {
        title: source === 'startup' ? `Tips från ett bolag till nyhetsbrevet: "${title || 'tips'}"` : `Nytt underlag till nyhetsbrevet: "${title || 'tips'}"`,
        href: row.record_id ? `/kommunikation/nyhetsbrev#tips-${row.record_id}` : '/kommunikation/nyhetsbrev',
        icon: 'inbox'
      };
    }
    case 'event_followups': {
      const created = Number(after.created ?? 0);
      const resolved = Number(after.resolved ?? 0);
      const bits = [created > 0 ? `${created} nya steg` : null, resolved > 0 ? `${resolved} auto-stängda` : null].filter(Boolean);
      return {
        title: `Checklista: ${str(after.event_name) || 'event'}`,
        detail: bits.join(' · ') || undefined,
        href: row.record_id ? `/inflode/events/${row.record_id}` : '/inflode/events',
        icon: 'calendar'
      };
    }
    case 'funding_projects': {
      const title = str(after.title);
      if (after.deleted === true) return { title: `Finansieringsprojekt borttaget: "${title || 'projekt'}"`, href: '/projekt', icon: 'graph' };
      return {
        title: action === 'create' ? `Nytt finansieringsprojekt: "${title || 'projekt'}"` : `Finansieringsprojekt ${changedVerb}${row.field ? ` (${fieldLabel(str(row.field))})` : ''}`,
        href: row.record_id ? `/projekt/${row.record_id}` : '/projekt',
        icon: 'graph'
      };
    }
    case 'funding_work_packages': {
      const projectId = str(after.project);
      const label = `${str(after.code) ? `${str(after.code)} ` : ''}${str(after.title) || 'arbetspaket'}`;
      return {
        title: after.deleted === true ? `Arbetspaket borttaget: ${label}` : action === 'create' ? `Nytt arbetspaket: ${label}` : `Arbetspaket ${changedVerb}: ${label}`,
        detail: str(after.project_title) || undefined,
        href: projectId ? `/projekt/${projectId}` : '/projekt',
        icon: 'graph'
      };
    }

    case 'notes': {
      const startupId = str(after.startup);
      return {
        title: str(after.startup_name)
          ? `Ny anteckning: ${str(after.startup_name)}`
          : 'Ny anteckning på ett bolagskort',
        href: startupId ? `/startups/${startupId}` : undefined,
        icon: 'doc'
      };
    }

    // Kommunikationsportalen (§ 62): material och installerade AI-agenter.
    case 'comm_resources': {
      const title = str(after.title) || 'material';
      // PNG-versionen av en logotyp (§ 66) är en teknisk följd av uppladdningen
      // — den loggas för spårbarhet men är ingen nyhet i flödet.
      if (after.png_version === true) return null;
      if (after.deleted === true) {
        return { title: `Kommunikationsportalen: "${title}" togs bort`, href: '/kommunikation', icon: 'trash' };
      }
      return {
        title:
          action === 'create'
            ? `Kommunikationsportalen: "${title}" lades till`
            : `Kommunikationsportalen: "${title}" ${changedVerb}`,
        detail: str(after.section_label) || undefined,
        href: '/kommunikation',
        icon: action === 'create' ? 'upload' : 'pencil'
      };
    }
    case 'tools': {
      if (str(after.source) !== 'kommunikationsportalen') return null;
      return {
        title: `AI-agent installerad: ${str(after.name) || 'kommunikationsagent'}`,
        detail: 'Kommunikationsportalen',
        href: row.record_id ? `/toolbox/${row.record_id}` : '/kommunikation',
        icon: 'bolt'
      };
    }

    // 'activities' (dubblett av feedens egna rader) och okända kollektioner
    // hoppas över — nya kollektioner läggs till medvetet med etikett + länk.
    default:
      return null;
  }
}

/**
 * Hämtar de senaste raderna ur `agent_actions` och mappar dem till klickbara
 * feed-poster. Fail-soft: varje fel ger en tom lista i stället för att fälla
 * sidan (samma princip som övriga feed-källor).
 */
export async function loadAgentLogEntries(
  pb: PocketBase,
  tenant: string,
  perPage = 60,
  opts: {
    /** Bara rader där denna användare är actor (den personliga loggen på `/chatt`). */
    actorId?: string;
  } = {}
): Promise<AgentLogEntry[]> {
  let rows: AgentActionRow[] = [];
  try {
    const res = await pb.collection('agent_actions').getList<AgentActionRow>(1, perPage, {
      filter: opts.actorId
        ? pb.filter('tenant = {:tenant} && actor = {:actor}', { tenant, actor: opts.actorId })
        : pb.filter('tenant = {:tenant}', { tenant }),
      sort: '-created',
      expand: 'actor'
    });
    rows = res.items;
  } catch {
    return [];
  }

  // Berika med namn/sluggar i två batchade uppslag (RLS via användartoken).
  const moduleIds: string[] = [];
  const startupIds: string[] = [];
  for (const row of rows) {
    if (row.collection === 'compass_modules' && row.record_id) moduleIds.push(row.record_id);
    if (row.collection === 'compass_questions') {
      const moduleId = str(asRecord(row.after_value).module);
      if (moduleId) moduleIds.push(moduleId);
    }
    if (row.collection === 'startups' && row.record_id) startupIds.push(row.record_id);
  }
  const [moduleById, startupById] = await Promise.all([
    lookupByIds<{ id: string; slug?: string; name?: string }>(
      pb,
      'compass_modules',
      tenant,
      moduleIds,
      'id,slug,name'
    ),
    lookupByIds<{ id: string; name?: string }>(pb, 'startups', tenant, startupIds, 'id,name')
  ]);

  const entries: AgentLogEntry[] = [];
  for (const row of rows) {
    const mapped = mapRow(row, moduleById, startupById);
    if (!mapped) continue;
    const actor = row.expand?.actor;
    entries.push({
      id: row.id,
      title: mapped.title,
      detail: mapped.detail,
      actorName: actor?.display_name || actor?.email || undefined,
      viaAgent: row.actor_kind === 'agent',
      created: row.created,
      href: mapped.href,
      icon: mapped.icon,
      collection: row.collection,
      recordId: row.record_id,
      actionType: row.action_type
    });
  }
  return entries;
}
