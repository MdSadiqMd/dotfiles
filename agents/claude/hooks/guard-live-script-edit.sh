#!/bin/sh
set -eu

# Fast path avoids spawning python3 on non-shell edits (~5 ms).
payload="$(cat)"
case "$payload" in
  *.sh\"* | *.bash\"* | *.zsh\"* | *.SH\"* | *.BASH\"* | *.ZSH\"*) ;;
  *) exit 0 ;;
esac

HOOK_PAYLOAD="$payload" python3 - <<'PY'
import json
import os
import shlex
import subprocess
import sys

SHELL_EXTS = (".sh", ".bash", ".zsh")
SHELL_BINS = {"sh", "bash", "zsh", "dash", "ksh", "ash"}


def skip_wrappers(argv: list[str]) -> list[str]:
    idx = 0
    while idx < len(argv):
        base = os.path.basename(argv[idx])
        if base in ("nohup", "setsid", "time", "command", "exec"):
            idx += 1
            continue
        if base == "env":
            idx += 1
            while idx < len(argv):
                tok = argv[idx]
                if tok == "--":
                    idx += 1
                    break
                if tok in ("-u", "-C", "-S") and idx + 1 < len(argv):
                    idx += 2
                    continue
                if tok.startswith("-"):
                    idx += 1
                    continue
                if "=" in tok and not tok.startswith("/"):
                    idx += 1
                    continue
                break
            continue
        if base == "nice":
            idx += 1
            if idx < len(argv) and argv[idx] == "-n" and idx + 1 < len(argv):
                idx += 2
            elif idx < len(argv) and argv[idx].startswith("-") and argv[idx][1:].isdigit():
                idx += 1
            continue
        if base == "timeout":
            idx += 1
            while idx < len(argv) and argv[idx].startswith("-"):
                tok = argv[idx]
                if tok in ("-s", "-k", "--signal", "--kill-after") and idx + 1 < len(argv):
                    idx += 2
                else:
                    idx += 1
            if idx < len(argv):
                idx += 1
            continue
        if base == "caffeinate":
            idx += 1
            while idx < len(argv) and argv[idx].startswith("-"):
                tok = argv[idx]
                if tok in ("-t", "-w") and idx + 1 < len(argv):
                    idx += 2
                else:
                    idx += 1
            continue
        if base == "stdbuf":
            idx += 1
            while idx < len(argv) and argv[idx].startswith("-"):
                tok = argv[idx]
                if tok in ("-i", "-o", "-e") and idx + 1 < len(argv):
                    idx += 2
                else:
                    idx += 1
            continue
        break
    return argv[idx:]


def extract_executed_script(args: str) -> str | None:
    try:
        argv = shlex.split(args)
    except ValueError:
        argv = args.split()
    argv = skip_wrappers(argv)
    if not argv:
        return None

    cmd = argv[0]
    cmd_base = os.path.basename(cmd)
    if cmd_base not in SHELL_BINS:
        if cmd.lower().endswith(SHELL_EXTS):
            return cmd
        return None

    idx = 1
    while idx < len(argv):
        tok = argv[idx]
        if tok == "--":
            return argv[idx + 1] if idx + 1 < len(argv) else None
        if tok in ("-", "+"):
            idx += 1
            continue
        if tok.startswith("--"):
            if tok == "--rcfile" and idx + 1 < len(argv):
                idx += 2
            else:
                idx += 1
            continue
        if tok.startswith("-") or tok.startswith("+"):
            flags = tok[1:]
            if "c" in flags:
                return None
            if flags.endswith("o") and idx + 1 < len(argv):
                idx += 2
            else:
                idx += 1
            continue
        return tok
    return None


def get_process_cwd(pid: int) -> str | None:
    proc_cwd = f"/proc/{pid}/cwd"
    if os.path.exists(proc_cwd):
        try:
            return os.readlink(proc_cwd)
        except OSError:
            return None
    try:
        res = subprocess.run(
            ["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
    except Exception:
        return None
    for line in res.stdout.splitlines():
        if line.startswith("n") and len(line) > 1:
            return line[1:]
    return None


def collect_ancestors(start_pid: int, ppid_map: dict[int, int]) -> set[int]:
    ancestors: set[int] = set()
    cur = start_pid
    while cur > 1 and cur not in ancestors:
        ancestors.add(cur)
        cur = ppid_map.get(cur, 0)
    return ancestors


try:
    hook_input = json.loads(os.environ.get("HOOK_PAYLOAD", ""))
except Exception:
    sys.exit(0)

file_path = (hook_input.get("tool_input") or {}).get("file_path")
if not isinstance(file_path, str) or not file_path.lower().endswith(SHELL_EXTS):
    sys.exit(0)

abs_path = os.path.abspath(file_path)
real_path = os.path.realpath(file_path)
target_base = os.path.basename(real_path)

try:
    ps_out = subprocess.run(
        ["ps", "-eo", "pid=,ppid=,args="],
        capture_output=True,
        text=True,
        timeout=2.0,
        check=True,
    ).stdout
except Exception:
    sys.exit(0)

processes: list[tuple[int, int, str]] = []
ppid_map: dict[int, int] = {}
for line in ps_out.splitlines():
    parts = line.strip().split(None, 2)
    if len(parts) < 3:
        continue
    try:
        pid = int(parts[0])
        ppid = int(parts[1])
    except ValueError:
        continue
    ppid_map[pid] = ppid
    processes.append((pid, ppid, parts[2]))

excluded_pids = collect_ancestors(os.getpid(), ppid_map)
matches: list[tuple[int, str]] = []

for pid, _, args in processes:
    if pid in excluded_pids:
        continue
    script_arg = extract_executed_script(args)
    if not script_arg:
        continue
    if os.path.isabs(script_arg):
        if os.path.realpath(script_arg) == real_path or os.path.abspath(script_arg) == abs_path:
            matches.append((pid, args))
        continue

    if os.path.basename(script_arg) != target_base:
        continue
    cwd = get_process_cwd(pid)
    if cwd:
        candidate = os.path.join(cwd, script_arg)
        if os.path.realpath(candidate) == real_path or os.path.abspath(candidate) == abs_path:
            matches.append((pid, args))
    else:
        norm_rel = os.path.normpath(script_arg)
        if "/" in norm_rel and real_path.endswith("/" + norm_rel):
            matches.append((pid, args))

if matches:
    detail = "; ".join(f"PID {pid}: {cmd[:120]}" for pid, cmd in matches[:3])
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": (
                        f"Refusing to edit executing shell script `{file_path}` in-place ({detail}). "
                        "Shells read scripts lazily by byte offset, so editing a live script can corrupt "
                        "remaining commands. Write a new versioned script (e.g. `*_v2.sh`) instead, "
                        "or stop the running process first."
                    ),
                }
            }
        )
    )
PY
