import type { Role } from '@platform/shared';

/**
 * Innehållet i chattens hjälp-guide (§ 33.3) — vad kan jag göra i chatten?
 *
 * ROLLSPECIFIK: varje punkt kan kräva roller (`roles`); guiden byggs med
 * `buildChatGuide(userRoles)` så att en användare bara ser det hens roll
 * faktiskt får göra. Rollkraven här är en SPEGLING av skrivlagrets policy
 * (`lib/core/write/writable-fields.ts`) för läsbarhetens skull — guiden är
 * ren presentation och ALDRIG säkerhetsgränsen (den ligger kvar i
 * skrivlagret + PB-reglerna, § 33.2). Ändras en policy: uppdatera båda.
 *
 * Exemplen är klickbara i UI:t (fyller chattrutan, skickar inte) och ska
 * därför vara konkreta men generiska — inga riktiga bolagsnamn eller PII.
 */

export interface ChatGuideItem {
  title: string;
  description: string;
  /** Klickbara exempel-prompter (fylls i chattrutan, skickas inte). */
  examples: string[];
  /** Krävda roller. Utelämnad = alla som ser chatten (staff). */
  roles?: Role[];
}

export interface ChatGuideSection {
  id: string;
  title: string;
  /** Ikonnamn i `components/proto/Icon`. */
  icon: string;
  items: ChatGuideItem[];
}

// Speglar rollkonstanterna i lib/core/write/writable-fields.ts.
const STAFF_AND_COACH: Role[] = ['admin', 'incubator_lead', 'coach'];
const EVENT_MANAGE: Role[] = ['admin', 'incubator_lead', 'coach'];
const COMPASS_MANAGE: Role[] = ['admin', 'incubator_lead', 'coach'];
const SCHEDULE_MANAGE: Role[] = ['admin', 'incubator_lead'];

const GUIDE: ChatGuideSection[] = [
  {
    id: 'fraga',
    title: 'Fråga & analysera',
    icon: 'search',
    items: [
      {
        title: 'Portfölj- och bolagsdata',
        description:
          'Chatten läser live-data ur plattformen — bolag, faser, IRL-nivåer, KPI:er, kapital, uppgifter och mycket mer. Den gissar aldrig.',
        examples: [
          'Vilka bolag är i inkubationsfas med IRL 5 eller högre?',
          'Hur mycket kapital har portföljbolagen tagit in i år, per bolag?'
        ]
      },
      {
        title: 'Diagram & nyckeltal direkt i chatten',
        description:
          'Be om ett diagram eller nyckeltalskort — det ritas brandat i full bredd och kan laddas ned som bild.',
        examples: ['Visa ett stapeldiagram över antal aktiva bolag per kommun']
      },
      {
        title: 'Kunskapsbasen & dina filer',
        description:
          'Chatten söker i organisationens uppladdade material (/kunskapsbas) och i dina egna filer (/filer). Nämn en fil vid namn så letar chatten upp den även om du stavar lite fel.',
        examples: [
          'Vad säger vår coachningsprocess om det första bolagsmötet?',
          'Sammanfatta pitchdecket jag laddade upp i mina filer'
        ]
      },
      {
        title: 'Sök på internet',
        description:
          'Chatten söker själv på internet (Mistral Web Search, EU) när frågan kräver det — statistik, nyheter, utlysningar, regler och publika uppgifter om bolag. Du behöver inte slå på något. Varje uppgift från webben får ett källnummer i texten som leder till källan, och källorna listas under svaret. Bara sökfrågan lämnar plattformen — intern data och personuppgifter skickas aldrig. Kombinera gärna med intern data i samma fråga.',
        examples: [
          'Hur många startups finns i Sverige, och hur många har vi i portföljen?',
          'Vilka Vinnova-utlysningar är öppna just nu som passar våra deeptech-bolag?'
        ]
      }
    ]
  },
  {
    id: 'dokument',
    title: 'Dokument & modellval',
    icon: 'doc',
    items: [
      {
        title: 'Brandade dokument',
        description:
          'PowerPoint, Excel, Word eller PDF med Movexums grafiska profil — siffrorna hämtas ur plattformen. Filen sparas i dina Filer.',
        examples: ['Ta fram en kvartalsrapport som PowerPoint för ett av bolagen']
      },
      {
        title: 'Kalkylblad som fungerar som Excel',
        description:
          'Be om en budget, kalkyl eller sammanställning som Excel. Bladet öppnas bredvid chatten som ett rutnät med formler (=SUMMA, =OM, =LETARAD …), format och flera blad — ändra själv i cellerna eller be chatten. Filen du laddar ned har samma formler.',
        examples: [
          'Gör en budget för 2027 som Excel med intäkter, kostnader och resultat per kvartal',
          'Lägg till en kolumn med andel av totalen i procent',
          'Sortera bladet på belopp, störst först'
        ]
      },
      {
        title: 'Exportera i annat format',
        description:
          'En presentation kan laddas ned som PowerPoint, PDF (bild för bild) eller Word; en rapport eller ett brev som PDF eller Word. Välj format under "Ladda ned" i dokumentet, eller be chatten. Dokumenten bär logotyperna ni laddat upp i Kommunikationsportalen.',
        examples: ['Exportera presentationen som PDF', 'Ge mig rapporten som Word']
      },
      {
        title: 'Välj AI-modell',
        description:
          'Modellväljaren i chattrutan (⚡) låter dig välja Mistral Large, Medium, Small eller Pixtral för nästa svar. Auto väljer själv efter frågans komplexitet. Alla modeller körs hos Mistral (EU) och vilken modell som svarade visas under varje svar.',
        examples: [
          'Jämför de tre mest kapitalintensiva bolagen och sammanställ en styrelserapport'
        ]
      }
    ]
  },
  {
    id: 'bolagskort',
    title: 'Bolagskort & CRM',
    icon: 'pencil',
    items: [
      {
        title: 'Uppdatera bolagsfält',
        description: 'Sätt nästa steg eller justera IRL-nivån direkt från samtalet.',
        roles: STAFF_AND_COACH,
        examples: ['Sätt nästa steg för bolaget till "Boka investerarmöte i oktober"']
      },
      {
        title: 'Aktiviteter & anteckningar',
        description:
          'Logga mötesanteckningar och aktiviteter på bolagskortet, eller markera dem som klara. Konfidentiella anteckningar skrivs i UI:t — chatten skriver bara icke-konfidentiellt.',
        examples: [
          'Logga en mötesanteckning på bolaget: vi gick igenom prissättningen',
          'Skriv en anteckning på bolagskortet om partnerdialogen'
        ]
      },
      {
        title: 'KPI:er & mottaget kapital',
        description:
          'Registrera nyckeltal (äldre värde med samma namn avmarkeras) och kapital/stöd bolaget tagit emot.',
        examples: [
          'Registrera att bolagets MRR nu är 120 000 kr',
          'Lägg in att bolaget fick 500 000 kr i bidrag från Vinnova i juni'
        ]
      }
    ]
  },
  {
    id: 'planera',
    title: 'Planera & tilldela',
    icon: 'calendar',
    items: [
      {
        title: 'Årshjulet',
        description: 'Lägg in och flytta aktiviteter i verksamhetskalendern (/arshjul).',
        examples: ['Lägg in bokslutsarbete i årshjulet i april, kategori ledning']
      },
      {
        title: 'Tilldela workshops & utbildningsdokument',
        description:
          'Tilldela en befintlig workshop eller ett uppladdat dokument till ett bolag, med deadline och instruktioner. Medarbetare och möte kopplas på i /education.',
        examples: ['Tilldela workshopen om internationalisering till bolaget, deadline på fredag']
      },
      {
        title: 'Kanban-kort',
        description:
          'Skapa kort på bolags- och uppdragstavlorna och flytta dem mellan kolumner. Kollegor tilldelas på tavlan.',
        examples: [
          'Lägg ett kort på bolagets tavla: följ upp LOI, deadline nästa fredag',
          'Markera LOI-uppföljningen som klar'
        ]
      },
      {
        title: 'Events',
        description:
          'Boka ett event i kalendern, ändra tid, plats och svarssidans inställningar (maxantal, väntelista), fråga hur det går — inbjudna, ja/nej och platser kvar — och vad som återstår i kommunikationen. Chatten kan förbereda hela kommunikationspaketet som utkast: save the date, inbjudan, påminnelse och körschema. Du granskar och skickar.',
        roles: EVENT_MANAGE,
        examples: [
          'Boka en pitchträning torsdag 14:00 i Gävle',
          'Hur många har tackat ja till frukostmötet?',
          'Vad återstår att göra inför frukostträffen?',
          'Förbered hela kommunikationspaketet för frukostträffen 15 januari'
        ]
      },
      {
        title: 'Utskick och inbjudningar (Marknadsverktyg)',
        description:
          'Skapa inbjudningar, påminnelser, nyhetsbrev och tackmejl som utkast. Mejlet öppnas bredvid chatten där du ser det, ändrar, kontrollerar mottagarna och skickar själv — chatten skickar aldrig. Be chatten ändra texten så uppdateras mejlet. Nyhetsbrevet byggs av det som valts i nyhetsbrevsinkorgen (Kommunikation → Nyhetsbrev).',
        roles: EVENT_MANAGE,
        examples: [
          'Skapa en inbjudan till frukostmötet 12 december och lägg till gruppen Frukostgänget',
          'Gör ämnesraden kortare och tonen lite varmare',
          'Skapa en påminnelse till dem som inte svarat',
          'Skriv nästa nyhetsbrev av de valda posterna i inkorgen'
        ]
      },
      {
        title: 'Leads',
        description:
          'Flytta ett lead mellan arbetsstegen och lägg till en anteckning. Att anta eller avböja gör du på leadets sida.',
        roles: COMPASS_MANAGE,
        examples: ['Markera leadet från i går som kontaktad och anteckna att vi hörs på fredag']
      },
      {
        title: 'Tvärfunktionella team',
        description:
          'Skapa ett uppdrags-utkast (t.ex. en bolagsutmaning). Teamet kopplas på i Tvärfunktionella team (/uppdrag) — gärna med AI-teamförslaget, som matchar Movexum-kollegor på deras kompetenstaggar.',
        examples: ['Skapa ett uppdrag kring bolagets exportsatsning, deadline sista oktober']
      }
    ]
  },
  {
    id: 'bygg',
    title: 'Bygg innehåll',
    icon: 'compass',
    items: [
      {
        title: 'Startupkompass-moduler',
        description:
          'Bygg intag-moduler (quiz, formulär eller AI-chatt) med frågor — som opublicerade utkast. Publicering görs i modul-admin.',
        roles: COMPASS_MANAGE,
        examples: [
          'Gör ett quiz i Startupkompassen som heter "Är du redo för inkubator?" med fem frågor'
        ]
      },
      {
        title: 'Enkäter under Utvärdering (Marknadsverktyg)',
        description:
          'Skapa en digital enkät för utvärdering av ett event, en communityfrukost, en workshop eller programmet — med egna frågor eller från mall — och be chatten ändra frågorna så länge enkäten är opublicerad. Enkäten öppnas bredvid chatten; du publicerar och skickar ut den själv.',
        roles: COMPASS_MANAGE,
        examples: [
          'Skapa en enkät under Utvärdering för communityfrukosten med tre betygsfrågor och en fritextfråga',
          'Gör en uppföljningsenkät till workshopen om prissättning'
        ]
      },
      {
        title: 'Interna enkäter till personalen',
        description:
          'Skapa en medarbetarenkät, pulsmätning, arbetsmiljöenkät eller en utvärdering av en personaldag från en färdig mall. Svaren är anonyma, bara ledningen ser resultatet och det visas först när minst fem har svarat. Du öppnar enkäten och skickar den till personalen själv.',
        roles: ['admin', 'incubator_lead'],
        examples: [
          'Skapa en pulsmätning till personalen för december',
          'Gör en medarbetarenkät från mallen och lägg till en fråga om distansarbete'
        ]
      },
      {
        title: 'Workshop-utkast',
        description:
          'Skapa en workshop med mål, instruktioner och textmoduler. Bild/film och publicering görs i byggaren i /education.',
        examples: ['Skapa en workshop om prissättning med tre moduler']
      },
      {
        title: 'Översikt: internutbildningar, anslagstavla & rutiner',
        description:
          'Lägg upp, uppdatera, fäst eller låt inlägg utgå på startsidan — fliken Internutbildningar administreras helt via chatten. Välj målgrupp: bara teamet, hela organisationen eller bara bolagen (visas då på Mitt bolag).',
        examples: [
          'Lägg upp en internutbildning om GDPR i coachning torsdag 14:00 med länk till materialet i kunskapsbasen',
          'Publicera ett inlägg bara till bolagen: ansökan till Vinnovas innovationscheck öppnar 1 oktober',
          'Fäst internutbildningen om pitchcoaching överst och låt den utgå sista oktober'
        ]
      }
    ]
  },
  {
    id: 'efterlevnad',
    title: 'Regelefterlevnad & automation',
    icon: 'shield',
    items: [
      {
        title: 'De minimis-stöd',
        description:
          'Registrera mottaget stöd — posten prövas automatiskt mot förordningens tak och det samlade taket (300 000 EUR) och blockeras vid överskridande.',
        examples: ['Registrera 50 000 kr de minimis-stöd från Almi för bolaget, beslut 1 september']
      },
      {
        title: 'Kontaktboken',
        description:
          'Lägg till externa kontakter i Movexums gemensamma kontaktbok, be kontaktägaren om att få använda en kontakt för ett syfte och dela den med ett bolag — ägaren godkänner i chatten eller på kontaktkortet.',
        examples: [
          'Lägg till Anna Andersson på Vinnova som kontakt, handläggare för innovationsbidrag — hon är informerad om att vi sparar uppgifterna',
          'Vem äger våra investerarkontakter i Gävle?',
          'Be om att få koppla ihop Vinnova-kontakten med bolaget inför deras ansökan',
          'Godkänn förfrågan om min Almi-kontakt'
        ]
      },
      {
        title: 'Stödcheckar & finansieringsprojekt',
        description:
          'Skapa finansieringsprojekt (kassan stödet tas ur), checktyper som bolagen kan söka och utkast till ansökningar. Inskick, signering, bedömning, finansiering och beslut görs av människor i /checkar.',
        roles: SCHEDULE_MANAGE,
        examples: [
          'Skapa finansieringsprojektet Vinnova Excellens 2026–2027 med budget 3,1 MSEK, de minimis som default',
          'Lägg upp en resecheck för internationalisering med tak 50 000 kr som kräver IRL 4 och slutrapport',
          'Skapa ett ansökningsutkast om excellenscheck för bolaget med insatsen marknadsundersökning Norden, 40 000 kr'
        ]
      },
      {
        title: 'Upphandlingar & excellens-insatser',
        description:
          'Registrera en upphandling ur ett bifogat underlag, lägg in avrop per bolag och godkänn milstolpar — uppföljningsuppgifterna skapas och stängs automatiskt enligt reglerna i /upphandlingar.',
        examples: [
          'Registrera upphandlingen i det bifogade underlaget',
          'Lägg in ett avrop av grundpaketet för bolaget från 1 oktober',
          'Godkänn milstolpe 1 för bolagets avrop',
          'Vilka avrop har försenade milstolpar eller saknar slutrapport?'
        ]
      },
      {
        title: 'Mål & indikatorer i verksamhetsplanen',
        description:
          'Lägg till övergripande mål (ledningen) eller ditt eget personliga mål under ett fokusområde, och indikatorer som räknas ur data eller bedöms manuellt. Måltal och årets status sätter ledningen i /mal.',
        roles: SCHEDULE_MANAGE,
        examples: [
          'Lägg till målet "Konvertering 50 % från ink till acc inom 8 månader" under Kundvärde och kvalitetssäkring, coachgruppen'
        ]
      },
      {
        title: 'Rapportera kvartalsstatus på målen',
        description:
          'Markera en indikator som I fas, Försenad, Ej startad eller Klar för ett kvartal, med kort motivering. Beräknade indikatorer hämtar värdet ur data.',
        examples: ['Markera medarbetarindex som försenad i Q3, kommentar: väntar på enkätmotor', 'Hur ligger vi mot målen i Q3?']
      },
      {
        title: 'Schemalägg AI-agenter',
        description:
          'Låt en agent köras automatiskt på ett schema — resultatet landar i verktygslådan och aktivitetsfeeden.',
        roles: SCHEDULE_MANAGE,
        examples: ['Kör portföljöversikten varje måndag 07:00']
      }
    ]
  }
];

/** Punkter som gäller oavsett vad du gör — visas som fotnot i guiden. */
export const CHAT_GUIDE_NOTES: string[] = [
  'Tala i stället för att skriva: håll in mikrofonen så transkriberas rösten till chattrutan (granska innan du skickar).',
  'Rätta chatten när den har fel — den kan spara korrigeringen i sitt minne så att den gäller i framtida samtal.',
  'Allt chatten utför loggas och syns i aktivitetsloggen under Aktivitet, med klickbara länkar.',
  'Publicering, teamtilldelning och inbjudningar görs alltid av en människa i respektive vy.',
  'AI-svar är underlag — verifiera innan delning.'
];

/**
 * Bygger guiden för en användares roller: punkter med rollkrav filtreras
 * bort när ingen av användarens roller matchar, och tomma sektioner tas bort.
 */
export function buildChatGuide(userRoles: Role[]): ChatGuideSection[] {
  return GUIDE.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) => !item.roles || item.roles.some((r) => userRoles.includes(r))
    )
  })).filter((section) => section.items.length > 0);
}
