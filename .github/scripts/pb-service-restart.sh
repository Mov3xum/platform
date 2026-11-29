#!/usr/bin/env bash
# Startar om Coolifys PocketBase-TJÄNST med den senaste imagen
# (CLAUDE.md § 63). Tjänstens compose-fil ska peka på
# ghcr.io/<owner>/platform-pocketbase:<tagg>, som build-pocketbase-image.yml
# just pushat; restart?latest=true kör `docker compose pull` och återskapar
# containern. Datavolymen (pb_data) rörs inte.
#
# Varför en egen väg: COOLIFY_APP_UUID_* pekar på en legacy-resurs som bygger
# en Dockerfile sparad i Coolify och aldrig rör PocketBase-tjänsten
# (incident 2026-11-25/29). Den här omstarten är det som faktiskt ger PB
# repots migrationer och hooks.
#
# Indata (env):
#   COOLIFY_BASE_URL          Coolify-API:ets origin.
#   COOLIFY_TOKEN             API-token (Bearer).
#   COOLIFY_PB_SERVICE_UUID   PocketBase-tjänstens UUID. Tom → varning + exit 0
#                             (inget startas om — sätt secreten FÖRST när
#                             tjänsten bytt till repots image, annars drar
#                             restarten Coolifys standard-image :latest).
#   COOLIFY_TARGET_LABEL      Etikett i loggen.
#   COOLIFY_UUID_SECRET_NAME  Secret-namnet i felmeddelanden.
#   COOLIFY_RETRY_DELAYS      Sekunder mellan omförsök vid transportfel/5xx.
#
# Utdata ($GITHUB_OUTPUT): restarted=true|false
# Exit 1 vid auth-/konfigurationsfel eller när Coolify inte svarar.
# Vänta på att den nya imagen kör görs av
# backend/pocketbase-schema/scripts/check-pb-build.mjs.

set -euo pipefail

label="${COOLIFY_TARGET_LABEL:-PocketBase}"
secret_name="${COOLIFY_UUID_SECRET_NAME:-COOLIFY_PB_SERVICE_UUID}"
uuid="${COOLIFY_PB_SERVICE_UUID:-}"
read -r -a retry_delays <<< "${COOLIFY_RETRY_DELAYS:-10 20 30 60}"

out() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then printf '%s=%s\n' "$1" "$2" >> "$GITHUB_OUTPUT"; fi
}

if [ -z "$uuid" ]; then
  printf '::warning::%s saknas — PocketBase-tjänsten startas inte om. PB kör då fortfarande den image tjänsten har i Coolify (se CLAUDE.md § 63).\n' "$secret_name"
  out restarted false
  exit 0
fi

if ! [[ "$uuid" =~ ^[A-Za-z0-9_-]+$ ]]; then
  printf '::error::%s har ett ogiltigt format (bara bokstäver, siffror, - och _).\n' "$secret_name"
  exit 1
fi

if [ -z "${COOLIFY_BASE_URL:-}" ] || [ -z "${COOLIFY_TOKEN:-}" ]; then
  printf '::error::COOLIFY_BASE_URL och COOLIFY_TOKEN måste vara satta för att starta om PocketBase-tjänsten.\n'
  exit 1
fi

base="${COOLIFY_BASE_URL%/}"
url="$base/api/v1/services/$uuid/restart?latest=true"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

attempt=1
total=$(( ${#retry_delays[@]} + 1 ))
while :; do
  code=$(curl -sS -X GET --connect-timeout 10 --max-time 60 \
    -H "Authorization: Bearer $COOLIFY_TOKEN" -H 'Accept: application/json' \
    -o "$tmp" -w '%{http_code}' "$url" 2>/dev/null) || code="000"

  case "$code" in
    2??)
      printf '✓ Omstart av %s köad (pull av senaste image): %s\n' "$label" "$(head -c 300 "$tmp")"
      out restarted true
      exit 0
      ;;
    401|403)
      printf '::error::Coolify nekade omstarten (HTTP %s). Kontrollera COOLIFY_TOKEN (behöver deploy-behörighet).\n' "$code"
      exit 1
      ;;
    404)
      printf '::error::Coolify hittar ingen tjänst med %s (HTTP 404). Ange UUID:t för PocketBase-TJÄNSTEN (Service), inte en applikation.\n' "$secret_name"
      exit 1
      ;;
    000|5??|429)
      if [ "$attempt" -ge "$total" ]; then
        printf '::error::Coolify svarade inte på omstarten av %s efter %s försök (senast HTTP %s).\n' "$label" "$total" "$code"
        exit 1
      fi
      delay="${retry_delays[$((attempt - 1))]}"
      printf 'Coolify svarade HTTP %s (försök %s/%s) — nytt försök om %ss.\n' "$code" "$attempt" "$total" "$delay"
      sleep "$delay"
      attempt=$((attempt + 1))
      ;;
    *)
      printf '::error::Oväntat svar från Coolify vid omstart av %s (HTTP %s): %s\n' "$label" "$code" "$(head -c 300 "$tmp")"
      exit 1
      ;;
  esac
done
