#!/usr/bin/env bash
# Daily canary for the slow drift that hurts long agent runs. Logs one line, so the log is the
# trend, and posts a notification only when a limit is crossed.
set -u
warn=()

free_pct=$(df -k /System/Volumes/Data | awk 'NR==2 {print int($4 * 100 / ($3 + $4))}')
[ "$free_pct" -lt 8 ] && warn+=("disk only ${free_pct}% free")

# modules/darwin/default.nix raises this at boot; a macOS update can drop the daemon's effect.
vnodes=$(sysctl -n kern.maxvnodes)
[ "$vnodes" -lt 2000000 ] && warn+=("kern.maxvnodes is back to $vnodes")

# T3 Code never shrinks its state DB; dead pages only go away with a VACUUM while T3 is quit
# (jobs/app-db-vacuum.sh does it when T3 is not running).
db="$HOME/.t3/userdata/statev2.sqlite"
db_gb=0 dead_pct=0
if [ -f "$db" ]; then
  read -r pages dead page_size < <(/usr/bin/sqlite3 -readonly "$db" \
    'pragma page_count; pragma freelist_count; pragma page_size' | tr '\n' ' ')
  db_gb=$((pages * page_size / 1073741824))
  dead_pct=$((dead * 100 / pages))
  [ "$db_gb" -ge 4 ] && [ "$dead_pct" -ge 50 ] && warn+=("T3 state DB ${db_gb} GB, ${dead_pct}% dead: quit T3, run just vacuum-apps")
fi

# 3000 empty files created and removed took ~200 ms when this was written.
canary=$(mktemp -d "$HOME/.cache/agent-perf-canary.XXXXXX")
start=${EPOCHREALTIME/./}
for i in {1..3000}; do : >"$canary/$i"; done
rm -rf "$canary"
create_ms=$(((${EPOCHREALTIME/./} - start) / 1000))
[ "$create_ms" -gt 1000 ] && warn+=("file create canary ${create_ms} ms")

scratch_gb=$(du -sk "$HOME/.t3/scratch" 2>/dev/null | awk '{print int($1 / 1048576)}')
zombies=$(ps -Ao stat= | grep -c Z)

echo "$(date '+%F %T') disk_free=${free_pct}% maxvnodes=$vnodes t3_db=${db_gb}GB dead=${dead_pct}%" \
  "create_3000=${create_ms}ms t3_scratch=${scratch_gb}GB zombies=$zombies${warn:+ WARN: ${warn[*]}}"
if [ ${#warn[@]} -gt 0 ]; then
  message=$(printf '%s; ' "${warn[@]}")
  /usr/bin/osascript -e "display notification \"${message%; }\" with title \"Agent performance\""
fi
