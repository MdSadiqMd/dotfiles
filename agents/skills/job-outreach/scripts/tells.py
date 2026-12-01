#!/usr/bin/env python3
"""Flag the mechanical tells that make an outreach email read AI-generated.

Advisory only: it catches shape (density, caveats, labels), not voice. A clean run
doesn't make an email good; a noisy one almost always means it reads generated.
Rules come from real rejections, e.g. Nico (ZKurve, 2026-11-30): "reads very AI-generated".

usage: tells.py <body.md | -> [--subject "..."] [--followup] [--test]
"""
import argparse, re, sys

URL = re.compile(r"\S+\.(?:com|ch|io|ai|dev|tech|org|so|sh|co)\S*")
NUM = re.compile(r"(?<![\w.])~?\d[\d,.]*(?:%|k|ms|s|x)?\b")
LABEL = re.compile(r"^\s*-?\s*(not done|pow|proof of work|note|tl;?dr|caveats?|limits)\s*:", re.I)
# Saved drafts start with "To:", "Subject:", "# Title" or table rows; only the lowercase body is checked.
HEADER = re.compile(r"^\s*(?:#|\||[A-Z][\w ]{0,20}:)")
SLASH = re.compile(r"\b[a-z][\w-]{2,}/[a-z][\w-]{2,}\b", re.I)
TRIPLET = re.compile(r"\b[\w-]+(?: [\w-]+)?, [\w-]+(?: [\w-]+)?,? (?:and|or) [\w-]+", re.I)
DISCLAIMER = re.compile(r",\s*not (?:a |an |the )?\d*\s*\w+", re.I)
STORY = re.compile(r"\b(?:all said ok|looked fine|turned out|so now|only \d+)", re.I)
WORDS = re.compile(r"\b(?:exactly|seamless(?:ly)?|leverag\w+|passionate|excited|delve|robust|thrilled|"
                   r"resonat\w+|deeply|truly|stuck with me|clicked)\b", re.I)
GENRE = re.compile(r"\b(?:cold (?:email|dm|outreach)|reaching out)\b", re.I)


def check(body, subject="", followup=False):
    """Return a list of (kind, snippet) flags."""
    flags = []
    raw = body.splitlines()
    subject = subject or next((l.split(":", 1)[1].strip() for l in raw if l.startswith("Subject:")), "")
    lines = [URL.sub("LINK", l) for l in raw if l.strip() and not HEADER.match(l)]
    text = "\n".join(lines)
    words = len(text.split())
    cap = 60 if followup else 130
    if words > cap:
        flags.append(("long", f"{words} words, aim under {cap}"))
    bullets = sum(l.lstrip().startswith(("-", "*", "•")) for l in lines)
    if bullets > 3:
        flags.append(("bullets", f"{bullets} bullets, use 2"))
    for line in lines:
        snip = line.strip()[:90]
        if LABEL.search(line):
            flags.append(("label", snip))
        if ";" in line:
            flags.append(("semicolon", snip))
        if "(" in line:
            flags.append(("brackets", snip))
        if "—" in line or " – " in line:
            flags.append(("dash", snip))
        for m in SLASH.findall(line):
            flags.append(("slash-list", m))
        for m in TRIPLET.findall(line):
            flags.append(("list-of-three", m))
        for m in DISCLAIMER.findall(line):
            flags.append(("disclaimer", m))
        for m in STORY.findall(line):
            flags.append(("story-beat", m))
        for m in WORDS.findall(line):
            flags.append(("ai-word", m))
        for sentence in re.split(r"(?<=[.!?])\s+", line):
            n = len(NUM.findall(sentence))
            if n >= 2:
                flags.append(("numbers", f"{n} numbers: {sentence.strip()[:80]}"))
    if GENRE.search(subject):
        flags.append(("subject", f"names the genre: {subject}"))
    return flags


BEFORE = """hey nico, i'm sadiq

i'm an r&d engineer at dognosis. before that i was a founding engineer at scale.jobs (the only dev besides the cto)

some of my work:
rockbox: a sandbox for untrusted code and rl environments, rust engine + elixir control plane, namespaces/seccomp/cgroups, no vm. i paused 1,000 episodes at once, all said ok, only 243 had saved state, so now a pause fails until the engine confirms the snapshot, and after a restart all 1,000 came back exactly. its kvm test (raw kvm ioctls, hand-encoded aarch64 guest) holds 20,000 bare vms open; perf showed 46% of the time under mmu_notifier_register, and one guest-ram mapping per process took it from ~3,700 to ~18,000 vms/s (nested kvm on my mac). github.com/MdSadiqMd/rockbox
tracezero: groth16 merkle-membership proofs (circom, depth 20) verified inside a solana program, so you can prove you're in a set without saying which entry. github.com/MdSadiqMd/TraceZero
kairo: serves open models with vllm behind a router (auth, token budget, safety classifier) and won't swap in a model, adapter or prompt unless it beats the current one on the same test items (paired bootstrap). runs end to end on a local k3s stack with a 0.5b model on cpu. github.com/MdSadiqMd/Kairo
not done: tracezero isn't deployed, and kairo's is taken down

would you be open to a call about engineering work at zkurve ?

Best,
Sadiq
Portfolio"""

AFTER = """hey nico, i'm sadiq

i'm an r&d engineer at dognosis. before that i was a founding engineer at scale.jobs, where i was the only dev besides the cto.

i write rust, and i've done some zk on the side:
- tracezero: groth16 merkle-membership proofs verified inside a solana program. github.com/MdSadiqMd/TraceZero
- rockbox: a sandbox for untrusted code, a rust engine with an elixir control plane. pausing 1,000 sandboxes at once said ok for every one, but most hadn't saved anything, so pause now waits for the engine to confirm. github.com/MdSadiqMd/rockbox

would you be open to a call about a rust role at zkurve?

Best,
Sadiq
Portfolio"""

FOLLOWUP = """hey nico, one more from rockbox: i added per-tenant rate limits (gcra) and hourly usage billing. with 20,000 buckets, each one let through exactly its limit, and after a restart all 20,000 billing rows in postgres were exact. that's the quota and billing path at 20k, not 20k sandboxes running at once. github.com/MdSadiqMd/rockbox

could we talk for 15 minutes this week?"""


def test():
    before = {k for k, _ in check(BEFORE, "cold email for a rust engineering role at zkurve")}
    assert {"long", "label", "semicolon", "brackets", "slash-list", "numbers", "story-beat", "subject"} <= before, before
    assert check(AFTER, "rust role at zkurve") == [], check(AFTER)
    follow = {k for k, _ in check(FOLLOWUP, followup=True)}
    assert {"long", "disclaimer", "ai-word", "numbers", "brackets"} <= follow, follow
    print("ok")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("file", nargs="?", default="-")
    ap.add_argument("--subject", default="")
    ap.add_argument("--followup", action="store_true")
    ap.add_argument("--test", action="store_true")
    a = ap.parse_args()
    if a.test:
        test()
        sys.exit()
    body = sys.stdin.read() if a.file == "-" else open(a.file).read()
    found = check(body, a.subject, a.followup)
    for kind, snip in found:
        print(f"{kind:14} {snip}")
    print(f"{len(found)} tells" if found else "no mechanical tells; now read it aloud")
