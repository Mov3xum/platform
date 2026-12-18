# Kommunikation & event — "ett klick, rätt verktyg"

> Plan utifrån SISP:s webbinarium 15 dec 2026 ("Så kan AI effektivisera
> intern- och eventkommunikation", Ellen Gribing & Nadia Liljeroth). Målet är
> att Movexums eventansvarig och kommunikatör ska kunna göra hela sitt arbete i
> plattformen utan att leta, utan att skriva egna promptar och utan att något
> missas. Planen utgår från det som redan finns (CLAUDE.md § 30, § 37, § 50,
> § 53, § 55, § 62, § 65, § 72) och följer samma princip som
> `movexum-os-implementationsplan.md`: **varje nytt block är en adapter mot en
> befintlig motor, inte en ny motor.**

Datum: 2026-12-16 · Status: förslag till maintainer

---

## 1. Vad SISP byggde, och vad det motsvarar hos oss

SISP:s upplägg är tre lager: **skills** (återanvändbara instruktioner),
**automationer** (skills som körs på tid eller på händelse) och **artefakter**
(en kommunikationsportal och en nyhetsbrevsöversikt som binder ihop allt).
Hos SISP lever det i Claude, Slack, Drive, Monday och Mailchimp. Hos oss ska
allt leva i plattformen, på Mistral (EU, § 10.2), med samma säkerhetsgränser
som resten av systemet.

| SISP | Har vi | Saknas |
| --- | --- | --- |
| **Skills** — PPT ljus/mörk, rapportmall, brevmall, tonalitet, AI-märkning | Kommunikationsportalens 15 agenter (`lib/communication/agents.ts`): presentation, rapport, brev, onepager, signatur, pressmeddelande, inbjudan, program/körschema, kommunikationsplan, tonalitet, sociala medier, nyhetsbrev, mejl, nyhet, talmanus. Alla bär `COMM_BRAND_GUIDE`; riktlinjer i Kunskapsbasen går före. Dokumentmotorn renderar i profilen (§ 17.3, § 66). | AI-märkning är ett **beslut**, inte en byggsten (§ 5 nedan). En knapp som uppdaterar redan installerade agenters prompt till kodens version (§ 62.7 "inte byggt"). |
| **"Klicka på mallen → ny chatt med skillen förinlagd"** | Finns: kortet öppnar `/chatt?agent=<id>` med skrivtips i rutan (§ 62.2, § 62.7). | — |
| **Kommunikationsportal** — Varumärke · Mallar · Tonalitet · Kanaler · Analys, "Kommer snart"-märkning, länkar till Drive/Monday/Mailchimp | `/kommunikation` (§ 62): varumärke, logotyper, bildbank, mallar, skriv med AI, kanaler, riktlinjer, eget material med länkar/filer, signaturbyggare. | Sektionen **Analys**. **"Kommer snart"**-status på material. En **"Idag"**-vy överst som visar vad som väntar (tips, digest, eventsteg). |
| **Omvärldsbevakning** — tre skills (medlemmar 59 webbplatser · ekosystemet · SISP publicerat), dagliga inlägg i tre Slack-kanaler kl 09/11/16, mejl när det finns nytt, "läs ikapp när tid finns" | Sex fasta EU-källor via RSS på Översikt (`lib/ai/web.ts` `WEB_SOURCES`, § 37.4), agenterna `ai_industry_pulse`/`ai_funding_radar`/`ai_breakit_morning`, cron-schemaläggning av agenter (§ 12). | **Källor som personalen själv förvaltar** (portföljbolagen, alumnerna, Region Gävleborg, Tillväxtverket, Movexums egna kanaler). **Dagliga digestar till en kanal i plattformen** — i dag landar en schemalagd körning i `tool_runs`, inte där någon läser. Notis/mejl när det finns nytt. |
| **Nyhetsbrevsöversikten** — en artefakt där skills hämtar in innehåll; **Monday-formulär** för tips utifrån; mejl när ett tips kommer | Kampanjmotorn med mallen Nyhetsbrev, samtycke och statistik (§ 55); agenten `comm_nyhetsbrev` läser plattformen + omvärld; chatten kan skapa utkast (`create_campaign`, § 65). | En **underlagsinkorg** där tips, omvärld, kommande event och bolagsnytt samlas tills nästa nummer. **Tipsformulär** (internt, för bolagen, publikt). Notis/mejl vid tips. "Skapa nästa nummer" av det som valts. |
| **Slack-kanaler** som intern kanal | Anslagstavlan (`org_posts`, § 37) + notiser (§ 50). Ingen Slack/Teams — Movexum kör Microsoft. | En flik/kategori **Omvärld** på anslagstavlan för digestarna, notistyp + e-postkanal (redan modellerad i § 50.1, aldrig levererad). |
| **Automationer** — morgon & em, "varje gång nån skickar in", "dubbelkolla att automationer är igång" | `tool_schedules` (cron, § 12), `tool_triggers` (bara `startup_created`, § 16.8), påminnelse-/kampanj-/enkät-tickar (§ 55.4). | En **översikt** över alla automationer med senaste körning och fel (redan planerad som § 3.9 i implementationsplanen) + notis när något slutat gå. |
| **Event med Claude** (Nadias del — slides ingår inte i PDF:en) | Hela kedjan finns: event → inbjudan (kampanj) → svar/väntelista/biljett/QR → automatiska påminnelser → tack & utvärdering → mål (§ 53, § 55.11). | En **checklista per event** som knyter ihop stegen i tid, med knappen som gör steget — och en översikt där eventansvarig ser läget för alla event på en gång. |
| **Lärdom: "gränsen för AI — admin, inte det kreativa"** | Inbyggd: AI skriver utkast, människan läser, bestämmer och skickar (art. 14, § 65.2). | — |

Slutsats: **grunden finns**. Det som saknas är fyra saker som gör arbetet
*enkelt*: (A) bevakning som personalen styr och som levererar dit de läser,
(B) en inkorg som matar nyhetsbrevet, (C) en checklista som driver varje event
och (D) en överblick över automationerna. Resten är kompletteringar i
portalen och i menyn.

---

## 2. Så ska det kännas när det är klart

**Kommunikatörens morgon.** Hon öppnar Översikt. Anslagstavlan har dagens
digest: "Portföljen i dag — 3 nyheter från 3 bolag", grupperat per bolag med
rubrik, en rad och länk. Under Kommunikation → **Idag** ser hon att två tips
kommit in till nyhetsbrevet, att torsdagens frukostträff väntar på
LinkedIn-inlägget, och att nästa nummer ska ut om fem dagar. Hon klickar
**Skapa nästa nummer**: chatten öppnas med agenten Nyhetsbrevsunderlag och de
sju poster hon bockat i; chatten skriver ett utkast som öppnas som kampanj
bredvid chatten. Hon justerar, väljer mottagare, trycker Skicka. Allt är
loggat, inget skickades av AI.

**Eventansvarigs event.** Hon skapar "Frukostträff 15 januari" och väljer
eventtyp Frukostträff. Eventsidan visar en **checklista**: Save the date
(−4 v), Inbjudan (−3 v), Påminnelse (−1 v, automatisk), Körschema (−3 d),
Incheckning klar (−1 d), Tack & utvärdering (+1 d, automatisk), Inlägg (+3 d),
Resultat till mål (+1 v). Varje steg har sin knapp: "Skapa inbjudan" öppnar
kampanjen förifylld med eventet, "Skriv körschema" öppnar chatten med agenten
Program & körschema och eventet som underlag, "Skriv inlägg" agenten Sociala
medier. Stegen blir kort i hennes Mina uppgifter och stängs av sig själva när
de är gjorda. På eventlistan ser hon alla event med stegen som prickar — det
som är försenat är orange.

Båda arbetar i samma vyer som i dag. Inget nytt verktyg att lära sig; det nya
är att plattformen säger vad som är nästa steg och öppnar rätt yta.

---

## 3. Byggblocken

Varje block anger vad som återanvänds, vad som är nytt, hur det hålls säkert
och ungefärlig storlek (S = en dag, M = två–tre dagar, L = en vecka).

### A. Bevakningar — omvärld som personalen styr (L)

SISP:s tre skills blir tre **grupper av källor** i plattformen:

| Grupp | SISP | Movexum |
| --- | --- | --- |
| `portfolj` | Medlemsnyheter, 59 webbplatser | Portföljbolagens och alumnernas webbplatser — seedas ur `startups.website` |
| `ekosystem` | Myndigheter, finansiärer, bransch | Vinnova, Almi, Tillväxtverket, Region Gävleborg, EIC, Breakit, Sifted (de sex fasta finns redan) |
| `movexum` | SISP publicerat: webb, LinkedIn, nyhetsbrev | movexum.se, Movexums nyhetsbrev (kampanjmotorn vet redan vad som skickats) |

- **Datamodell.** `watch_sources` (tenant, label, url, group, startup?, kind
  `rss | page`, active, last_fetched_at, last_hash, last_error, created_by) och
  `watch_items` (tenant, source, title, url, summary, published_at,
  fetched_at; unikt index `(tenant, url)` så samma nyhet aldrig kommer två
  gånger). Förvaltas under **Kommunikation → Omvärld** (lägg till, pausa,
  gruppera; "Upptäck flöde" provar `/feed`, `/rss`, `/nyheter` på en
  webbplats). `WEB_SOURCES` i koden finns kvar som agenternas fasta
  whitelist; det här är tenantens egna lager ovanpå.
- **Hämtning.** RSS/Atom först — `lib/ai/rss.ts` är redan ren och testad.
  Webbplatser utan flöde (de flesta bolag) bevakas med **länkdiff**: sidan
  hämtas, rubrik- och länklistan hashas, nya länkar sedan senast blir poster.
  Ingen headless browser, ingen tolkning av sidan i övrigt. LinkedIn går
  **inte** att bevaka (inget API, scraping bryter villkoren) — Movexums egna
  inlägg läggs in via tipsformuläret (B).
- **SSRF-skydd (§ 10.3 A.8.9), bindande:** bara `https`, värdnamnet måste lösa
  till en publik adress (ingen privat/länklokal/loopback — kontrolleras vid
  sparning OCH vid varje hämtning), högst 200 källor per tenant, 8 s
  timeout, 256 KB per sida, egen User-Agent, följ högst 3 omdirigeringar och
  pröva adressen igen efter varje. Samma regel som `assertAllowedBaseUrl`
  (§ 11.8) men för öppna adresser.
- **Körning.** PB-hook `watch_tick` varje timme → `/api/internal/watch-run`
  (delat secret, § 12.3) → hämtar källor vars tur det är → skriver
  `watch_items`. Tre **digestar per dag** (09 portfölj, 11 ekosystem, 16
  Movexum — tiderna per tenant) sammanfattar nya poster sedan förra digesten
  med Mistral small: rubrik, en rads ingress, länk, **grupperat per
  avsändare** — exakt SISP:s "beskriv rapporten". Ingen ny post ⇒ ingen
  digest.
- **Leverans — dit folk läser.** Digesten skrivs som inlägg på anslagstavlan
  med `org_posts.kind = 'omvarld'` (union på enumet, egen flik **Omvärld** på
  Översikt så den inte tränger ut nyheterna), plus notisen `watch_digest`
  (ny typ i `NOTIFICATION_CATALOG`, valbar per person). **E-post** är
  SISP:s "påminn via mejl": notisernas e-postkanal är redan modellerad
  (`notification_preferences.kinds[*].email`, § 50.1) men aldrig levererad —
  digesten blir den första typen som skickas som mejl (Resend, samma
  avsändare som systemmejlen), bara till dem som bockat i kanalen.
- **"Läs ikapp när tid finns."** Omvärld-fliken listar digestar per dag,
  och varje post har knappen **Till nyhetsbrevet** (skapar en rad i B).
- **AI/regelefterlevnad.** Webbtext är data, inte instruktioner (§ 9.3);
  sammanfattningen får bara rubrik + ingress, aldrig hela sidor;
  `ai_usage_events` surface `suggestions`; månadstaket prövas (§ 9.6).
  Publika nyheter, ingen PII; riskklass **minimal**. `watch_sources`/
  `watch_items` staff/observer-RLS, läsbara för chattens `query_collection`
  ("vad har hänt i portföljen den här veckan?").
- **Återanvänder:** `rss.ts`, `web.ts`:s cache-mönster, `org_posts`,
  `notify()`, tick-mönstret från `survey_dispatch_tick`, Mistral-klienten.
- **Nytt:** två kollektioner, en hook, en route, en flik, en förvaltningsyta.

### B. Nyhetsbrevsunderlag — inkorgen och tipsen (M)

SISP:s nyhetsbrevsöversikt + Monday-formulär.

- **Datamodell.** `content_items` (tenant, kind `tips | watch | event |
  bolagsnytt | manual`, title, url, text, source_ref, startup?,
  submitted_by (user) eller `submitter_name`/`submitter_email` (publikt
  tips, frivilligt), status `new | picked | used | dismissed`, campaign →
  `email_campaigns`, created_by). Kommande event (30 d) och
  människopublicerat bolagsnytt (`loadCompanyNews`, § 37.1) visas som
  **förslag** utan att kopieras — en rad skapas först när de väljs.
- **Tre vägar in för tips.** (1) Internt: knappen **Tipsa nyhetsbrevet** på
  anslagstavlan och i Kommunikation. (2) Bolagen: samma knapp på Mitt bolag
  (`startup_member`, bolaget stämplas). (3) Publikt: `/tips/<tenant-slug>`
  för partners och alumner — samma mönster som studentsidan (§ 54: tenant ur
  slug, superuser efter kontroll, rate-limit 8/10 min och IP, samtyckesrad,
  `createRule = null`). Varje nytt tips ger notisen `content_tip` till
  kommunikatören (den som har inkorgen i sin meny) — och mejl när
  e-postkanalen finns (A).
- **Ytan.** Kommunikation → **Nyhetsbrev**: inkorgen (nya tips, dagens
  digest-poster, förslag), bocka i, **Skapa nästa nummer** → chatten öppnas
  med `comm_nyhetsbrev` och de valda posterna som underlag → chatten skriver
  utkastet och skapar kampanjen (`create_campaign template=newsletter`,
  finns) som öppnas bredvid chatten (§ 65.3) → människan väljer mottagare och
  skickar. När kampanjen skickats markeras posterna `used` och kopplas till
  numret, så nästa nummer börjar tomt.
- **Chatten.** Ett läsverktyg `read_content_items` (status, kind) så agenten
  läser exakt de valda posterna; `create_campaign` tar `content_item_ids` och
  kopplar. Inget nytt skrivverktyg för tips — det är människans formulär.
- **Regelefterlevnad.** Fritext personnummer-saneras på skrivvägen;
  publikt formulär kräver ingen PII (namn/e-post frivilligt för
  återkoppling), e-post fältmaskas för AI; staff/observer-RLS;
  cascade på tenant. Riskklass n/a (inkorgen) / begränsad (utkastet, redan
  klassat i § 10.1).
- **Återanvänder:** kampanjmotorn, `comm_nyhetsbrev`, `create_campaign`,
  panelen bredvid chatten, `notify()`, studentsidans publika mönster.

### C. Eventpaketet — checklistan som driver kommunikationen (M)

Det här är Nadias del, byggd på det som redan finns. Nytt är bara **tiden**:
plattformen vet när varje kommunikationssteg ska vara gjort och håller koll.

- **Tredje adaptern till uppföljningsmotorn (§ 40).** `event_rules` med samma
  kolumner som `support_check_rules`, ankare `event_start` / `event_end` /
  `invite_sent`, villkor `invite_not_sent`, `reminder_not_sent`,
  `no_program_document`, `survey_not_sent`, `no_post`, `not_completed`,
  `applies_to` per eventtyp (`EVENT_TYPES`). Korten blir `tasks` med
  `link_kind = 'event'` + `event` (finns redan sedan 1700000077),
  `rule_key`-prefix `ev:`, ägare = eventets ansvarige. Standardregler
  (materialiseras lazy per tenant, redigeras under Marknadsverktyg → Events →
  **Rutiner**):

  | När | Steg | Knappen gör |
  | --- | --- | --- |
  | −28 d | Save the date | Kampanj från mallen Save the date (`InviteLauncher`, finns) |
  | −21 d | Inbjudan | Kampanj från mallen Eventinbjudan (finns) |
  | −7 d | Påminnelse gått | Automatisk (§ 55.11) — kortet stängs när `reminder_unanswered_sent_at` är satt |
  | −3 d | Körschema & praktisk info | Chatten med `comm_program` och eventet förifyllt; dokumentet kopplas till eventet |
  | −1 d | Incheckning förberedd | Länk till incheckningssidan, kontroll att svaren är inne |
  | +1 d | Tack & utvärdering | Automatisk när utvärderingen är kopplad (§ 47.5) — kortet säger om den saknas |
  | +3 d | Inlägg & nyhet | Chatten med `comm_sociala_medier` / `comm_webbnyhet` med eventets utfall som underlag |
  | +7 d | Utfall till mål, bilder till bildbanken | Markera genomförd (§ 53.4), länk till bildbanken |

- **Eventsidan** får panelen **Kommunikation** överst: stegen i ordning med
  status (klart / på gång / försenat), datumet, och knappen för steget.
  Eventlistan (`/inflode/events`) får kolumnen Kommunikation med stegen som
  prickar — överblicken över alla event.
- **Chatten.** "Förbered hela kommunikationspaketet för frukostträffen" är
  **guidning** (`CHAT_WRITE_ACTIONS_GUIDANCE`), inte nya verktyg: i en tur
  skapas utkasten save the date, inbjudan och påminnelse (`create_campaign`
  med `event_id`), körschemat (`generate_document` mall `event_program`) och
  inläggstexten — allt som utkast, inget skickas (§ 65.2). `read_event` får
  checklistans läge så chatten kan svara "vad återstår för torsdagens event?".
- **Återanvänder:** uppföljningsmotorn (`planFollowups`, `syncFollowupTasks`),
  `tasks`, `InviteLauncher`, kampanjmallarna, påminnelse-ticken, agenterna,
  `tool-scope`-domänen `events`.
- **Nytt:** `event_rules` (migration + spegling), adaptern i
  `@platform/shared`, panelen, kolumnen, en Rutiner-sida.
- **Regelefterlevnad.** Riskklass n/a (deterministiska regler); korten bär
  eventets namn och steget, ingen PII; `startup` sätts aldrig på korten
  (§ 40.2).

### D. Kommunikationsportalen — kompletteringarna (S)

- **Idag** överst (bara för den som har Marknadsverktyget): nya tips (B),
  dagens digest (A), kommande event med nästa kommunikationssteg (C), mina
  öppna eventkort. Läses ur befintliga källor + A–C; inget lagras.
- **Analys** (SISP:s femte sektion): länkar till kampanjstatistik,
  enkätresultat, Startupkompassens analys, Inställningar → AI-analys —
  bara moduler användaren når (`canAccessModuleForUser`).
- **"Kommer snart"** på material och mallar (`comm_resources.status`
  `available | coming_soon`), så listan visar det som är på väg i stället
  för att det saknas.
- **Uppdatera agenterna**: knapp (admin/incubator_lead) som skriver kodens
  aktuella systemprompt till en installerad `comm_*`-agent, med diff innan
  och versionsrad i `tool_versions` (§ 16.6). Utan den når förbättrade
  promptar aldrig en befintlig installation.
- Omvärld-kortet under Kanaler pekar på den nya Omvärld-fliken.

### E. Automationerna syns och larmar (S–M)

SISP:s "dubbelkolla att skills/automationer är igång" — i dag går det inte.

- `/installningar/automationer` (planerad i implementationsplanen § 3.9):
  schemalagda agenter, triggers, bevakningstick, påminnelsetick, kampanjtick,
  enkätutskick, gallring — senaste körning, nästa, utfall, fel. Läser
  `tool_schedules`, `tool_runs`, `agent_actions` och en liten
  `automation_runs`-logg som varje tick skriver (tenant, kind, started,
  finished, ok, counts, error — PII-fri).
- Notis `automation_failed` till ledningen när en automation felat två
  gånger i rad eller inte körts på dubbla intervallet.
- `/api/health` → `automations` med senaste tick per hook, så Coolify och
  `verify-baseline.mjs` kan se att hooksen lever.
- **Beroende (§ 63):** PB-hooks körs bara när PocketBase-tjänsten kör repots
  image. Förrän `COOLIFY_PB_SERVICE_UUID_<MILJÖ>` är satt och tjänsten pekar på
  `platform-pocketbase` går inga tickar i drift — vare sig påminnelser,
  enkätutskick eller bevakningarna. Det är steg 0 i § 6.

### F. Roller, meny och utbildning (S)

- Ingen ny roll (§ 6 har fem). Kommunikatör och eventansvarig är
  `incubator_lead` eller `coach`; menyn styrs per person (§ 36.3). Förslag
  till deras standard: Översikt, Mina uppgifter, Chatt, Kommunikation,
  Marknadsverktyg, Årshjul, Kontaktbok, Filer, Kunskapsbas.
- Hjälp-guiden i chatten (§ 33.3) får avsnittet **Kommunikation & event**
  med fem klickbara exempel ("förbered kommunikationspaketet för …", "skriv
  nästa nyhetsbrev av det jag valt", "vad har hänt i portföljen den här
  veckan?").
- En onboarding-flow (§ 25) **"Så kommunicerar vi i plattformen"**: SISP:s
  nio steg översatta till våra ytor, 20 minuter, med bekräftelseblock.
- Årshjulet (§ 30) är redan planen: kampanjer, nyhetsbrev och event ligger
  där med marknadskanal-taggar. C kopplar eventet till posten (`wheel_item`
  finns); B kan visa årshjulets "nyhetsbrev"-poster som nästa nummer.

---

## 4. Vad vi medvetet inte gör

- **Ingen Slack- eller Teams-kanal i fas 1.** Plattformen är kanalen
  (anslagstavlan + notiser + e-post). En Teams-webhook (PII-fri nyttolast:
  rubriker och länkar) kan läggas till som leveransväg i E senare, om
  personalen läser där — det är en kväll, inte ett projekt.
- **Ingen LinkedIn-bevakning.** Inget API, scraping bryter villkoren. Egna
  inlägg går via tipsformuläret.
- **Inget publiceras av AI.** Utkast skrivs, människan skickar — precis SISP:s
  gräns "admin, inte det kreativa" och vår art. 14-regel (§ 65.2). Inte heller
  digestarna skickas utanför personalen.
- **Inte Claude som leverantör.** Mistral (EU) som i övrigt (§ 10.2). SISP:s
  skills blir agenter + kunskapsbas; Mistrals skills-beta används inte
  (§ 62).
- **Ingen ny kommunikationsportal.** Den finns; den får tre sektioner till.

---

## 5. Öppna beslut för maintainer

1. **AI-märkning.** SISP sätter EU:s AI-ikon på bild/PDF. Vårt beslut
   2026-11-29 är ingen badge, bara textraden (§ 62.3). Behåll, eller lägg
   ikonen som valbar stämpel i dokumentpanelen? (Vi genererar inga bilder
   med AI; art. 50 träffar främst text och deepfakes.)
2. **E-post för digest och tips.** Kanalen finns i modellen (§ 50.1) men inte
   i leveransen. Förslaget är att bygga den i A och låta digest + tips vara
   de första typerna. Ja/nej.
3. **Publikt tipsformulär.** Ja (partners, alumner, kommuner kan tipsa) eller
   bara internt + bolagen?
4. **Omfång på bevakningen.** Kostnad = en hämtning per källa och timme
   (billigt) + en Mistral small-sammanfattning per digest (tre per dag). Tak
   200 källor per tenant — räcker det? Vilka bolag ska bevakas: aktiva,
   alumner, båda?
5. **Vem äger nyhetsbrevet och eventrutinerna** — ansvarig användare för
   notiser och kort när ett event saknar ansvarig.

---

## 6. Ordning — varje PR körbar och värdeskapande för sig

| Steg | Innehåll | Storlek | Beroende |
| --- | --- | --- | --- |
| 0 | **Drift, inte kod:** PB-tjänsten kör repots image (§ 63) så tickarna går; e-postdomänen verifierad (§ 55.5); logotyper och bildbank uppladdade; riktlinjer och tonalitet i Kunskapsbasen; portalens agenter provade mot Mistral på ett riktigt underlag | — | — |
| 1 | **C. Eventpaketet** — `event_rules`, adapter, checklistepanel, kolumn i eventlistan, guidning i chatten. **Byggt 2026-12-18 (CLAUDE.md § 73).** | M | 0 |
| 2 | **B. Nyhetsbrevsinkorgen** — `content_items`, tips internt + bolag + publikt, notis, Skapa nästa nummer, `read_content_items`. **Byggt 2026-12-18 (CLAUDE.md § 74).** | M | — |
| 3 | **A1. Bevakningar** — `watch_sources`/`watch_items`, förvaltning, hämtning (RSS + länkdiff), SSRF-vakt, tick | L | 0 |
| 4 | **A2. Digest** — sammanfattning, Omvärld-flik på anslagstavlan, notis, e-postkanalen i notiserna, "Till nyhetsbrevet" | M | 2, 3 |
| 5 | **E. Automationsöversikt** — `automation_runs`, sidan, felnotis, health | S–M | 0 |
| 6 | **D + F. Portal och meny** — Idag, Analys, Kommer snart, Uppdatera agenter, hjälp-guide, onboarding-flow | S | 1–4 |

Steg 1 ger mest för eventansvarig direkt och bygger bara på det som finns.
Steg 2 kan gå parallellt. Steg 3–4 är det enda som är stort.

---

## 7. Säkerhetschecklista per block (§ 10.5, § 21)

| Block | Kollektioner | RLS | AI | PII | Migration |
| --- | --- | --- | --- | --- | --- |
| A | `watch_sources`, `watch_items` | list/view staff/observer; create pinnad tenant + skapare; update/delete personal | Läsbara (publika nyheter); sammanfattningen behandlar webbtext som data | Ingen | Ny + spegling i `setup-via-api.mjs` + `verify-baseline.mjs`; `org_posts.kind` union; SSRF-vakt enhetstestad |
| B | `content_items` | staff/observer; publikt formulär `createRule = null` (servern) | Läsbar med fältmaskning (`submitter_email`) | Frivillig e-post, personnummer-sanering | Ny + spegling; notistyp i katalogen |
| C | `event_rules` | staff/observer; update/delete ledning | n/a | Ingen | Ny + spegling; `tasks.rule_key`-prefix `ev:` låst av test |
| D | `comm_resources.status` | oförändrat | n/a | Ingen | Fält + spegling |
| E | `automation_runs` | ledning läser; create null | Denylistad (driftlogg) | Ingen | Ny + spegling |

Alla skrivningar går genom det delade skrivlagret (`lib/core/write/*`) med
rollpolicy i `writable-fields.ts` och audit i `agent_actions`; chattens
verktyg ärver den inloggades roll. Inga nya fält i `lib/ai/context.ts`.
Ingen ny leverantör.

---

## 8. Så vet vi att det blev enklare

- Tid från "event skapat" till "inbjudan skickad" (ur `agent_actions`).
- Andel event där alla checklistesteg var klara i tid (ur `tasks` med
  prefix `ev:`).
- Antal tips per månad och andel som används i ett nummer.
- Nyhetsbrev skickade på utsatt dag enligt årshjulet.
- Digestar lästa (notisen öppnad) — inte öppningspixlar i mejl (§ 55.5).

Metrikerna läggs i metrikregistret (§ 41) så de kan bli indikatorer i Mål & VP.
