#!/usr/bin/env bash
# Keeps Docker Desktop's Linux VM from holding RAM the Mac needs.
#
# While Docker runs: Docker VMM (UseLibkrun in Docker Desktop's settings-store.json) hands memory the
# Linux VM frees back to macOS, but Linux keeps spare RAM as file cache, so with a high limit the VM
# still grows toward it. Dropping the guest cache every 10 minutes lets that memory go back (measured
# 8.4 -> 5.7 GB).
#
# While Docker is stopped: the VM may grow to MemoryMiB, which was 40 GB of this Mac's 48 GB, enough
# to push everything else into swap. Lower it to DOCKER_VM_MEMORY_MIB (12 GB). Docker rewrites the
# file while it runs, so it is only edited when no Docker Desktop process is up. Raise the cap here if
# a container needs more.
set -u
docker=/usr/local/bin/docker
settings="$HOME/Library/Group Containers/group.com.docker/settings-store.json"
memory_cap_mib="${DOCKER_VM_MEMORY_MIB:-12288}"

log() { echo "$(date '+%F %T') $*"; }

drop_guest_cache() {
  local output
  if ! output=$("$docker" run --rm --privileged --network none alpine:3.22 \
    sh -c 'sync && echo 3 >/proc/sys/vm/drop_caches' 2>&1); then
    log "drop_caches failed: ${output:0:300}"
  fi
}

cap_vm_memory() {
  [ -f "$settings" ] || return 0
  local current
  current=$(/usr/bin/jq -r '.MemoryMiB // 0' "$settings") || return 0
  [ "$current" -gt "$memory_cap_mib" ] || return 0
  local updated
  updated=$(/usr/bin/jq --argjson cap "$memory_cap_mib" '.MemoryMiB = $cap' "$settings") || return 0
  # Write in place so the file keeps its owner and permissions.
  printf '%s\n' "$updated" >"$settings"
  log "Docker VM memory limit ${current} -> ${memory_cap_mib} MiB"
}

while true; do
  if "$docker" info >/dev/null 2>&1; then
    drop_guest_cache
  elif ! pgrep -f "Docker.app/Contents/MacOS" >/dev/null; then
    cap_vm_memory
  fi
  sleep 600
done
