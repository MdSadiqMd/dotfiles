#!/usr/bin/env bash
# Daily canary for the slow drift that hurts long agent runs, and for crash-looping services. Logs one
# line, so the log is the trend, and posts a notification only when a limit is crossed.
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

# 3000 empty files created and removed. This job runs at background priority, where it takes 640-760 ms
# on an idle Mac and up to 2 s next to the other nightly jobs (~200 ms in a normal shell).
canary=$(mktemp -d "$HOME/.cache/agent-perf-canary.XXXXXX")
start=${EPOCHREALTIME/./}
for i in {1..3000}; do : >"$canary/$i"; done
rm -rf "$canary"
create_ms=$(((${EPOCHREALTIME/./} - start) / 1000))
[ "$create_ms" -gt 4000 ] && warn+=("file create canary ${create_ms} ms")

# A Claude Code hook runs before or after every tool call, so a slow one taxes all of them: one that
# took 3 s per call cost 61 hours over two months, unnoticed. rg reads two days of transcripts (250 MB)
# in 0.1 s, grep took 1.5 s; -a because a single zero byte makes both give up on a file. Prints only the
# program's name: the recorded command line can hold keys.
SLOW_HOOK_MS=1000
SLOW_HOOK_MIN_RUNS=20
slow_hooks() {
  local since=$1
  find "$HOME/.claude/projects" -name '*.jsonl' -mtime -2 -exec rg --no-config -aINF '"durationMs":' {} + |
    jq -cR --arg since "$since" 'fromjson? | select(.timestamp? > $since) | .attachment?
      | select(.type? == "hook_success") | {hookEvent, command, durationMs}' |
    jq -rs --argjson limit "$SLOW_HOOK_MS" --argjson min_runs "$SLOW_HOOK_MIN_RUNS" '
      group_by([.hookEvent, .command])[] | select(length >= $min_runs)
      | (map(.durationMs) | sort) as $ms | $ms[length / 2 | floor] as $median | select($median > $limit)
      | (.[0].command | split(" ") | map(select(contains("=") | not)) | .[0] // "?" | split("/") | last) as $program
      | "Claude \(.[0].hookEvent) hook \($program) takes \($median / 100 | round / 10) s per call, \($ms | add / 360000 | round / 10) h in a day"'
}
while read -r hook; do warn+=("$hook"); done < <(slow_hooks "$(/bin/date -u -v-1d '+%Y-%m-%dT%H:%M:%SZ')")

# A service that keeps failing is restarted by launchd forever, unseen: one ran 141,000 times over 11
# weeks because its folder had been deleted. Apple's own services are left out.
CRASH_LOOP_RUNS=200
crash_loops() {
  local domain label
  for domain in system "gui/$(id -u)"; do
    launchctl print "$domain" | awk '/services = {/ {listed = 1; next} listed && /^\t}/ {exit} listed {print $3}' |
      grep -v '^com\.apple\.' | while read -r label; do
      launchctl print "$domain/$label" 2>/dev/null | awk -v label="$label" -v limit="$CRASH_LOOP_RUNS" '
        $1 == "runs" {runs = $3}
        /last exit code = / {exit_code = $5 + 0}
        END {if (runs >= limit && exit_code != 0) print label " failed and restarted " runs " times"}'
    done
  done
}
while read -r loop; do warn+=("$loop"); done < <(crash_loops)

scratch_gb=0
[ -d "$HOME/.t3/scratch" ] &&
  scratch_gb=$(($(python3 "$(dirname "$0")/disk-scan.py" size "$HOME/.t3/scratch") / 1048576))
zombies=$(ps -Ao stat= | grep -c Z)

echo "$(date '+%F %T') disk_free=${free_pct}% maxvnodes=$vnodes t3_db=${db_gb}GB dead=${dead_pct}%" \
  "create_3000=${create_ms}ms t3_scratch=${scratch_gb}GB zombies=$zombies${warn:+ WARN: ${warn[*]}}"
if [ ${#warn[@]} -gt 0 ]; then
  message=$(printf '%s; ' "${warn[@]}")
  /usr/bin/osascript -e "display notification \"${message%; }\" with title \"Agent performance\""
fi
