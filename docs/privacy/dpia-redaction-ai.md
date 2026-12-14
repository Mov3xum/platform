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
