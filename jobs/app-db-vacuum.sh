#!/usr/bin/env bash
# Compacts the SQLite state databases of T3 Code and opencode. Neither app ever shrinks its file,
# so deleted messages stay behind as dead pages: on 2026-12-25 T3's DB was 6.7 GB (68% dead) and
# opencode's 9 GB (85% dead). VACUUM rewrites a file without them. It must not race the app, so a
# DB is touched only while no process has it open, and only when most of it is dead space.
# Runs daily (jobs.nix) and by hand with `just vacuum-apps` after quitting the apps.
set -u
MIN_DEAD_PCT=50

log() { echo "$(date '+%F %T') $*"; }

vacuum_if_idle() {
  local db=$1
  [ -f "$db" ] || return 0
  # Any process using the DB holds the main file open. (lsof fails if any named file is missing, so no -wal here.)
  if lsof -t -- "$db" >/dev/null 2>&1; then
    log "skip $db: open in a running app"
    return 0
  fi

  local pages dead page_size
  read -r pages dead page_size < <(/usr/bin/sqlite3 -readonly "$db" \
    'pragma page_count; pragma freelist_count; pragma page_size' | tr '\n' ' ')
  [ "${pages:-0}" -gt 0 ] || return 0
  local dead_pct=$((dead * 100 / pages))
  if [ "$dead_pct" -lt "$MIN_DEAD_PCT" ]; then
    log "skip $db: only ${dead_pct}% dead"
    return 0
  fi

  # VACUUM writes a full copy of the live pages before replacing the file.
  local live_kb=$(((pages - dead) * page_size / 1024))
  local free_kb
  free_kb=$(df -k "$db" | awk 'NR==2 {print $4}')
  if [ "$free_kb" -le $((live_kb * 2)) ]; then
    log "skip $db: needs $((live_kb * 2 / 1048576)) GB free for the copy"
    return 0
  fi

  local before_mb
  before_mb=$(du -m "$db" | cut -f1)
  if /usr/bin/sqlite3 "$db" 'pragma busy_timeout = 5000; pragma wal_checkpoint(truncate); vacuum;' >/dev/null; then
    log "vacuumed $db: ${before_mb} MB -> $(du -m "$db" | cut -f1) MB (${dead_pct}% was dead)"
  else
    log "vacuum failed for $db; the file is unchanged"
  fi
}

vacuum_if_idle "$HOME/.t3/userdata/statev2.sqlite"
vacuum_if_idle "$HOME/.local/share/opencode/opencode.db"
