#!/usr/bin/env bash
# Compares jobs/disk-scan.py with the du and find it replaces, on a tree with everything that has a
# rule of its own: hard links, symlinks, sparse and special files, unreadable folders, odd names.
set -eu
scan="$(cd "$(dirname "$0")/.." && pwd)/jobs/disk-scan.py"
home=$(cd "$(mktemp -d)" && pwd -P)
trap 'chmod -R u+rwx "$home"; rm -rf "$home"' EXIT
cd "$home"

mkdir -p sizes/{links/deep,empty,unreadable,crowded} "sizes/new
line" .t3/{worktrees,scratch}/thread .hidden/node_modules Library/node_modules
head -c 100000 /dev/urandom >sizes/links/file
ln sizes/links/file sizes/links/deep/again
ln sizes/links/file "sizes/new
line/again"
ln -s /nonexistent sizes/links/dangling
ln -s ../links sizes/links/loop
dd if=/dev/zero of=sizes/sparse bs=1 count=1 seek=50000000 2>/dev/null
mkfifo sizes/pipe
echo secret >sizes/unreadable/file
for i in {1..300}; do
  mkdir -p "sizes/crowded/$i/below"
  echo "$i" >"sizes/crowded/$i/below/file"
done
chmod 000 sizes/unreadable

mkdir -p app/node_modules/nested/node_modules app/.venv "two words/target" 1/2/3/4/5/6/{node_modules,7/node_modules} \
  .t3/worktrees/thread/node_modules .t3/scratch/thread/a/b/target .t3/scratch/thread/.dot/.venv
touch file-named-target && mkdir links && ln -s ../app/node_modules links/node_modules

fail=0
same() {
  [ "$2" = "$3" ] && return
  printf 'FAIL: %s\n--- expected\n%s\n--- got\n%s\n' "$1" "$2" "$3"
  fail=1
}
for path in sizes sizes/links sizes/links/file sizes/links/loop sizes/empty sizes/crowded sizes/sparse "sizes/new
line"; do
  same "size of $path" "$(du -sk "$path" 2>/dev/null | sed -n '1s/[^0-9].*//p')" "$(python3 "$scan" size "$path")"
done
# Not only the same as du, but right: 100 kB with two names here, plus at most a few kB for the folders.
size=$(python3 "$scan" size sizes/links)
[ "$size" -ge 97 ] && [ "$size" -lt 150 ] || same "a file with two names counts once" "97 to 150" "$size"

expected=$(find "$home" "$home/.t3/worktrees" "$home/.t3/scratch" -maxdepth 7 \
  \( -path "$home/Library" -o \( -path "$home/.*" ! -path "$home/.t3/worktrees*" ! -path "$home/.t3/scratch*" \) \) -prune \
  -o -type d \( -name node_modules -o -name .venv -o -name target \) -print -prune 2>/dev/null) || true # it reports the unreadable folder
found=$(python3 "$scan" artifacts 7 "$home" "$home/.t3/worktrees" "$home/.t3/scratch")
[ "$(wc -l <<<"$found")" -eq 7 ] || same "number of artifact folders" 7 "$(wc -l <<<"$found")"
same "artifact folders" "$(sort <<<"$expected")" "$(sort <<<"$found")"

[ "$fail" = 0 ] && echo "disk-scan: all checks passed"
exit "$fail"
