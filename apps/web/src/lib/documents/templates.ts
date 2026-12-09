import type { DocumentKind, DocumentAccent, DocumentTheme } from './types';

// Mall-bibliotek för genererade dokument. Varje mall är en BLUEPRINT: den
// beskriver hur ett professionellt dokument av en viss typ ska struktureras
// (vilka sektioner/slides, vilka primitiver — KPI-kort, callouts, diagram,
// tabeller). Agenten väljer en mall via `template` i `generate_document` och
// fyller den med RIKTIG data (från query_collection). Mallen sätter också
// vettiga defaults (kind + accent) så att varje dokument får ett enhetligt,
// modernt uttryck — inte en generisk friform.
//
// Detta är "rattarna" i förbättrings-loopen (CLAUDE.md § 9.10): justera
// blueprinten här → alla framtida dokument av den typen blir bättre.

export interface DocumentTemplate {
  id: string;
  label: string;
  /** Kort beskrivning (visas för modellen i verktygskatalogen). */
  description: string;
  /** Standardformat. Kan överstyras av modellen vid behov. */
  kind: DocumentKind;
  /** Standard-accenttema. */
  accent: DocumentAccent;
  /** pptx: ljus eller mörk variant (Kommunikationsportalen, § 62). */
  theme?: DocumentTheme;
  /** docx/pdf: rendera som brev (brevmallen, § 62). */
  letter?: boolean;
  /**
   * docx/pdf: omslaget får ett foto ur bildbanken (§ 62.5). Bara
   * Kommunikationsportalens utåtriktade mallar — övriga dokument får
   * omslaget utan foto (photo-policy.ts). Presentationer får alltid foton.
   */
  coverPhoto?: boolean;
  /** Steg-för-steg-struktur (sektioner/slides) som modellen ska följa. */
  outline: string[];
}

export const DOCUMENT_TEMPLATES: DocumentTemplate[] = [
  {
    id: 'investor_onepager',
    label: 'Investerar-onepager',
    description: 'Kompakt en-sidare för investerare: problem, lösning, traction och ask.',
    kind: 'pdf',
    accent: 'blue',
    outline: [
      'Sektion "Översikt": kort paragraf om bolaget + 4 KPI-kort (t.ex. ARR, tillväxt, kunder, IRL).',
      'Sektion "Problem & lösning": 2 paragrafer eller bullets.',
      'Sektion "Traction": ett diagram (line/bar) över nyckeltal över tid + 1 callout (variant accent) med höjdpunkt.',
      'Sektion "Marknad & affärsmodell": kort tabell eller bullets.',
      'Sektion "Vad vi söker": callout (variant info) med beloppet/ask + användning av kapital.'
    ]
  },
  {
    id: 'quarterly_report',
    label: 'Kvartalsrapport',
    description: 'Strukturerad kvartalsrapport för ett bolag: sammanfattning, KPI:er, framsteg, ekonomi, risker, nästa steg.',
    kind: 'pdf',
    accent: 'blue',
    outline: [
      'Sektion "Sammanfattning": callout (variant info) med kvartalets viktigaste punkt + 4 KPI-kort med delta vs förra kvartalet.',
      'Sektion "Framsteg": bullets med vad som gjorts.',
      'Sektion "Ekonomi": diagram (bar) över intäkter/kostnader + tabell med nyckeltal (emphasizeLastColumn).',
      'Sektion "Risker & utmaningar": callout (variant warning).',
      'Sektion "Nästa steg": numrerade/bulletade åtgärder.'
    ]
  },
  {
    id: 'board_deck',
    label: 'Styrelsedeck',
    description: 'Presentation inför styrelsemöte: agenda, KPI:er, höjdpunkter, ekonomi, pipeline, beslut.',
    kind: 'pptx',
    accent: 'blue',
    outline: [
      'Slide layout "section" "Agenda" med punkterna i subheading eller bullets.',
      'Slide layout "kpi": 4 KPI-kort (nyckeltal med delta).',
      'Slide layout "content" "Höjdpunkter": bullets + ev. callout.',
      'Slide layout "chart" "Ekonomi": diagram över intäkter/burn över tid.',
      'Slide layout "table" "Pipeline": tabell över affärer/bolag.',
      'Slide layout "content" "Risker": callout (variant warning).',
      'Slide layout "content" "Beslut & frågor": bullets med det styrelsen ska besluta.'
    ]
  },
  {
    id: 'pitch_deck',
    label: 'Pitch deck',
    description: 'Klassiskt pitch-deck: problem, lösning, marknad, produkt, traction, affärsmodell, team, ask.',
    kind: 'pptx',
    accent: 'purple',
    outline: [
      'Slide "section" per kapitel-rubrik vid behov.',
      'Slide "content" Problem (3 bullets).',
      'Slide "content" Lösning (3 bullets + callout).',
      'Slide "kpi" Marknad (TAM/SAM/SOM som KPI-kort).',
      'Slide "content" Produkt.',
      'Slide "chart" Traction (tillväxtdiagram).',
      'Slide "content" Affärsmodell.',
      'Slide "content" Team (bullets).',
      'Slide "content" Ask (callout variant accent).'
    ]
  },
  {
    id: 'portfolio_overview',
    label: 'Portföljöversikt',
    description: 'Översikt över hela inkubatorportföljen: nyckeltal, fördelning per sektor/fas, höjdpunkter.',
    kind: 'pptx',
    accent: 'teal',
    outline: [
      'Slide "kpi": portfölj-KPI:er (antal bolag, aktiva, total kapitalrest, snitt-IRL).',
      'Slide "chart" Fördelning per fas: donut-diagram.',
      'Slide "chart" Sektorfördelning: bar-diagram.',
      'Slide "table" Topp-bolag: tabell (emphasizeLastColumn på ett nyckeltal).',
      'Slide "content" Höjdpunkter & uppmärksamhet: bullets + callout.'
    ]
  },
  {
    id: 'financial_summary',
    label: 'Finansiell sammanställning',
    description: 'Excel-sammanställning av finansiella nyckeltal med formler för summor, andelar och förändring.',
    kind: 'xlsx',
    accent: 'blue',
    outline: [
      'Blad "Översikt": en rad per år eller post (kolumntyper number/currency/percent). Sista raden "Summa" med =SUM(...)-formler — inte färdiga tal.',
      'Beräknade kolumner (marginal, andel, förändring mot föregående år) skrivs som formler, t.ex. "=C2/B2" och "=(B3-B2)/B2".',
      'Ev. blad "Per bolag" med en rad per bolag och relevanta kolumner.',
      'Använd kolumntyper currency för SEK-belopp, percent för andelar (0.25 = 25 %). Summaraden: fet med kantlinje ovanför (formats).'
    ]
  },
  {
    id: 'budget',
    label: 'Budget eller kalkyl',
    description: 'Excel-budget: poster och perioder med formler för radsummor, kolumnsummor och andelar.',
    kind: 'xlsx',
    accent: 'blue',
    outline: [
      'Blad "Budget": kolumn A = post, en kolumn per period (type currency), sista kolumnen "Summa" = SUM över raden ("=SUM(B2:E2)").',
      'Sista raden "Summa" = SUM per kolumn ("=SUM(B2:B9)"); fet med kantlinje ovanför (formats). Lås första kolumnen (freeze_columns 1).',
      'Antaganden som formlerna bygger på (t.ex. prisökning, moms) läggs i ett eget blad "Antaganden" och refereras: "=B2*(1+Antaganden!B2)".',
      'Hitta inte på belopp: fråga efter dem eller lämna cellerna tomma så att användaren fyller i dem.'
    ]
  },
  {
    id: 'company_profile',
    label: 'Bolagsprofil',
    description: 'Word-dokument: bolagsbeskrivning, team, milstolpar och ekonomi.',
    kind: 'docx',
    accent: 'blue',
    outline: [
      'Sektion "Om bolaget": paragraf + 3–4 KPI-kort.',
      'Sektion "Team": bullets.',
      'Sektion "Milstolpar": bullets eller tabell.',
      'Sektion "Ekonomi": diagram + tabell.',
      'Sektion "Sammanfattning": callout.'
    ]
  },
  {
    id: 'coach_briefing',
    label: 'Coach-briefing',
    description: 'Mötesförberedelse inför coachning: ögonblicksbild, senaste aktivitet, fokusområden, talpunkter.',
    kind: 'pdf',
    accent: 'green',
    outline: [
      'Sektion "Ögonblicksbild": 4 KPI-kort (fas, IRL, status, nästa steg).',
      'Sektion "Senaste aktivitet": bullets.',
      'Sektion "Fokusområden": callout (variant accent).',
      'Sektion "Talpunkter": bullets/frågor att ta upp.'
    ]
  },
  {
    id: 'status_memo',
    label: 'Status-PM',
    description: 'Kort statusnotis (1 sida): sammanfattning + punkter + nästa steg.',
    kind: 'docx',
    accent: 'blue',
    outline: [
      'Sektion "Sammanfattning": callout (variant info).',
      'Sektion "Status": bullets.',
      'Sektion "Nästa steg": bullets.'
    ]
  },
  // ── Kommunikationsportalen (§ 62): generella mallar i Movexums profil ──
  {
    id: 'presentation_light',
    label: 'Presentation (ljus)',
    description: 'Generell presentation i Movexums profil på ljus bakgrund: omslag, agenda, budskap, fakta, avslut.',
    kind: 'pptx',
    accent: 'blue',
    theme: 'light',
    outline: [
      'Slide "section" "Agenda" med 3–5 punkter i subheading.',
      'Sätt `eyebrow` till en kort etikett (t.ex. "Frukostmöte", "Styrelsemöte").',
      'En slide "content" per huvudbudskap: rubrik som ÄR budskapet (en mening), 3–5 korta bullets, ev. callout.',
      'Dela upp i 2–4 delar med slide "section" (får ett foto ur bildbanken och vit text).',
      'Slide "kpi" när det finns siffror att visa (max 4 nyckeltal, bara siffror ur underlaget).',
      'Slide "chart" eller "table" när data visas — föredra diagram (andelar som "pie" blir liggande staplar).',
      'Slide "quote" om det finns ett citat från en kund/partner/bolag (helbild med foto).',
      'Avsluta med slide "content" "Nästa steg" eller "Kontakt" (bullets).'
    ]
  },
  {
    id: 'presentation_dark',
    label: 'Presentation (mörk)',
    description: 'Samma presentation på svart bakgrund — för scen, event och storskärm.',
    kind: 'pptx',
    accent: 'blue',
    theme: 'dark',
    outline: [
      'Slide "section" "Agenda" med 3–5 punkter i subheading.',
      'En slide "content" per huvudbudskap: rubrik som ÄR budskapet (en mening), 3–5 korta bullets, ev. callout.',
      'Slide "kpi" när det finns siffror att visa (max 4 KPI-kort, bara siffror ur underlaget).',
      'Slide "chart" eller "table" när data visas — föredra diagram.',
      'Slide "quote" om det finns ett citat.',
      'Avsluta med slide "content" "Nästa steg" eller "Kontakt".'
    ]
  },
  {
    id: 'report',
    label: 'Rapport',
    description: 'Generell rapport i Movexums profil (PDF): sammanfattning, bakgrund, resultat, analys, slutsatser.',
    kind: 'pdf',
    accent: 'blue',
    outline: [
      'Sektion "Sammanfattning": callout (variant info) med rapportens viktigaste slutsats i 2–3 meningar + ev. 3–4 KPI-kort.',
      'Sektion "Bakgrund och syfte": 1–2 paragrafer.',
      'Sektion "Genomförande": paragraf + bullets.',
      'Sektion "Resultat": diagram och/eller tabell + paragrafer som tolkar dem.',
      'Sektion "Analys": paragrafer, ev. callout (variant accent) med insikt.',
      'Sektion "Slutsatser och rekommendationer": numrerade bullets.',
      'Sektion "Nästa steg": bullets med vem som gör vad.'
    ]
  },
  {
    id: 'letter',
    label: 'Brev',
    description: 'Brev i Movexums brevmall (Word): brevhuvud, mottagare, ort och datum, ämnesrad, brödtext, hälsning och signatur.',
    kind: 'docx',
    accent: 'blue',
    letter: true,
    outline: [
      'Sätt `title` till brevets ämnesrad (kort, utan "Angående").',
      'Fyll `letter`: recipient (adressrader), place + date, greeting ("Hej <förnamn>,"), closing ("Med vänliga hälsningar") och signature (namn, titel, organisation — fråga användaren om det saknas).',
      'Brödtexten i `sections`: en sektion utan rubrik med 2–5 korta paragrafer. Rubriker bara om brevet är långt.',
      'Inga KPI-kort eller diagram i brev.'
    ]
  },
  {
    id: 'program_onepager',
    label: 'Onepager (projekt, program, event)',
    description: 'En-sidare i Movexums profil för ett projekt, program eller event: vad, för vem, varför, hur, när, kontakt.',
    kind: 'pdf',
    coverPhoto: true,
    accent: 'blue',
    outline: [
      'Sektion "I korthet": callout (variant info) med en mening om vad det är och för vem.',
      'Sektion "Varför": 1 kort paragraf.',
      'Sektion "Det här får du": 3–5 bullets.',
      'Sektion "Upplägg och tider": tabell (t.ex. datum, moment, plats) eller bullets.',
      'Sektion "Så kommer du med / Kontakt": bullets med anmälan, kontaktperson och länk.',
      'Håll allt på EN sida: korta texter, max ett element per sektion utöver text.'
    ]
  },
  {
    id: 'press_release',
    label: 'Pressmeddelande',
    description: 'Pressmeddelande i Movexums profil (Word): rubrik, ingress, brödtext, citat, fakta, presskontakt och "Om Movexum".',
    kind: 'docx',
    coverPhoto: true,
    accent: 'blue',
    outline: [
      'Sätt `eyebrow` till "Pressmeddelande", `title` till rubriken (nyheten i en mening, högst 12 ord) och `subtitle` till ort och datum.',
      'Sektion utan rubrik: ingressen som EN paragraf på 2–3 meningar som svarar på vem, vad, när, var och varför.',
      'Sektion utan rubrik: brödtexten som 2–4 korta paragrafer, det viktigaste först. Inga superlativ.',
      'Citat som `quote` — bara citat som användaren gett eller godkänt. Saknas citat: skriv "[fyll i: citat från …]" som paragraf.',
      'Sektion "Fakta": 3–5 bullets med siffror och datum ur underlaget (utelämna sektionen om underlag saknas).',
      'Sektion "Presskontakt": bullets med namn, roll, telefon och e-post — fråga användaren, hitta aldrig på.',
      'Sektion "Om Movexum": en kort paragraf (hämta den ur kunskapsbasen om den finns där).',
      'Inga KPI-kort eller diagram.'
    ]
  },
  {
    id: 'event_invitation',
    label: 'Inbjudan (event)',
    description: 'Inbjudan på en sida (PDF) att bifoga eller skriva ut: vad, varför, program, praktiskt och anmälan.',
    kind: 'pdf',
    coverPhoto: true,
    accent: 'blue',
    outline: [
      'Sätt `eyebrow` till eventets typ (t.ex. "Frukostmöte"), `title` till eventets namn och `subtitle` till datum, tid och plats.',
      'Sektion "Välkommen": en kort paragraf om varför man ska komma och vem det är för.',
      'Sektion "Program": tabell (Tid, Punkt) eller 3–6 bullets.',
      'Sektion "Praktiskt": bullets med datum, tid, plats, kostnad och sista anmälningsdag.',
      'Sektion "Anmälan": callout (variant info) med hur man anmäler sig och vem man frågar.',
      'Håll allt på EN sida. Datum, tid och plats får aldrig gissas — fråga om de saknas.'
    ]
  },
  {
    id: 'event_program',
    label: 'Program och körschema',
    description: 'Program för deltagarna och körschema för arrangören (Word): tider, punkter, ansvariga och förberedelser.',
    kind: 'docx',
    coverPhoto: true,
    accent: 'blue',
    outline: [
      'Sektion "Översikt": en paragraf om eventet + bullets med datum, plats, värd och antal deltagare.',
      'Sektion "Program": tabell med kolumnerna Tid, Punkt, Vem — det deltagarna ser.',
      'Sektion "Körschema": tabell med kolumnerna Tid, Moment, Ansvarig, Teknik och behov — det arrangören följer, med marginal mellan punkterna.',
      'Sektion "Att förbereda": bullets som checklista (lokal, teknik, förtäring, skyltning, utvärdering).',
      'Sektion "Kontakt på plats": bullets med namn och roll.',
      'Tiderna ska gå ihop: varje punkt börjar när den förra slutar. Fråga om start- och sluttid saknas.'
    ]
  },
  {
    id: 'communication_plan',
    label: 'Kommunikationsplan',
    description: 'Kommunikationsplan (Word) för en lansering, ett event eller ett projekt: mål, målgrupper, budskap, aktiviteter och uppföljning.',
    kind: 'docx',
    coverPhoto: true,
    accent: 'blue',
    outline: [
      'Sektion "Bakgrund och mål": en paragraf + 2–4 bullets med mål som går att följa upp.',
      'Sektion "Målgrupper": tabell med kolumnerna Målgrupp, Vad de ska veta eller göra, Kanal.',
      'Sektion "Budskap": callout (variant accent) med huvudbudskapet i en mening + 3 bullets med stödbudskap.',
      'Sektion "Aktiviteter": tabell med kolumnerna När, Aktivitet, Kanal, Ansvarig — i tidsordning.',
      'Sektion "Uppföljning": bullets med vad som mäts, hur och när.',
      'Sektion "Risker och öppna frågor": bullets.',
      'Ansvariga och datum kommer från användaren — skriv "[fyll i: …]" där de saknas.'
    ]
  }
];

export function getTemplate(id: string | undefined): DocumentTemplate | undefined {
  if (!id) return undefined;
  return DOCUMENT_TEMPLATES.find((t) => t.id === id);
}

/** Kompakt katalog (id + label + beskrivning) för verktygsbeskrivning/guidance. */
export function listTemplateSummaries(): string {
  return DOCUMENT_TEMPLATES.map((t) => `• ${t.id} (${t.kind}) — ${t.label}: ${t.description}`).join('\n');
}

/** Full blueprint-text för en vald mall (injiceras som guidance vid behov). */
export function templateOutlineText(id: string): string {
  const t = getTemplate(id);
  if (!t) return '';
  return [
    `Mall: ${t.label} (${t.id}), format ${t.kind}, accent ${t.accent}${t.theme ? `, tema ${t.theme}` : ''}${t.letter ? ', brevlayout' : ''}.`,
    'Följ denna struktur:',
    ...t.outline.map((o, i) => `${i + 1}. ${o}`)
  ].join('\n');
}

export const TEMPLATE_IDS = DOCUMENT_TEMPLATES.map((t) => t.id);
