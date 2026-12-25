#!/usr/bin/env bash
# Keeps Docker Desktop's Linux VM from holding RAM and CPU the Mac needs, through two of its settings:
#
# - KubernetesEnabled false. The cluster's own containers never stop, so Docker's Resource Saver (it
#   stops the VM after 5 minutes without containers) never starts. With no workload in the cluster, the
#   VM held 11 GB and a quarter of a core all day while its Linux side used 1.4 GB (2026-12-26).
# - MemoryMiB at most 12 GB. It was 40 GB of this Mac's 48 GB, and the Apple Virtualization engine
#   (needed for Rosetta) gives nothing back until the VM stops. Dropping the Linux file cache does not
#   help on this engine, and starting a container to do it would wake a stopped VM.
#
# Docker rewrites the file while it runs, so it is only edited when no Docker Desktop process is up: the
# limits apply from the next start after Docker is quit. To use Docker's Kubernetes again, or a bigger
# VM, change the values here; a change made in Docker's own settings lasts until Docker is quit.
set -u
settings="$HOME/Library/Group Containers/group.com.docker/settings-store.json"
MEMORY_CAP_MIB=12288
CHECK_SECONDS=60

log() { echo "$(date '+%F %T') $*"; }

apply_limits() {
  [ -f "$settings" ] || return 0
  local current updated
  current=$(/usr/bin/jq . "$settings") || return 0
  updated=$(/usr/bin/jq --argjson cap "$MEMORY_CAP_MIB" \
    '.KubernetesEnabled = false | if (.MemoryMiB // 0) > $cap then .MemoryMiB = $cap else . end' \
    "$settings") || return 0
  [ "$updated" != "$current" ] || return 0
  # Write in place so the file keeps its owner and permissions.
  printf '%s\n' "$updated" >"$settings"
  log "applied: $(/usr/bin/jq -c '{KubernetesEnabled, MemoryMiB}' <<<"$updated")"
}

while true; do
  pgrep -f "Docker.app/Contents/MacOS" >/dev/null || apply_limits
  sleep "$CHECK_SECONDS"
done
