#!/usr/bin/env bash
# Keeps high-churn tool folders out of Spotlight and Time Machine. Re-run at login and daily:
# folders that do not exist yet are refused, recreated ones lose the Time Machine mark, and
# macOS upgrades can reset the Spotlight list. To undo one, delete it here, then remove it in
# System Settings > Spotlight > Search Privacy and run `tmutil removeexclusion <folder>`.
set -u
support="$HOME/Library/Application Support"

# Out of Spotlight and backups.
both=(
  "$HOME/Library/Caches"
  "$HOME/Library/pnpm"
  "$support/Claude"
  "$support/Codex"
  "$support/Cursor"
  "$support/Antigravity"
  "$HOME/.claude"
  "$HOME/.codex"
  "$HOME/.cursor"
  "$HOME/.gemini"
  "$HOME/.grok"
)
# Out of Spotlight only: projects (still backed up), app internals and downloaded toolchains.
spotlight_only=(
  "$HOME/Developer"
  "$support/Comet"
  "$support/Google"
  "$support/Kiro"
  "$support/Zed"
  "$support/legcord"
  "$support/t3code"
  "$support/t3code-v2"
  "$support/zen"
  "$HOME/Library/TinyTeX"
  "$HOME/aws/dist"
  "$HOME/go/pkg"
  "$HOME/google-cloud-sdk"
)

status=0
existing=()
for dir in "${both[@]}"; do
  [ -d "$dir" ] || continue
  existing+=("$dir")
  # Adding takes about 10 s per folder, even for one that is already excluded; asking takes 10 ms.
  [[ $(/usr/bin/tmutil isexcluded "$dir") == "[Excluded]"* ]] ||
    /usr/bin/tmutil addexclusion "$dir" || status=1
done
for dir in "${spotlight_only[@]}"; do
  [ -d "$dir" ] && existing+=("$dir")
done

# _MDSetExclusion is the private call behind Search Privacy. It needs no root and applies live,
# unlike editing VolumeConfiguration.plist. The list is read back because it is undocumented.
/usr/bin/osascript -l JavaScript - "${existing[@]}" <<'JS' || status=1
ObjC.import('CoreServices');
ObjC.bindFunction('_MDSetExclusion', ['int', ['id', 'int']]);
ObjC.bindFunction('_MDCopyExclusionList', ['id', []]);
const excluded = () => ObjC.deepUnwrap($._MDCopyExclusionList()) || [];
function run(dirs) {
  const before = excluded();
  dirs.filter((d) => !before.includes(d)).forEach((d) => $._MDSetExclusion($(d), 1));
  const after = excluded();
  const missing = dirs.filter((d) => !after.includes(d));
  if (missing.length) throw new Error('Spotlight still indexes: ' + missing.join(', '));
  return `${dirs.length} folders excluded, ${after.length - before.length} new`;
}
JS
exit "$status"
