import {
  IMPACT_ASSESSMENT_STATUS_LABELS,
  IMPACT_CATEGORY_CODE_PREFIXES,
  IMPACT_COMPANY_STATUS_LABELS,
  IMPACT_GRADE_LABELS,
  IMPACT_INFORMATION_STATUS_LABELS,
  getImpactLevelLabel,
  type ImpactAssessmentStatus,
  type ImpactCompanyStatus,
  type ImpactGrade,
  type ImpactInformationStatus,
  type ImpactPersistedCategory
} from '@platform/shared';

/** Statusfärger ur Movexums palett (grön/gul/orange/lila/blå — aldrig röd, § 2.3). */
const TONE = {
  green: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  yellow: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  orange: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  purple: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  blue: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit',
  /** Originalets info-ton: blek mint + forest-grön text. */
  greenSoft: 'bg-canvas-muted/70 text-foreground ring-1 ring-inset ring-foreground/15 dark:bg-movexum-vit/6 dark:text-movexum-vit dark:ring-movexum-vit/30',
  neutral: 'bg-canvas-muted text-foreground-muted'
} as const;
export type ChipTone = keyof typeof TONE;

export function Chip({ tone, children, title }: { tone: ChipTone; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[tone]}`}>
      {children}
    </span>
  );
}

/** Originalets Badge-toner: good/warn/risk/info/neutral. */
export function Badge({ tone = 'neutral', children }: { tone?: 'good' | 'warn' | 'risk' | 'info' | 'neutral'; children: React.ReactNode }) {
  const map: Record<string, ChipTone> = { good: 'green', warn: 'yellow', risk: 'orange', info: 'greenSoft', neutral: 'neutral' };
  return <Chip tone={map[tone]}>{children}</Chip>;
}

const COMPANY_TONE: Record<ImpactCompanyStatus, ChipTone> = {
  draft: 'neutral',
  materiality_review: 'purple',
  info_collection: 'blue',
  needs_more_info: 'yellow',
  analyzed: 'green'
};
export function ImpactStatusChip({ status }: { status: ImpactCompanyStatus | null }) {
  if (!status) return <Chip tone="neutral">Ingen analys</Chip>;
  return <Chip tone={COMPANY_TONE[status]}>{IMPACT_COMPANY_STATUS_LABELS[status]}</Chip>;
}

const ASSESSMENT_TONE: Record<ImpactAssessmentStatus, ChipTone> = {
  materiality_pending: 'neutral',
  materiality_review: 'purple',
  info_pending: 'blue',
  needs_more_info: 'yellow',
  final_pending: 'blue',
  complete: 'green',
  failed: 'orange'
};
export function AssessmentStatusChip({ status }: { status: ImpactAssessmentStatus }) {
  return <Chip tone={ASSESSMENT_TONE[status]}>{IMPACT_ASSESSMENT_STATUS_LABELS[status]}</Chip>;
}

/** Övergripande bedömning — Riskexponerad i orange, övriga nivåer gröna, saknad "Ej bedömt" (originalets ImpactLevelBadge). */
export function ImpactLevelBadge({ level }: { level?: string | null }) {
  const label = getImpactLevelLabel(level);
  const tone: ChipTone = !label ? 'neutral' : level === 'RISK_EXPOSED' ? 'orange' : 'green';
  return <Chip tone={tone}>{label ?? 'Ej bedömt'}</Chip>;
}
/** Bakåtkompatibelt namn. */
export const ImpactLevelChip = ImpactLevelBadge;

const CATEGORY_TONE: Record<ImpactPersistedCategory, string> = {
  ENVIRONMENT: 'border-foreground/40 bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  SOCIAL: 'border-foreground/40 bg-canvas-muted text-foreground dark:bg-movexum-vit/12 dark:text-movexum-vit',
  GOVERNANCE: 'border-foreground/40 bg-canvas-muted text-foreground dark:bg-movexum-vit/10 dark:text-movexum-vit',
  CUSTOM: 'border-default bg-canvas-muted text-foreground-muted'
};
/** Visningskod per kategori (ENV-01 …) i kategorins färg. */
export function AspectCodeBadge({ category, code }: { category: ImpactPersistedCategory; code?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded border px-2 py-0.5 text-xs font-semibold mx-tnum ${CATEGORY_TONE[category] ?? CATEGORY_TONE.CUSTOM}`}>
      {code ?? IMPACT_CATEGORY_CODE_PREFIXES[category]}
    </span>
  );
}

const GRADE_TONE: Record<ImpactGrade, ChipTone> = { HIGH: 'orange', MEDIUM: 'yellow', LOW: 'neutral' };
export function GradeChip({ grade, positive }: { grade: ImpactGrade; positive?: boolean }) {
  const tone: ChipTone = positive ? (grade === 'HIGH' ? 'green' : grade === 'MEDIUM' ? 'blue' : 'neutral') : GRADE_TONE[grade];
  return <Chip tone={tone}>{IMPACT_GRADE_LABELS[grade]}</Chip>;
}

export function InformationStatusChip({ status }: { status: ImpactInformationStatus }) {
  const tone: ChipTone = status === 'SUFFICIENT' ? 'green' : status === 'PARTIAL' ? 'yellow' : 'orange';
  return <Chip tone={tone}>{IMPACT_INFORMATION_STATUS_LABELS[status]}</Chip>;
}
