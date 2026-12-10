#!/bin/sh
# Nightly copies of FreeFrame's database, for a backup tool to carry off the NAS.
#
# Runs in the db-backup container (docker-compose.backup.yml). Once a day,
# around BACKUP_HOUR (NAS local time, default 3), it writes a compressed
# pg_dump to /backups and keeps the newest BACKUP_KEEP (default 14). Point
# Synology Hyper Backup (or anything else) at the backups folder to get the
# copies off the NAS: a backup that lives only on the same disks dies with them.
#
# Restore one (stop the app first):
#   docker compose ... exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < backups/db/<file>.dump
set -eu

HOUR="${BACKUP_HOUR:-3}"
KEEP="${BACKUP_KEEP:-14}"
OUT=/backups
export PGHOST="${PGHOST:-postgres}"
export PGUSER="${POSTGRES_USER:-freeframe}"
export PGPASSWORD="${POSTGRES_PASSWORD:-}"
DB="${POSTGRES_DB:-freeframe}"

mkdir -p "$OUT"

dump() {
  stamp="$(date +%Y-%m-%d_%H%M)"
  tmp="$OUT/.freeframe_$stamp.dump.part"
  if pg_dump -Fc -Z 6 -d "$DB" -f "$tmp"; then
    mv "$tmp" "$OUT/freeframe_$stamp.dump"
    echo "db-backup: wrote freeframe_$stamp.dump ($(du -h "$OUT/freeframe_$stamp.dump" | cut -f1))"
    # Keep the newest $KEEP.
    ls -1t "$OUT"/freeframe_*.dump 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
      rm -f "$old" && echo "db-backup: removed $(basename "$old")"
    done
  else
    rm -f "$tmp"
    echo "db-backup: pg_dump FAILED" >&2
  fi
}

# Wait for the database, then make one copy straight away if the newest is
# more than a day old (a NAS that was off at backup time still gets one).
n=0
until pg_isready -q -d "$DB"; do
  n=$((n + 1))
  [ $((n % 60)) -eq 1 ] && echo "db-backup: waiting for the database at $PGHOST"
  sleep 5
done
newest="$(ls -1t "$OUT"/freeframe_*.dump 2>/dev/null | head -n 1 || true)"
if [ -z "$newest" ] || [ -n "$(find "$newest" -mmin +1440 2>/dev/null)" ]; then
  dump
fi

last_day=""
while true; do
  day="$(date +%Y-%m-%d)"
  if [ "$(date +%H | sed 's/^0//')" = "$HOUR" ] && [ "$day" != "$last_day" ]; then
    dump
    last_day="$day"
  fi
  sleep 300
done
