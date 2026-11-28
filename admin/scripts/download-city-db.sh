#!/usr/bin/env bash
set -euo pipefail

case ${CITY_DB_PATH:-} in
  /*.mmdb) ;;
  *) echo 'Set CITY_DB_PATH to an absolute .mmdb file path.' >&2; exit 1 ;;
esac

read -r current previous < <(node --input-type=module -e '
  const now = new Date()
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  console.log(now.toISOString().slice(0, 7), previous.toISOString().slice(0, 7))
')
mkdir -p "$(dirname "$CITY_DB_PATH")"
work=$(mktemp -d "${CITY_DB_PATH}.download.XXXXXX")
trap 'rm -rf "$work"' EXIT
for month in "$current" "$previous"; do
  url="https://download.db-ip.com/free/dbip-city-lite-${month}.mmdb.gz"
  if curl --fail --silent --show-error --location --max-time 180 --output "$work/db.gz" "$url" \
    && gzip -dc "$work/db.gz" > "$work/db.mmdb" && test -s "$work/db.mmdb"; then
    mv -f "$work/db.mmdb" "$CITY_DB_PATH"
    echo "Installed DB-IP City Lite for $month. Restart the admin to load it."
    exit 0
  fi
done
echo 'Could not download DB-IP City Lite for either month.' >&2
exit 1
