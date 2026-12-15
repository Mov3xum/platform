# DPIA — Personal (HR för Movexums egen personal)

**Behandling:** uppgifter om Movexums anställda och konsulter i modulen
Personal (CLAUDE.md § 72): anställning, ledighet och frånvaro (även
sjukfrånvaro), friskvårdskvitton, bekräftade policyer, personaldokument med
signatur, checklistor vid introduktion och avslut, arbetsmiljörapporter,
medarbetarsamtal och löneunderlag.

**Datum:** 2026-12-15 · **Status:** utkast. **Ska godkännas av maintainer
och HR-ansvarig innan modulen används i produktion.** Omprövas vid
ändringarna i § 6.

---

## 1. Systematisk beskrivning

| Aspekt | Beskrivning |
| --- | --- |
| Registrerade | Movexums personal med konto i plattformen (roller admin, incubator_lead, coach, mentor). Inga bolagsmedlemmar, inga sökande. |
| Uppgifter | Anställningsform, start- och slutdatum, närmaste chef, sysselsättningsgrad, semesterdagar per år och sparade dagar. Ledighet: typ, datum, antal dagar, status, kort kommentar. Friskvård: belopp, datum, vad kvittot gäller, kvittot som fil. Policyer: vem som bekräftat vilken version och när. Dokument: fil, typ, signaturer (namn, tid, filens kontrollsumma, hash av IP-adress). Checklistor: punkter och vem som bockat av. Arbetsmiljö: händelse, utredning, åtgärd, ansvarig. Samtal: frågor, medarbetarens svar, chefens anteckningar, sammanfattning, överenskommelser. |
| Särskilda kategorier | **Sjukfrånvaro och VAB** (art. 9, hälsa) — bara typ och datum. Arbetsmiljörapporter och samtal är fritext och kan innehålla hälsouppgifter om någon skriver dem. Diagnoser, läkarintyg och personnummer efterfrågas inte och lagras inte som fält. Uppladdade dokument (t.ex. anställningsavtal) kan innehålla personnummer; plattformen läser inte filernas text. |
| Lagring | PocketBase i EU, egen drift. Elva kollektioner där alla API-regler är null: bara servern läser och skriver, efter åtkomstkontroll i kod. Filer är skyddade och lämnas bara via en route som prövar åtkomsten. |
| Åtkomst | Personen själv, närmaste chef och utpekade HR-ansvariga — se tabellen i CLAUDE.md § 72.1. Rollen admin ger ingen åtkomst. Kollegor ser bara att någon är borta och när, aldrig varför. HR ser inte innehållet i medarbetarsamtal. |
| Mottagare | Ingen tredje part. Notiser skickas i plattformen. Löneunderlaget laddas ned av HR och lämnas till den som gör lönen (utanför plattformen). |
| AI | Ingen AI läser, sammanfattar eller bedömer personaldata. Kollektionerna är spärrade för chattens läsverktyg. Undantag: verktyget `my_hr_balance` ger den inloggades egna semester- och friskvårdssaldo till chatten (Mistral, EU, biträdesavtal) på personens egen fråga — aldrig sjukfrånvaro, aldrig andras uppgifter. |

## 2. Nödvändighet och proportionalitet

- **Ändamål:** hantera anställningen — ledighet, förmåner, dokument,
  arbetsmiljöarbete och samtal — utan lösa filer och mejl.
- **Rättslig grund:** avtal (art. 6.1 b, anställningen); rättslig
  förpliktelse (art. 6.1 c — semesterlagen, sjuklönelagen, arbetsmiljölagen
  och AFS 2023:1 om systematiskt arbetsmiljöarbete); berättigat intresse
  (art. 6.1 f — policybekräftelser, checklistor). Sjukfrånvaro: art. 9.2 b
  (skyldigheter inom arbetsrätten).
- **Dataminimering:** typ av frånvaro visas inte för kollegor och står inte i
  notiser, audit-rader eller loggar. Chefen ser inte friskvård eller dokument.
  Fritext personnummer-saneras och kapas. IP-adress lagras bara som hash.
  Formulären ber uttryckligen om inga diagnoser.
- **Rättigheter:** personen ser sina egna uppgifter på sidorna (art. 15) och
  kan ta tillbaka ansökningar och kvitton som inte beslutats. Rättelse görs
  av HR i registret. **Samlad export av en persons uppgifter är inte byggd**
  — görs för hand av HR tills vidare.

## 3. EU AI Act

Ingen AI-funktion i modulen → ingen riskklass. AI som bedömer, rangordnar
eller fördelar arbete till anställda är högrisk (bilaga III p. 4). Sådant får
inte läggas till — t.ex. AI-sammanfattning av medarbetarsamtal, förslag på
beslut om ledighet eller analys av sjukfrånvaro — utan ny DPIA och juridisk
bedömning.

## 4. Risker och åtgärder

| Risk | Åtgärd | Kvar |
| --- | --- | --- |
| Obehörig läser sjukfrånvaro eller samtal | Server-only-kollektioner; åtkomst prövas i kod per anrop; admin har ingen åtkomst; prövat i webbläsaren med fyra roller | Den som har databasens superuser-uppgifter (drift) kan läsa allt |
| HR-ansvarig ser mer än nödvändigt | HR når inte samtalens innehåll; HR-uppdraget är namngivet och loggas när det ändras | HR ser all frånvaro, alla kvitton och dokument — nödvändigt för uppgiften |
| Anonym arbetsmiljörapport går att spåra | Ingen avsändare sparas, notisen bär ingen avsändare, ingen audit-rad | Tidpunkt och innehåll kan avslöja avsändaren i en liten organisation |
| Hälsouppgifter i fritext | Formulären avråder; personnummer saneras | Fritext kan inte filtreras fullt ut |
| Löneunderlaget sprids | Bara HR; varje nedladdning loggas; texten på sidan säger vem filen får lämnas till | Filen ligger sedan utanför plattformen |
| Uppgifter sparas för länge | — | **Ingen automatisk gallring är byggd.** Se § 5 |
| Signatur ifrågasätts | Namn, avsikt, tid, filens kontrollsumma och IP-hash sparas; ändrad fil kan inte signeras | Avancerad elektronisk signatur, inte BankID |

## 5. Lagringstid — beslut som krävs

Plattformen gallrar inte personaldata av sig själv. HR behöver bestämma och
följa en rutin. Förslag att utgå från:

| Uppgift | Förslag |
| --- | --- |
| Frånvaro och löneunderlag | 7 år efter kalenderåret (bokföringslagen, om underlaget ligger till grund för lön) |
| Friskvårdskvitton | 7 år (bokföring) |
| Anställningsavtal och signaturer | 2 år efter avslutad anställning (preskription för anspråk), längre om det finns skäl |
| Medarbetarsamtal | Tas bort när anställningen upphör, eller efter 2 år |
| Arbetsmiljörapporter | Minst 5 år för olyckor och allvarliga tillbud (AFS 2023:1) |
| Policybekräftelser och checklistor | Tas bort när anställningen upphör |

När ett användarkonto raderas tas personens rader bort med det (cascade).
Det ska därför göras först när lagringstiden gått ut.

## 6. Omprövas om

- AI ska läsa eller bedöma något i modulen.
- Läkarintyg, löneuppgifter eller personnummer ska lagras som fält.
- BankID eller annan extern signeringstjänst kopplas in.
- Löneunderlaget ska skickas direkt till ett lönesystem (ny mottagare).
- Bolagsmedlemmar eller sökande ska omfattas.
- Chefer ska se mer än i dag, eller HR ska se samtalens innehåll.

## 7. Öppna frågor till Movexum

1. Vem är HR-ansvarig (en eller flera)?
2. Gäller kollektivavtal som ändrar semesterår, antal dagar eller regler för
   sparade dagar?
3. Vilket friskvårdsbelopp gäller, och för vilka anställningsformer?
4. Vilket lönesystem används, och vilket format vill det ha?
5. Lagringstiderna i § 5.
6. Ska arbetsmiljörapporter även gå till skyddsombud?
