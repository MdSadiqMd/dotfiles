#!/usr/bin/env bash
# PreToolUse hook for Bash (settings.json runs it only when a command contains `sleep`). Refuses a
# foreground command that starts by sleeping 30 s or more, and says what to run instead. A sleep
# inside a loop, after other work or in the background passes. Unreadable input passes too.
command=$(jq -r 'select(.tool_input.run_in_background != true) | .tool_input.command // empty' 2>/dev/null) || exit 0

setup='(cd [^;&|]+|[A-Za-z_]+=[^ ;&|]*)[[:space:]]*(;|&&|'$'\n'')[[:space:]]*'
long='([3-9][0-9]|[0-9]{3,})(\.[0-9]+)?s?|[0-9.]+[mh]'
[[ $command =~ ^[[:space:]]*($setup)*(/bin/)?sleep[[:space:]]+($long)([^0-9a-z.]|$) ]] || exit 0

cat >&2 <<'MESSAGE'
Blocked: a fixed sleep keeps waiting after the job is done. Use one of these:
- A job you started with run_in_background: end your turn or do other work; you are told when it exits.
- Anything else: loop on the real condition, and also stop on failure, e.g.
  for _ in $(seq 60); do grep -qE 'DONE|Error|Traceback' "$log" && break; kill -0 "$pid" 2>/dev/null || break; sleep 5; done; tail -5 "$log"
- A plain delay (rate limit, scheduled time): the same command with run_in_background: true.
MESSAGE
exit 2
