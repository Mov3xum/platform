# Brand-assets

Plattformens **inbyggda** logotypbild. Den används bara när organisationen
inte laddat upp egna logotyper under Kommunikation → Logotyp (eller under
Inställningar → Utseende) — se CLAUDE.md § 66. Logotypen visas alltid som
bild, aldrig som text.

## SVG

Nedladdningsbara förlagor i Kommunikationsportalen tills egna logotyper
laddats upp:

- `movexum-wordmark-light.svg` — svart (ljus yta)
- `movexum-wordmark-dark.svg` — vit (mörk yta)
- `movexum-wordmark.svg` — `currentColor`

## PNG (dokument, mejl och appens ytor)

Dokument-renderarna (`apps/web/src/lib/documents/`) kan **inte** bädda in SVG —
office-format och pdf-lib kräver raster. PNG-versioner med **transparent
bakgrund** ligger här. Båda (1200×280) genereras av
`apps/web/scripts/render-pwa-icons.mjs` (samma resurs som favicon/app-ikonerna,
CLAUDE.md § 35.4) — kör om skriptet om wordmarken ändras:

| Fil | Innehåll | Används på |
| --- | --- | --- |
| `movexum-wordmark-light.png` | **Svart** wordmark | Vita/ljusa ytor (innehållssidor, sidhuvud, footer, Excel-data) |
| `movexum-wordmark-dark.png` | **Vit** wordmark | Mörka/brandfärgade ytor (omslag, Excel-banner) |

Proportionerna behöver inte vara 600×140: `fitLogo`
(`apps/web/src/lib/documents/deck-layout.ts`) passar in andra proportioner på
platsen utan att bilden förvrängs.

Saknas PNG-filerna renderas dokumenten ändå — bara utan logotyp (fail-soft, se
`apps/web/src/lib/documents/assets.ts`).
