#!/usr/bin/env python3
"""Print everything needed before drafting, in one call.

Prints:
- the proof bank and standing rules (facts.md)
- outreach memory notes from any project
- the list of company folders
- with a company name: that company's drafts and sent emails

usage: context.py [company]
"""
import pathlib, sys

HOME = pathlib.Path.home()
OUT = HOME / ".t3/scratch/2026-11-18-want-to-send-this-as-af038d91"
RESUMES = HOME / "Documents/Resumes/updated"


def show(p, limit=12000):
    print(f"\n===== {p}\n{p.read_text(errors='replace')[:limit]}")


facts = OUT / "facts.md"
if facts.exists():
    show(facts, 60000)
else:
    print(f"no {facts}: create it (proof bank + rules) after this run")

for m in sorted(HOME.glob(".claude/projects/*/memory/*.md")):
    t = m.read_text(errors="replace")
    if m.name != "MEMORY.md" and any(k in t.lower() for k in ("pitch", "outreach", "follow-up", "cold email", OUT.name)):
        show(m, 3000)

print("\n===== company folders (newest first)")
for d in sorted((p for p in OUT.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime, reverse=True):
    print(f"  {d.name}: {', '.join(sorted(f.name for f in d.iterdir()))}")
print(f"\n===== résumés: {', '.join(sorted(p.name for p in RESUMES.glob('*.pdf')))}")

if len(sys.argv) > 1:
    for d in OUT.glob(f"*{sys.argv[1].lower()}*"):
        for f in sorted(d.glob("*.md")):
            show(f)
