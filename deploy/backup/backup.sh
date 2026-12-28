#!/usr/bin/env bash
# Backup and restore of the database and the files volume.
#
#   backup schedule              daily backup at BACKUP_TIME (the service itself)
#   backup now                   one backup right now
#   backup list                  existing backups
#   backup restore <name> [--yes]
#   backup health                container healthcheck
#
# One backup = one directory /backups/<date>_<time>/ with db.dump (pg_dump, custom format), files/ and SHA256SUMS. Files that
# did not change since the previous backup are hard links, so a backup costs only what is new. The .env is NOT included.
set -euo pipefail
umask 077

backups=/backups
files=/data/files
hook=/hooks/after-backup.sh
last_success=$backups/.last-success
hook_failed=$backups/.after-backup-failed
name_pattern='20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9]'
time_of_day="${BACKUP_TIME:-02:30}"
keep_days="${BACKUP_KEEP_DAYS:-30}"
db="${PGDATABASE:?}"

log() { echo "[backup] $*"; }
fail() {
  echo "[backup] Fehler: $*" >&2
  exit 1
}

all_backups() { find "$backups" -mindepth 1 -maxdepth 1 -type d -name "$name_pattern" -printf '%f\n' | sort; }

# Only one backup or restore at a time (also across containers: the lock file is on the shared directory).
lock() {
  exec 9>"$backups/.lock"
  flock -n 9 || fail "Es läuft bereits eine Sicherung oder Wiederherstellung."
}

backup_now() {
  local started name part previous status=0
  lock
  chmod 700 "$backups"
  rm -rf "$backups"/.partial-*
  started="$(date +%s)"
  name="$(date +%Y-%m-%d_%H%M%S)"
  part="$backups/.partial-$name"
  previous="$(all_backups | tail -n 1)"
  mkdir "$part"

  # Database first: a file written afterwards is only an extra file; the other way round one could be missing.
  pg_dump --format=custom --file="$part/db.dump"
  pg_restore --list "$part/db.dump" >/dev/null

  # 24 = a file was deleted while copying, which is fine.
  rsync -a --chmod=D700,F600 --exclude='.*.tmp' ${previous:+--link-dest="$backups/$previous/files"} "$files/" "$part/files/" || status=$?
  [ "$status" -eq 0 ] || [ "$status" -eq 24 ] || fail "Dateien konnten nicht kopiert werden (rsync $status)."

  (cd "$part" && find db.dump files -type f -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
  mv "$part" "$backups/$name"
  echo "$started" >"$last_success"
  log "Fertig: $name ($(du -sh "$backups/$name" | cut -f1), Datenbank $(du -h "$backups/$name/db.dump" | cut -f1))"

  prune
  if [ -f "$hook" ]; then
    if bash "$hook" "$backups/$name"; then
      rm -f "$hook_failed"
      log "after-backup.sh ausgeführt."
    else
      touch "$hook_failed"
      fail "after-backup.sh ist fehlgeschlagen – die Sicherung $name liegt nur auf diesem Server."
    fi
  fi
}

# Runs only after a successful backup, so the newest one always stays.
prune() {
  local cutoff name
  cutoff="$(date -d "-$keep_days days" +%Y-%m-%d_%H%M%S)"
  for name in $(all_backups); do
    if [[ "$name" < "$cutoff" ]]; then
      rm -rf "${backups:?}/$name"
      log "Gelöscht (älter als $keep_days Tage): $name"
    fi
  done
}

schedule() {
  local due last
  [[ "$time_of_day" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || fail "BACKUP_TIME muss HH:MM sein (ist: $time_of_day)."
  [[ "$keep_days" =~ ^[1-9][0-9]*$ ]] || fail "BACKUP_KEEP_DAYS muss eine ganze Zahl ab 1 sein (ist: $keep_days)."
  trap 'exit 0' TERM INT
  log "Täglich um $time_of_day ($(date +%Z)), Aufbewahrung $keep_days Tage."
  while true; do
    # Due since the last BACKUP_TIME: also catches up after the server was off at that time.
    due="$(date -d "today $time_of_day" +%s)"
    [ "$due" -le "$(date +%s)" ] || due="$(date -d "yesterday $time_of_day" +%s)"
    last="$(cat "$last_success" 2>/dev/null || echo 0)"
    if [ "$last" -ge "$due" ]; then
      pause 60
    elif [ "$(psql -Atqc "select to_regclass('public.documents') is not null" 2>/dev/null)" != t ]; then
      pause 10 # new installation: the API has not created the tables yet
    else
      # A separate process: `set -e` would be off inside a function called by `if`. If only the hook failed, the backup
      # exists and is not repeated.
      "$0" now || pause 600
    fi
  done
}

pause() {
  sleep "$1" &
  wait $!
}

health() {
  local last
  [ ! -e "$hook_failed" ] || { echo "after-backup.sh fehlgeschlagen"; exit 1; }
  last="$(cat "$last_success" 2>/dev/null || stat -c %Y /proc/1)"
  [ $(($(date +%s) - last)) -lt $((26 * 3600)) ] || { echo "letzte Sicherung älter als 26 Stunden"; exit 1; }
}

list() {
  local name
  for name in $(all_backups); do
    printf '%s  Datenbank %s, %s Dateien\n' "$name" "$(du -h "$backups/$name/db.dump" | cut -f1)" "$(find "$backups/$name/files" -type f | wc -l)"
  done
}

restore() {
  local name="${1:-}" confirmed="${2:-}" src new old open answer key missing=0
  [[ "$name" =~ ^20[0-9-]+_[0-9]{6}$ ]] || fail "Aufruf: restore <Name der Sicherung> (Namen zeigt: list)"
  src="$backups/$name"
  [ -d "$src" ] || fail "Die Sicherung $name gibt es nicht."
  lock

  log "Prüfe $name …"
  (cd "$src" && sha256sum --quiet --check SHA256SUMS) || fail "Die Sicherung ist beschädigt oder unvollständig."

  open="$(psql -d postgres -Atqc "select count(*) from pg_stat_activity where datname = '$db' and backend_type = 'client backend'")"
  [ "$open" -eq 0 ] || fail "Die Datenbank wird noch verwendet. Zuerst stoppen: docker compose stop api agent"

  if [ "$confirmed" != --yes ]; then
    echo "Die Datenbank „$db“ wird durch den Stand $name ersetzt."
    echo "Die jetzige Datenbank wird umbenannt, nicht gelöscht. Vorhandene Dateien bleiben liegen."
    read -r -p 'Fortfahren? (ja/nein) ' answer
    [ "$answer" = ja ] || fail "Abgebrochen, nichts geändert."
  fi

  # Load into a new database first: if anything fails, the current one is untouched.
  new="${db}_restore"
  old="${db}_before_$(date +%Y%m%d_%H%M%S)"
  dropdb --if-exists --force "$new" 2>/dev/null
  createdb --template=template0 "$new"
  pg_restore --exit-on-error --no-owner --no-privileges --dbname="$new" "$src/db.dump"
  # Owner 1000 = user `node` of the API image; copies from elsewhere may have lost it.
  rsync -a --chown=1000:1000 "$src/files/" "$files/"
  psql -d postgres -qv ON_ERROR_STOP=1 --single-transaction \
    -c "alter database \"$db\" rename to \"$old\"" -c "alter database \"$new\" rename to \"$db\""

  while IFS= read -r key; do
    [ -f "$files/$key" ] || { missing=$((missing + 1)); log "Fehlt: $key"; }
  done < <(psql -Atqc 'select storage_key from files')
  log "Wiederhergestellt: $name – $(psql -Atqc 'select count(*) from documents') Belege, $(psql -Atqc 'select count(*) from customers') Kunden, $(psql -Atqc 'select count(*) from files') Dateien ($missing fehlen)."
  log "Die bisherige Datenbank heißt jetzt $old. Löschen, wenn alles passt: docker compose exec db dropdb -U $PGUSER $old"
  log "Jetzt wieder starten: docker compose up -d"
}

case "${1:-}" in
  schedule) schedule ;;
  now) backup_now ;;
  list) list ;;
  restore) restore "${2:-}" "${3:-}" ;;
  health) health ;;
  *) fail "Aufruf: now | list | restore <Name> [--yes]" ;;
esac
