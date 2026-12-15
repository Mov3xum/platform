/**
 * Personal (CLAUDE.md § 72) — modulens delar. EN lista som översiktens kort
 * och navigeringen läser. Ren modul (inga serverberoenden).
 */
export type HrPartTone = 'blue' | 'purple' | 'green' | 'yellow' | 'orange' | 'ink';
/** Vem delen visas för. Gränsen ligger i lagret — det här är bara vad som visas. */
export type HrPartAudience = 'all' | 'approver' | 'manager' | 'hr' | 'settings';

export interface HrPart {
  key: string;
  href: string;
  title: string;
  short: string;
  icon: string;
  tone: HrPartTone;
  text: string;
  audience: HrPartAudience;
}

export const HR_PARTS: readonly HrPart[] = [
  {
    key: 'ledighet',
    href: '/personal/ledighet',
    title: 'Ledighet och frånvaro',
    short: 'Ledighet',
    icon: 'palm',
    tone: 'blue',
    text: 'Ansök om semester, sjukanmäl dig och följ ditt saldo.',
    audience: 'all'
  },
  {
    key: 'friskvard',
    href: '/personal/friskvard',
    title: 'Friskvård',
    short: 'Friskvård',
    icon: 'heart',
    tone: 'green',
    text: 'Lämna in kvitton och se vad som finns kvar av årets bidrag.',
    audience: 'all'
  },
  {
    key: 'team',
    href: '/personal/team',
    title: 'Vilka är borta',
    short: 'Borta',
    icon: 'people',
    tone: 'purple',
    text: 'Se vilka kollegor som är lediga de närmaste veckorna.',
    audience: 'all'
  },
  {
    key: 'policyer',
    href: '/personal/policyer',
    title: 'Policyer och handbok',
    short: 'Policyer',
    icon: 'book',
    tone: 'purple',
    text: 'Det som gäller hos oss. Läs och bekräfta att du tagit del.',
    audience: 'all'
  },
  {
    key: 'dokument',
    href: '/personal/dokument',
    title: 'Mina dokument',
    short: 'Dokument',
    icon: 'signature',
    tone: 'blue',
    text: 'Anställningsavtal och intyg. Signera direkt i plattformen.',
    audience: 'all'
  },
  {
    key: 'introduktion',
    href: '/personal/introduktion',
    title: 'Introduktion och avslut',
    short: 'Introduktion',
    icon: 'clipboard',
    tone: 'green',
    text: 'Checklistor när någon börjar eller slutar, med vem som gör vad.',
    audience: 'all'
  },
  {
    key: 'arbetsmiljo',
    href: '/personal/arbetsmiljo',
    title: 'Arbetsmiljö',
    short: 'Arbetsmiljö',
    icon: 'helmet',
    tone: 'orange',
    text: 'Rapportera tillbud, olyckor och risker. Följ vad som händer sedan.',
    audience: 'all'
  },
  {
    key: 'samtal',
    href: '/personal/samtal',
    title: 'Medarbetarsamtal',
    short: 'Samtal',
    icon: 'chat',
    tone: 'purple',
    text: 'Förbered, genomför och följ upp samtalet med din chef.',
    audience: 'all'
  },
  {
    key: 'godkann',
    href: '/personal/godkann',
    title: 'Att godkänna',
    short: 'Godkänn',
    icon: 'check',
    tone: 'yellow',
    text: 'Ledighet och kvitton som väntar på ditt svar.',
    audience: 'approver'
  },
  {
    key: 'register',
    href: '/personal/register',
    title: 'Personalregister',
    short: 'Register',
    icon: 'idcard',
    tone: 'ink',
    text: 'Anställning, chef, semesterdagar och saldon per person.',
    audience: 'manager'
  },
  {
    key: 'loneunderlag',
    href: '/personal/loneunderlag',
    title: 'Löneunderlag',
    short: 'Löneunderlag',
    icon: 'wallet',
    tone: 'yellow',
    text: 'Godkänd frånvaro och friskvård per period, som fil till lönesystemet.',
    audience: 'hr'
  },
  {
    key: 'installningar',
    href: '/personal/installningar',
    title: 'Inställningar',
    short: 'Inställningar',
    icon: 'gear',
    tone: 'ink',
    text: 'HR-ansvariga, semesterår och friskvårdsbidrag.',
    audience: 'settings'
  }
];

export interface HrPartAccess {
  isHr: boolean;
  isLead: boolean;
  isManager: boolean;
  canSettings: boolean;
  /** Antal saker som väntar på den inloggades beslut. */
  approvals?: number;
}

export function isHrPartVisible(part: HrPart, access: HrPartAccess): boolean {
  switch (part.audience) {
    case 'all':
      return true;
    case 'approver':
      return access.isHr || access.isManager || (access.approvals ?? 0) > 0;
    case 'manager':
      return access.isHr || access.isManager;
    case 'hr':
      return access.isHr;
    case 'settings':
      return access.canSettings;
  }
}

export function visibleHrParts(access: HrPartAccess): HrPart[] {
  return HR_PARTS.filter((p) => isHrPartVisible(p, access));
}
