# Mätning av chattens svar

Chatten ändras ofta: promptar, modeller, verktyg, motorn. Utan mätning vet
ingen om en ändring gjorde svaren bättre eller sämre. Den här guiden beskriver
hur chatten körs mot ett facit före och efter en ändring.

## Vad som mäts

Varje fall är en eller flera turer i en tråd. Per tur anges förväntningar:

| Fält i `expect` | Betyder |
|---|---|
| `tools` | Alla dessa verktyg ska ha körts |
| `tools_any` | Minst ett av dem ska ha körts |
| `forbid_tools` | Inget av dem får ha körts |
| `include` / `include_any` / `exclude` | Text som ska, eller inte får, stå i svaret |
| `number` | Svaret ska ange talet (`value`, valfri `tolerance`) |
| `max_steps` | Högst så många verktygssteg |
| `sources` | Webbkällor ska (`true`) eller får inte (`false`) finnas |
| `files` | Filtyper som ska ha skapats (`pptx`, `xlsx`, `docx`, `pdf`) |
| `max_seconds` | Längsta tid för turen |

`rubric` är kriterier i klartext som en granskarmodell bedömer (kräver
`MISTRAL_API_KEY` där skriptet körs). Utan nyckeln hoppas de över, och
rapporten säger hur många som inte bedömdes.

Misslyckade skrivningar (kvittona, § 33.4) fäller alltid turen om inte
`writes_ok: false` anges.

## Skriv facit

Kopiera `eval/chat-golden.example.jsonl` till `eval/chat-golden.jsonl` och
byt frågor och tal mot era egna. En rad per fall:

```json
{"id": "antal-aktiva-bolag", "tag": "data", "prompt": "Hur många aktiva bolag har vi?", "expect": {"tools_any": ["count_collection"], "number": {"value": 23}}}
```

Flera turer i samma tråd (prövar minnet mellan turer):

```json
{"id": "foljdfraga", "turns": [{"prompt": "Vilka tre bolag har högst IRL?"}, {"prompt": "Vilken fas är de i?", "expect": {"max_steps": 2}}]}
```

Råd:

- Ta frågor personalen faktiskt ställt. Trettio fall räcker långt.
- Sätt tal bara där svaret är stabilt i miljön ni mäter mot. Ändras datat
  ändras facit.
- Ha fall där chatten INTE ska göra något: inte söka på webben när frågan
  gäller plattformens egna data, inte skriva när frågan bara är en fråga.
- Webbsökningen är alltid tillgänglig. Ha fall åt båda håll: en omvärldsfråga
  ska ge `web_search`, källor under svaret och källans nummer i hakparentes
  i texten; en fråga om egna data ska inte söka.
- Skriv inga personuppgifter i facit. Filen ligger i repot.

## Kör

```bash
CHAT_EVAL_BASE_URL=https://<staging> CHAT_EVAL_COOKIE='pb_auth=…' node --experimental-strip-types scripts/chat-eval.mjs eval/chat-golden.jsonl --out före.json
```

Gör ändringen, deploya till samma miljö och kör igen:

```bash
CHAT_EVAL_BASE_URL=https://<staging> CHAT_EVAL_COOKIE='pb_auth=…' node --experimental-strip-types scripts/chat-eval.mjs eval/chat-golden.jsonl --out efter.json --compare före.json
```

Skriptet skriver ett utfall per fall, andel godkända, medeltid, medel-tokens,
de vanligaste felen och — med `--compare` — vilka fall som rättats och vilka
som försämrats. Det avslutar med kod 2 om något fall föll.

`--only id1,id2` kör ett urval. `--model <id>` tvingar en modell (annars Auto).

## Viktigt

- `CHAT_EVAL_COOKIE` är inloggningen för ett personalkonto. Sätt den som
  miljövariabel; lägg den aldrig i en fil i repot.
- Körningen går mot en riktig miljö och kostar tokens. Varje fall skapar en
  tråd i kontots chatt.
- Fall som skriver (skapar event, uppgifter, dokument) ändrar data. Kör dem
  mot staging, inte produktion.
- Svaren varierar mellan körningar. Ett fall som ibland går och ibland faller
  är ett fynd i sig: kör det några gånger innan ni drar en slutsats.
- Bedömningslogiken är ren och enhetstestad
  (`apps/web/src/lib/ai/chat-eval.ts`).
