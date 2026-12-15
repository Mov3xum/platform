// Movexums standardmallar för utvärdering (CLAUDE.md § 53.3).
//
// Färdiga, genomarbetade mallar per typ av aktivitet. De finns alltid —
// ingenting behöver seedas — och refereras med `starter:<nyckel>` överallt
// där en mall väljs (ny enkät, eventformuläret, inbjudningssidan). Personalen
// kan lägga till en kopia som egen mall under Utvärdering och ändra den
// fritt; en egen mall för en eventtyp går alltid före standardmallen.
//
// Varje mall följer samma bärande struktur så att resultaten går att jämföra
// mellan aktiviteter och mot målen (§ 53.4): ett obligatoriskt helhetsbetyg
// (1–5, nyckel `helhet`) och en NPS-fråga (`rekommendera`), däremellan det
// som är specifikt för formatet, och sist en fritextfråga om förbättringar.
// Ren data + uppslag, enhetstestad (`survey-starters.test.ts`).

import { EVENT_TYPES, isEventType } from './event-participants';
import type { EventType } from './index';
import { pickSurveyTemplateForEventType, type SurveyTemplateCandidate } from './survey';
import type { SurveyAudience, SurveyKind, SurveyQuestion, SurveyQuestionType } from './survey';

export const SURVEY_STARTER_PREFIX = 'starter:';

export interface SurveyStarterTemplate {
  key: string;
  name: string;
  /** Kort beskrivning i mallgalleriet. */
  summary: string;
  kind: SurveyKind;
  /** Eventtyper mallen är standard för. Varje eventtyp har exakt en standardmall. */
  template_for: EventType[];
  /** Beskrivningen som följer med enkäten (intern). */
  description: string;
  welcome_title: string;
  welcome_body: string;
  thank_you_message: string;
  questions: SurveyQuestion[];
}

const q = (
  id: string,
  type: SurveyQuestionType,
  prompt: string,
  required = false,
  choices?: string[]
): SurveyQuestion => ({ id, type, prompt, required, ...(choices ? { choices } : {}) });

const OVERALL = (prompt: string) => q('helhet', 'rating', prompt, true);
const NPS = (prompt: string) => q('rekommendera', 'nps', prompt, true);
const IMPROVE = q('battre', 'long_text', 'Vad skulle göra nästa tillfälle ännu bättre?');

export const SURVEY_STARTER_TEMPLATES: readonly SurveyStarterTemplate[] = [
  {
    key: 'frukost',
    name: 'Frukostträff & mingel',
    summary: 'Nätverksträffar, frukostar och matchning — fokus på nya kontakter och relevans.',
    kind: 'event',
    template_for: ['mingle', 'matching'],
    description: 'Utvärdering av nätverksträff eller matchning.',
    welcome_title: 'Tack för att du kom!',
    welcome_body: 'Berätta kort vad du tyckte — det tar under två minuter och är helt anonymt.',
    thank_you_message: 'Tack! Vi ses på nästa träff.',
    questions: [
      OVERALL('Helhetsintryck av träffen'),
      q('kontakter', 'choice', 'Hur många nya, relevanta kontakter fick du?', true, ['Inga', '1–2', '3–5', 'Fler än 5']),
      q('relevans', 'rating', 'Hur relevant var innehållet för dig och din verksamhet?'),
      q('format', 'choice', 'Hur passade tid och format?', false, ['Mycket bra', 'Bra', 'Mindre bra']),
      NPS('Hur sannolikt är det att du rekommenderar våra träffar till en kollega?'),
      q('amnen', 'long_text', 'Vilket ämne eller vilken gäst vill du se nästa gång?'),
      IMPROVE
    ]
  },
  {
    key: 'workshop',
    name: 'Workshop & utbildning',
    summary: 'Halvdag, kurs eller utbildningstillfälle — lärande, nytta och ledarskap.',
    kind: 'course',
    template_for: ['workshop'],
    description: 'Utvärdering av workshop eller utbildning.',
    welcome_title: 'Hur var workshoppen?',
    welcome_body: 'Två minuter, helt anonymt. Dina svar formar nästa tillfälle.',
    thank_you_message: 'Tack för din feedback — lycka till med det du tar med dig!',
    questions: [
      OVERALL('Helhetsbetyg för workshoppen'),
      q('nytta', 'rating', 'Hur användbart var innehållet för dig?', true),
      q('ledare', 'rating', 'Hur bra var workshopledaren på att förklara och engagera?'),
      q('tillampa', 'yes_no', 'Kommer du att använda något du lärt dig inom den närmaste månaden?'),
      q('tempo', 'choice', 'Hur upplevde du tempot?', false, ['För långsamt', 'Lagom', 'För snabbt']),
      NPS('Hur sannolikt är det att du rekommenderar workshoppen till någon i din situation?'),
      q('bast', 'long_text', 'Vad var mest värdefullt?'),
      IMPROVE
    ]
  },
  {
    key: 'pitch',
    name: 'Pitchevent & demodag',
    summary: 'Pitchtävlingar och demodagar — både för den som pitchade och för publiken.',
    kind: 'event',
    template_for: ['pitch'],
    description: 'Utvärdering av pitchevent eller demodag.',
    welcome_title: 'Tack för att du var med!',
    welcome_body: 'Oavsett om du pitchade eller lyssnade vill vi veta hur det kändes. Anonymt och snabbt.',
    thank_you_message: 'Tack! Din feedback hjälper oss bygga bättre mötesplatser för bolag och kapital.',
    questions: [
      OVERALL('Helhetsbetyg för eventet'),
      q('roll', 'choice', 'Vilken var din roll?', true, ['Jag pitchade', 'Investerare', 'Partner eller rådgivare', 'Publik']),
      q('kvalitet', 'rating', 'Hur bedömer du kvaliteten på pitcharna?'),
      q('uppfoljning', 'yes_no', 'Fick du kontakt med någon du vill följa upp?'),
      q('organisation', 'rating', 'Hur väl fungerade upplägg och tidshållning?'),
      NPS('Hur sannolikt är det att du rekommenderar eventet till andra?'),
      IMPROVE
    ]
  },
  {
    key: 'konferens',
    name: 'Konferens & seminarium',
    summary: 'Seminarier och konferenser — talare, program och det praktiska.',
    kind: 'event',
    template_for: ['conference'],
    description: 'Utvärdering av konferens eller seminarium.',
    welcome_title: 'Hur var dagen?',
    welcome_body: 'Hjälp oss göra programmet ännu bättre. Det tar två minuter och är anonymt.',
    thank_you_message: 'Tack för att du deltog och för din feedback!',
    questions: [
      OVERALL('Helhetsbetyg för konferensen'),
      q('talare', 'rating', 'Hur bedömer du talarna?', true),
      q('relevans', 'rating', 'Hur relevant var programmet för dig?'),
      q('bast', 'short_text', 'Vilken programpunkt gav dig mest?'),
      q('praktiskt', 'rating', 'Lokal, mat och information före eventet'),
      q('natverk', 'rating', 'Möjligheten att nätverka'),
      NPS('Hur sannolikt är det att du rekommenderar konferensen till en kollega?'),
      q('amnen', 'long_text', 'Vilka ämnen eller talare vill du se nästa gång?')
    ]
  },
  {
    key: 'hackathon',
    name: 'Hackathon',
    summary: 'Hackathons och innovationstävlingar — utmaning, stöd och vad som händer sen.',
    kind: 'event',
    template_for: ['hack'],
    description: 'Utvärdering av hackathon.',
    welcome_title: 'Bra jobbat!',
    welcome_body: 'Berätta hur du upplevde hackathonet — anonymt och på två minuter.',
    thank_you_message: 'Tack! Hör gärna av dig om du vill ta idén vidare.',
    questions: [
      OVERALL('Helhetsbetyg för hackathonet'),
      q('utmaning', 'rating', 'Hur engagerande var utmaningen?', true),
      q('stod', 'rating', 'Hur bra var stödet från mentorer och arrangörer?'),
      q('fick', 'multi_choice', 'Vad tar du med dig?', false, [
        'Nya kontakter',
        'Ny kunskap',
        'En idé att jobba vidare med',
        'Ett team',
        'Inspiration'
      ]),
      q('vidare', 'yes_no', 'Vill du fortsätta utveckla idén — gärna med stöd från Movexum?'),
      NPS('Hur sannolikt är det att du rekommenderar hackathonet till en vän?'),
      IMPROVE
    ]
  },
  {
    key: 'kort',
    name: 'Kort eventutvärdering',
    summary: 'Tre frågor på trettio sekunder — för alla aktiviteter som inte passar någon annan mall.',
    kind: 'event',
    template_for: ['other'],
    description: 'Kort utvärdering av en aktivitet.',
    welcome_title: 'Tre snabba frågor',
    welcome_body: 'Det tar trettio sekunder och är helt anonymt.',
    thank_you_message: 'Tack för hjälpen!',
    questions: [
      OVERALL('Helhetsbetyg'),
      NPS('Hur sannolikt är det att du rekommenderar den här aktiviteten till någon annan?'),
      IMPROVE
    ]
  }
];

// ─── Interna mallar till personalen (§ 72) ───────────────────────────────────
//
// Färdiga enkäter riktade till Movexums egna medarbetare. De skapar en enkät
// med målgruppen `staff`: bara ledningen bygger den och läser resultatet, och
// resultatet visas först när minst fem har svarat. Mallarna hör inte till någon
// eventtyp (`template_for` är tom) och erbjuds aldrig när ett event skapas.
// Påståenden bedöms i matriser på skalan 1–5 (instämmer inte alls → instämmer
// helt), så att samma fråga går att följa över tid.

const AGREE = { scale_max: 5, low_label: 'Instämmer inte alls', high_label: 'Instämmer helt' } as const;

const matrix = (id: string, prompt: string, rows: [string, string][], required = true): SurveyQuestion => ({
  id,
  type: 'matrix',
  prompt,
  required,
  ...AGREE,
  rows: rows.map(([rowId, label]) => ({ id: rowId, label }))
});

const section = (id: string, prompt: string, help?: string): SurveyQuestion => ({
  id,
  type: 'section',
  prompt,
  required: false,
  ...(help ? { help } : {})
});

const ENPS = q('enps', 'nps', 'Hur sannolikt är det att du rekommenderar Movexum som arbetsplats?', true);
const STAFF_IMPROVE = q('battre', 'long_text', 'Vad är det viktigaste vi borde förändra?');
const STAFF_INTRO = 'Svaren är anonyma. Ingen kan se vem som har svarat, och resultatet visas först när minst fem har svarat.';

export const SURVEY_STAFF_STARTER_TEMPLATES: readonly SurveyStarterTemplate[] = [
  {
    key: 'medarbetarenkat',
    name: 'Medarbetarenkät',
    summary: 'Årlig genomgång i fem delar: arbetet, ledarskap, samarbete, arbetsbelastning och helheten. Cirka tio minuter.',
    kind: 'staff',
    template_for: [],
    description: 'Årlig medarbetarenkät. Samma frågor varje år så att utvecklingen går att följa.',
    welcome_title: 'Medarbetarenkät',
    welcome_body: `${STAFF_INTRO} Enkäten tar ungefär tio minuter.`,
    thank_you_message: 'Tack för dina svar. Resultatet går vi igenom tillsammans.',
    questions: [
      section('del-arbete', 'Arbetet och motivationen'),
      matrix('arbete', 'Hur väl stämmer påståendena om ditt arbete?', [
        ['mening', 'Mitt arbete känns meningsfullt'],
        ['forvantan', 'Jag vet vad som förväntas av mig'],
        ['paverka', 'Jag kan påverka hur jag lägger upp mitt arbete'],
        ['stolt', 'Jag är stolt över det vi åstadkommer']
      ]),
      section('del-ledning', 'Ledarskap och riktning'),
      matrix('ledarskap', 'Hur väl stämmer påståendena om ledarskapet?', [
        ['stod', 'Jag får det stöd jag behöver av min närmaste chef'],
        ['aterkoppling', 'Jag får återkoppling som hjälper mig att utvecklas'],
        ['riktning', 'Jag förstår vart organisationen är på väg'],
        ['beslut', 'Beslut som påverkar mitt arbete förklaras så att jag förstår dem']
      ]),
      section('del-samarbete', 'Samarbete och arbetsklimat'),
      matrix('samarbete', 'Hur väl stämmer påståendena om samarbetet?', [
        ['hjalp', 'Vi hjälper varandra när det behövs'],
        ['oppet', 'Jag kan säga vad jag tycker utan att det får negativa följder'],
        ['respekt', 'Vi behandlar varandra med respekt'],
        ['team', 'Samarbetet mellan teamen fungerar bra']
      ]),
      section('del-balans', 'Arbetsbelastning och utveckling'),
      matrix('balans', 'Hur väl stämmer påståendena om din arbetssituation?', [
        ['belastning', 'Min arbetsbelastning är rimlig'],
        ['aterhamtning', 'Jag hinner återhämta mig mellan intensiva perioder'],
        ['utveckling', 'Jag har möjlighet att lära mig nytt och utvecklas'],
        ['verktyg', 'Jag har de verktyg och system jag behöver']
      ]),
      section('del-helhet', 'Helheten'),
      ENPS,
      q('bra', 'long_text', 'Vad är det bästa med att arbeta hos oss?'),
      STAFF_IMPROVE
    ]
  },
  {
    key: 'puls',
    name: 'Pulsmätning',
    summary: 'Sex snabba frågor att skicka varje månad eller kvartal. Under två minuter.',
    kind: 'staff',
    template_for: [],
    description: 'Återkommande pulsmätning. Skicka samma enkät varje gång och jämför perioderna i resultatet.',
    welcome_title: 'Hur har den senaste tiden varit?',
    welcome_body: `${STAFF_INTRO} Det tar under två minuter.`,
    thank_you_message: 'Tack för att du svarade.',
    questions: [
      matrix('puls', 'Hur väl stämmer påståendena för den senaste perioden?', [
        ['energi', 'Jag har haft energi och arbetsglädje'],
        ['belastning', 'Min arbetsbelastning har varit rimlig'],
        ['stod', 'Jag har fått det stöd jag behövt'],
        ['prioritering', 'Jag har vetat vad som varit viktigast att göra']
      ]),
      ENPS,
      q('nu', 'long_text', 'Är det något vi borde ta tag i nu?')
    ]
  },
  {
    key: 'arbetsmiljo',
    name: 'Arbetsmiljö',
    summary: 'Organisatorisk och social arbetsmiljö: krav och resurser, arbetstid och kränkande särbehandling.',
    kind: 'staff',
    template_for: [],
    description: 'Underlag till det systematiska arbetsmiljöarbetet. Gå igenom resultatet i samverkan och dokumentera åtgärder.',
    welcome_title: 'Arbetsmiljöenkät',
    welcome_body: `${STAFF_INTRO} Skriv inga namn i fritextsvaren.`,
    thank_you_message: 'Tack. Resultatet används i arbetsmiljöarbetet.',
    questions: [
      matrix('krav', 'Hur väl stämmer påståendena om krav och resurser?', [
        ['proportion', 'Kraven i mitt arbete står i rimlig proportion till tiden och resurserna jag har'],
        ['prioritera', 'Jag vet vad jag ska prioritera när tiden inte räcker'],
        ['hjalp', 'Jag vet vem jag vänder mig till för att få hjälp'],
        ['ansvar', 'Det är tydligt vem som ansvarar för vad']
      ]),
      q('overtid', 'choice', 'Hur ofta arbetar du utöver din ordinarie arbetstid?', true, [
        'Aldrig eller nästan aldrig',
        'Någon gång i månaden',
        'Varje vecka',
        'Flera gånger i veckan'
      ]),
      q('krankning', 'yes_no', 'Har du under det senaste året upplevt eller sett kränkande särbehandling på arbetsplatsen?', true),
      {
        ...q('krankning-mer', 'long_text', 'Vill du berätta mer? Skriv inga namn.'),
        show_if: { question: 'krankning', values: ['yes'] }
      },
      q('vet-vart', 'yes_no', 'Vet du vart du vänder dig om du eller en kollega utsätts?', true),
      q('helhet', 'rating', 'Hur bedömer du arbetsmiljön som helhet?', true),
      STAFF_IMPROVE
    ]
  },
  {
    key: 'personaldag',
    name: 'Personaldag & konferens',
    summary: 'Utvärdering av en personaldag, planeringsdag eller intern konferens.',
    kind: 'staff',
    template_for: [],
    description: 'Utvärdering av intern dag eller konferens.',
    welcome_title: 'Hur var dagen?',
    welcome_body: STAFF_INTRO,
    thank_you_message: 'Tack — det hjälper oss planera nästa tillfälle.',
    questions: [
      q('helhet', 'rating', 'Helhetsbetyg för dagen', true),
      q('innehall', 'rating', 'Hur relevant var innehållet för ditt arbete?'),
      q('balans', 'choice', 'Hur var balansen mellan program och tid för samtal?', false, [
        'För mycket program',
        'Lagom',
        'För lite program'
      ]),
      q('tar-med', 'long_text', 'Vad tar du med dig?'),
      q('battre', 'long_text', 'Vad skulle göra nästa tillfälle bättre?')
    ]
  },
  {
    key: 'internutbildning',
    name: 'Internutbildning',
    summary: 'Efter en intern utbildning eller genomgång: nytta, nivå och om det kommer att användas.',
    kind: 'staff',
    template_for: [],
    description: 'Utvärdering av internutbildning.',
    welcome_title: 'Hur var utbildningen?',
    welcome_body: STAFF_INTRO,
    thank_you_message: 'Tack för din återkoppling.',
    questions: [
      q('helhet', 'rating', 'Helhetsbetyg', true),
      q('nytta', 'rating', 'Hur användbart är innehållet i ditt arbete?', true),
      q('niva', 'choice', 'Hur var nivån?', false, ['För grundläggande', 'Lagom', 'För avancerad']),
      q('anvanda', 'yes_no', 'Kommer du att använda det du lärt dig inom en månad?'),
      {
        ...q('hinder', 'long_text', 'Vad hindrar dig från att använda det?'),
        show_if: { question: 'anvanda', values: ['no'] }
      },
      q('battre', 'long_text', 'Vad kan vi göra bättre nästa gång?')
    ]
  },
  {
    key: 'introduktion',
    name: 'Introduktion för ny medarbetare',
    summary: 'Skickas efter de första veckorna. Samla svar över tid — resultatet visas när fem har svarat.',
    kind: 'staff',
    template_for: [],
    description: 'Uppföljning av introduktionen för nyanställda. Låt enkäten vara öppen och dela länken med varje ny medarbetare.',
    welcome_title: 'Hur har din första tid varit?',
    welcome_body: STAFF_INTRO,
    thank_you_message: 'Tack — dina svar gör introduktionen bättre för nästa kollega.',
    questions: [
      matrix('intro', 'Hur väl stämmer påståendena om din introduktion?', [
        ['valkommen', 'Jag kände mig välkommen från första dagen'],
        ['utrustning', 'Utrustning och behörigheter fanns på plats när jag började'],
        ['roll', 'Jag förstår min roll och vad som förväntas av mig'],
        ['fraga', 'Jag vet vem jag ska fråga när jag kör fast'],
        ['system', 'Jag har fått den introduktion till våra system som jag behöver']
      ]),
      q('helhet', 'rating', 'Hur bedömer du introduktionen som helhet?', true),
      q('saknades', 'long_text', 'Vad saknade du under de första veckorna?'),
      q('battre', 'long_text', 'Vad borde vi göra annorlunda för nästa nya kollega?')
    ]
  }
];

/** Alla standardmallar — till deltagare och bolag, och till personalen. */
export const ALL_SURVEY_STARTER_TEMPLATES: readonly SurveyStarterTemplate[] = [
  ...SURVEY_STARTER_TEMPLATES,
  ...SURVEY_STAFF_STARTER_TEMPLATES
];

/** Målgruppen en standardmall är gjord för. */
export function starterTemplateAudience(t: Pick<SurveyStarterTemplate, 'kind'>): SurveyAudience {
  return t.kind === 'staff' ? 'staff' : 'external';
}

export function starterTemplateRef(key: string): string {
  return `${SURVEY_STARTER_PREFIX}${key}`;
}

/** Standardmallen för en referens (`starter:<nyckel>`) — null om okänd. */
export function getSurveyStarterTemplate(ref: unknown): SurveyStarterTemplate | null {
  if (typeof ref !== 'string' || !ref.startsWith(SURVEY_STARTER_PREFIX)) return null;
  const key = ref.slice(SURVEY_STARTER_PREFIX.length);
  return ALL_SURVEY_STARTER_TEMPLATES.find((t) => t.key === key) ?? null;
}

export function isStarterTemplateRef(ref: unknown): boolean {
  return getSurveyStarterTemplate(ref) !== null;
}

/** Standardmallen för en eventtyp. Null för okänd typ. */
export function pickStarterTemplateForEventType(type: unknown): SurveyStarterTemplate | null {
  if (!isEventType(type)) return null;
  return SURVEY_STARTER_TEMPLATES.find((t) => t.template_for.includes(type)) ?? null;
}

/** Eventtyper i standardordning (för etiketter i galleriet). */
export function starterTemplateEventTypes(t: SurveyStarterTemplate): EventType[] {
  return EVENT_TYPES.filter((e) => t.template_for.includes(e));
}

/**
 * Mallen en utvärdering av en eventtyp utgår från: tenantens egen mall för
 * typen (id) går före Movexums standardmall (`starter:<nyckel>`). Null bara
 * för okänd eventtyp.
 */
export function defaultEvaluationTemplateRef(
  templates: ReadonlyArray<SurveyTemplateCandidate>,
  type: unknown
): string | null {
  const own = pickSurveyTemplateForEventType(templates, type);
  if (own) return own;
  const starter = pickStarterTemplateForEventType(type);
  return starter ? starterTemplateRef(starter.key) : null;
}
