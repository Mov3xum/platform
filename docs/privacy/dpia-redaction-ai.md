# Dataskyddsbedömning — AI-förslag på maskningar i anbud

**Behandling:** handlingens text skickas till Mistral AI för att få förslag
på vad som kan behöva maskas inför utlämnande (CLAUDE.md § 71.7).

**Datum:** 2026-12-14 · **Status:** utkast. Punkterna under "Öppna frågor"
ska vara besvarade innan funktionen används på riktiga anbud.

---

## 1. Beskrivning

| Aspekt | Beskrivning |
| --- | --- |
| Uppgifter | Texten i ett anbud eller en annan upphandlingshandling: affärs- och driftförhållanden (priser, kalkyler, metoder, kunder) och personuppgifter (namn, kontaktuppgifter, cv-uppgifter för konsulter och referenspersoner). Personnummer skrivs över innan texten skickas. |
| Registrerade | Anbudsgivarens företrädare, offererade konsulter och referenspersoner. |
| Vem startar | En handläggare med åtkomst till ärendet (ledningen, den som lade upp handlingen, uttryckligen delade kollegor) trycker på Hämta förslag och bekräftar en ruta som säger vad som skickas och vart. Inget skickas automatiskt. |
| Flöde | Webbläsaren läser sidornas text → appens server (åtkomst, anropsgräns, månadstak, bokföring) → Mistral chat completions (EU) → svar med radnummer och citat → servern behåller bara citat som står i texten → webbläsaren visar förslag → människan godkänner eller avvisar. |
| Lagring hos oss | Texten sparas inte. På ärendet sparas förslagens läge, kategori, lagrum, status och ett kort skäl (högst 120 tecken), samt när och av vem förslag hämtades. Allt gallras med ärendet (365 dagar efter senaste ändring). |
| Mottagare | Mistral AI (Frankrike), personuppgiftsbiträde. Ingen annan. |
| Åtkomst | Samma som ärendet. Förslagen kan inte skrivas med en användartoken; kollektionen är undantagen från chattens läsverktyg. |
| Loggar | Ärendets id, antal rader och antal förslag. Aldrig text. |

## 2. Nödvändighet och proportionalitet

- **Ändamål:** hitta det som kan vara sekretess i långa handlingar, så att
  handläggaren inte missar uppgifter. Utan stödet söks och ritas allt för
  hand.
- **Rättslig grund:** berättigat intresse / rättslig förpliktelse
  (handläggning av begäran om utlämnande med sekretessprövning).
- **Dataminimering:** bara sidornas text, inga filnamn, ingen titel och inga
  uppgifter om ärendet. Personnummer skrivs över. Sidintervallet kan
  begränsas. Skälet som sparas är kort och bär inte citatet.
- **Alternativ:** textsökning och manuell maskning finns kvar och kräver
  ingen AI.

## 3. Risker och åtgärder

| Risk | Åtgärd |
| --- | --- |
| Sekretessbelagd text lämnar plattformen | Sker bara på en människas klick efter en bekräftelse som säger det. Leverantören är EU-baserad med biträdesavtal. Funktionen kan stängas av helt (`MOVEXUM_REDACTION_AI=0`). |
| AI:n missar en uppgift och handläggaren litar på förslagen | Panelen säger att det som inte föreslagits ändå kan vara sekretess, sidor utan läsbar text listas, och den färdiga filen visas för granskning. Ingen automatisk maskning. |
| AI:n hittar på text eller pekar fel | Bara citat som står ordagrant på en skickad rad blir förslag. Rutan visas på sidan innan den godkänns. |
| Text i anbudet försöker styra modellen | Systemprompten behandlar texten som data, modellen har inga verktyg, och svaret kan bara bli rutor. Värsta utfallet är fler eller färre förslag. |
| Förslag maskas av misstag | Ett förslag blir en maskning bara genom ett klick. Väntande förslag räknas upp före export och maskas inte. Godkända förslag går att ångra. |
| Kostnad skenar | Anropsgräns per användare och månadstak per organisation prövas före varje anrop. |

## 4. Bedömning enligt EU:s AI-förordning

Begränsad risk. Stödet pekar ut text; det bedömer inte personer och fattar
inga beslut. Handläggaren informeras om att förslagen kommer från AI och
från vilken leverantör.

## 5. Öppna frågor (avgörs av jurist och ledning)

1. Får anbudstext under sekretess lämnas till ett personuppgiftsbiträde för
   teknisk bearbetning (OSL 10 kap. 2 a §)? Gäller det även före
   tilldelningsbeslutet, när sekretessen är absolut (19 kap. 3 §)?
2. Täcker biträdesavtalet med Mistral den här behandlingen, och hur länge
   sparar leverantören text som skickas till API:t?
3. Ska funktionen vara påslagen för alla som får maska, eller bara för
   ledningen?

---

## Tillägg 2026-12-14: assistenten och anbudsgivarens sekretessbegäran

Två behandlingar har tillkommit (CLAUDE.md § 71.8–71.9). Bedömningen ovan
gäller dem med följande tillägg.

| Aspekt | Assistenten | Sekretessbegäran |
| --- | --- | --- |
| Uppgifter | Handläggarens fråga. Handlingens text bara när handläggaren har kryssat i "Låt assistenten läsa handlingen". Sekretessbegäran när en är upplagd. | Anbudsgivarens brev eller bilaga om vad den vill ha sekretess för: kan innehålla namn och kontaktuppgifter. |
| Vem startar | Handläggaren ställer en fråga. Läsningen av handlingen är avstängd som standard och slås på efter en ruta som säger vad som skickas. | Handläggaren laddar upp eller klistrar in. |
| Lagring hos oss | Inget av samtalet sparas. En tidsstämpel och en loggrad sparas när text ur ärendet skickas. | Den utlästa texten (högst 40 000 tecken per underlag, fem underlag), med personnummer överskrivna. Filen sparas inte. Gallras med ärendet. |
| Till Mistral | Frågan, de senaste turerna i samtalet, sidornas text när läsningen är på, och begäran. Personnummer överskrivna. | De första 5 000 tecknen med varje omgång AI-förslag, upp till 24 000 tecken per fråga till assistenten. |
| Svar | Lagtexten som svaret bygger på hämtas ur plattformens egen kopia (riksdagens öppna data), inte ur modellen. Varje paragrafhänvisning prövas mot den. | — |

**Nya risker och åtgärder**

| Risk | Åtgärd |
| --- | --- |
| Assistenten ger ett felaktigt juridiskt svar som handläggaren litar på | Lagrummen visas ordagrant ur lagtexten; hänvisningar till paragrafer som inte finns flaggas; assistenten säger att den inte beslutar och inte har praxis; texten under varje svar säger att det ska kontrolleras. Risken finns kvar: en riktig paragraf kan tolkas fel. |
| Mer text lämnar plattformen än vid förslagen (hela handlingen per fråga) | Avstängt som standard, uttryckligt val med bekräftelse, bokförs på ärendet. Utan valet skickas bara frågan och begäran. |
| Anbudsgivaren försöker styra modellen genom sin begäran | Begäran märks som data i prompten; modellen har inga skrivverktyg; förslagen kan bara bli rutor på text som står i handlingen. |
| Lagtexten är inaktuell | Versionen ("ändrad t.o.m. SFS …" och hämtdatum) står under varje svar. Texten uppdateras för hand med ett skript. |

**Öppna frågor** — de två ovan (OSL 10 kap. 2 a § och biträdesavtalet) gäller
även assistenten och är skarpare här, eftersom hela handlingen kan följa med
en fråga. En tredje: vem som ansvarar för att lagtexten uppdateras när OSL
ändras.

---

## Tillägg 2026-12-14: handläggarens instruktioner till AI:n

Handläggaren kan skriva instruktioner på ärendet (CLAUDE.md § 71.11): vilka
sorters uppgifter AI:n ska föreslå, även uppgifter som bara framgår indirekt.

| Aspekt | Instruktionerna |
| --- | --- |
| Uppgifter | Handläggarens egen text, högst 4 000 tecken. Ska inte innehålla personuppgifter (panelen säger det). Personnummer skrivs över innan texten sparas. |
| Lagring hos oss | På ärendet, med samma åtkomst och gallring som ärendet. En kopia kan sparas i handläggarens webbläsare som egen standard. |
| Till Mistral | Med varje omgång AI-förslag och varje fråga till assistenten. |

| Risk | Åtgärd |
| --- | --- |
| Handläggaren skriver en personuppgift i instruktionen ("maska allt om Anna Andersson") | Panelen ber om inga personuppgifter; personnummer skrivs över. Ett namn går inte att hindra tekniskt. Uppgiften finns i så fall redan i handlingen, som skickas i samma anrop. |
| Indirekta förslag pekar ut en person eller kund som inte nämns vid namn | Förslaget är en ruta på text som redan står i handlingen och ett kort skäl. Skälet sparas på ärendet (högst 120 tecken) och kan säga vad som röjs. Det ligger i samma skyddade ärende som originalet. |
| En instruktion får AI:n att föreslå för lite | Panelen och resultatvyn säger att förslagen inte är en sekretessprövning. Sökningen och den manuella maskningen är oförändrade. |

