#!/bin/sh
set -eu

# Fast path avoids spawning python3 on normal Bash calls (~5 ms).
payload="$(cat)"
case "$payload" in
  *trap*) ;;
  *) exit 0 ;;
esac
case "$payload" in
  *kill*) ;;
  *) exit 0 ;;
esac

HOOK_PAYLOAD="$payload" python3 - <<'PY'
import json
import os
import re
import shlex
import sys

SIGNAL_ALIASES = {
    "1": "HUP",
    "2": "INT",
    "3": "QUIT",
    "9": "KILL",
    "15": "TERM",
}
NON_SIGNAL_TRAPS = {"EXIT", "0", "ERR", "DEBUG", "RETURN"}
TRAP_CMD_RE = re.compile(
    r"""(?:^|[;&|({\n]|(?:\b(?:sh|bash|zsh)\s+-\w*c\s+|\beval\s+)["'])"""
    r"""\s*(?:\\?builtin\s+)?trap\s+"""
    r"""(?:"((?:[^"\\]|\\.)*)"|'([^']*)')"""
    r"""\s+([^;&|)}\n"']+)"""
)
KILL_CMD_RE = re.compile(r"\bkill\b([^;&|\n]*)")
RESET_TRAP_RE = re.compile(r"""\btrap\s+(?:-|''|"")\s+([^;&|\n]+)""")


def normalize_signal(token: str) -> str:
    cleaned = token.strip().lstrip("-").upper()
    if cleaned.startswith("SIG"):
        cleaned = cleaned[3:]
    return SIGNAL_ALIASES.get(cleaned, cleaned)


def parse_kill_call(args_text: str):
    try:
        tokens = shlex.split(args_text)
    except ValueError:
        tokens = args_text.split()

    sent_signal = "TERM"
    idx = 0
    while idx < len(tokens):
        tok = tokens[idx]
        if tok == "--":
            idx += 1
            break
        if tok in ("-s", "-n") and idx + 1 < len(tokens):
            sent_signal = normalize_signal(tokens[idx + 1])
            idx += 2
            continue
        if tok.startswith("-") and len(tok) > 1 and tok[1:] != "$$" and tok != "-${$}":
            if tok == "-0":
                return None, []
            sent_signal = normalize_signal(tok[1:])
            idx += 1
            continue
        break

    return sent_signal, tokens[idx:]


def resets_signal_before(action: str, cutoff: int, target_signal: str) -> bool:
    prefix = action[:cutoff]
    for reset_match in RESET_TRAP_RE.finditer(prefix):
        reset_signals = {normalize_signal(tok) for tok in reset_match.group(1).split()}
        if target_signal in reset_signals:
            return True
    return False


def has_self_recursive_trap(command: str) -> bool:
    for trap_match in TRAP_CMD_RE.finditer(command):
        trap_action = trap_match.group(1) if trap_match.group(1) is not None else trap_match.group(2)
        trapped_signals = {
            normalize_signal(tok)
            for tok in trap_match.group(3).split()
            if normalize_signal(tok) not in NON_SIGNAL_TRAPS
        }
        if not trapped_signals:
            continue

        for kill_match in KILL_CMD_RE.finditer(trap_action):
            sent_signal, targets = parse_kill_call(kill_match.group(1))
            if sent_signal is None or sent_signal == "KILL":
                continue
            if sent_signal not in trapped_signals:
                continue
            hits_own_pgrp = any(t in ("0", "-$$", "-${$}") for t in targets)
            if hits_own_pgrp and not resets_signal_before(trap_action, kill_match.start(), sent_signal):
                return True
    return False


try:
    hook_input = json.loads(os.environ.get("HOOK_PAYLOAD", ""))
except Exception:
    sys.exit(0)

command = (hook_input.get("tool_input") or {}).get("command")
if not isinstance(command, str) or not command:
    sys.exit(0)

if has_self_recursive_trap(command):
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": (
                        "Unsafe shell trap: `trap 'kill 0' TERM` re-signals the shell itself in zsh, "
                        "causing an infinite 100%-CPU / runaway-RAM loop. Reset the signal first: "
                        "`trap 'trap - TERM INT; kill 0' TERM INT`"
                    ),
                }
            }
        )
    )
PY
