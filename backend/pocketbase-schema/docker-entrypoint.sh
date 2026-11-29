#!/bin/sh
# Startar PocketBase i repots image (CLAUDE.md § 63).
#
# Migrationerna körs bara när MOVEXUM_PB_RUN_MIGRATIONS=true. Standard är AV
# (hooks-läge): live-schemat har byggts av setup-via-api.mjs, så PB har ingen
# post i `_migrations` om repots migrationer. Med migrationerna på skulle
# `serve` köra alla från början, krocka med kollektioner som redan finns och
# vägra starta. Slå på dem först när historiken stämts av
# (scripts/reconcile-migration-history.mjs, § 63 steg 2) — och alltid i en
# helt ny pb_data (lokal utveckling).
#
# Hooksen laddas alltid. Datat ligger i $MOVEXUM_PB_DATA (volymen).
set -eu

home="${MOVEXUM_PB_HOME:-/pb}"
bin="${MOVEXUM_PB_BIN:-$home/pocketbase}"
data="${MOVEXUM_PB_DATA:-/pb_data}"
http="${MOVEXUM_PB_HTTP:-0.0.0.0:8080}"

case "$(printf '%s' "${MOVEXUM_PB_RUN_MIGRATIONS:-false}" | tr 'A-Z' 'a-z')" in
  1 | true | yes | on)
    migrations="$home/pb_migrations"
    MOVEXUM_PB_MIGRATIONS=on
    ;;
  *)
    migrations="$home/pb_migrations_off"
    mkdir -p "$migrations"
    MOVEXUM_PB_MIGRATIONS=off
    ;;
esac
export MOVEXUM_PB_MIGRATIONS

echo "[movexum] PocketBase ${MOVEXUM_PB_VERSION:-?} (build ${MOVEXUM_PB_BUILD:-?}), migrationer: $MOVEXUM_PB_MIGRATIONS"

exec "$bin" serve \
  "--http=$http" \
  "--dir=$data" \
  "--encryptionEnv=POCKETBASE_ENCRYPTION_KEY" \
  "--migrationsDir=$migrations" \
  "--hooksDir=$home/pb_hooks" \
  "$@"
