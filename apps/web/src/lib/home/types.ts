import type {
  DailySeries,
  HomeGoalsSummary,
  ProgramStagesOverview
} from '@platform/shared';

/**
 * Det som Översiktens diagram ritas av (CLAUDE.md § 37.7) — färdigräknat på
 * servern, bara räknare och etiketter. Ren typmodul (delas av servern och
 * klientkomponenterna). `null` betyder "visas inte": användaren når inte
 * modulen, eller källan kunde inte läsas (då finns en rad i `notices`).
 */

export interface HomePortfolio {
  /** Alla bolag i underlaget (alla statusar). */
  total: number;
  active: number;
  /** Aktiva bolag i inkubation, prescale eller acceleration. */
  inProgram: number | null;
  /** Programstegen räknas på AKTIVA bolag. */
  stages: ProgramStagesOverview;
}

export interface HomeTask {
  id: string;
  title: string;
  /** Hela dygn till förfallodatum (negativt = försenad); null utan datum. */
  dueDiff: number | null;
  dueLabel: string | null;
  startupName?: string;
  href: string;
}

export interface HomeTasks {
  /** Öppna uppgifter jag äger (kan vara fler än listan visar). */
  open: number | null;
  overdue: number;
  dueToday: number;
  items: HomeTask[];
}

export interface HomeInsightsData {
  /** Idag, ÅÅÅÅ-MM-DD (svensk kalender). */
  today: string;
  leads: DailySeries | null;
  advances: DailySeries | null;
  /** Aktiviteter kring bolagen per dag. */
  pulse: DailySeries | null;
  portfolio: HomePortfolio | null;
  goals: HomeGoalsSummary | null;
  /** true när användaren når Måluppföljning men inget verksamhetsår finns. */
  goalsEmpty: boolean;
  tasks: HomeTasks | null;
  /** PII-fria rader om källor som inte kunde läsas eller kapades. */
  notices: string[];
}

/** En post i kalendern, med datum som nycklar (ÅÅÅÅ-MM-DD) så den kan skickas till klienten. */
export interface HomeAgendaEntry {
  id: string;
  title: string;
  startKey: string;
  endKey?: string;
  /** Klockslag för events ("14:00"). */
  time?: string;
  source: 'arshjul' | 'event';
  href: string;
  meta?: string;
}

/** Årshjulet i enkel form: beläggning per månad för innevarande år (§ 37.7). */
export interface HomeWheel {
  year: number;
  /** Tolv tal (januari först): poster som är aktiva i månaden — en period räknas i varje månad den löper. */
  months: number[];
  /** Antal poster i året (odaterade inräknade). */
  total: number;
  /** Poster utan månad (helårsaktiviteter). */
  undated: number;
}
