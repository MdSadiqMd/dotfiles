# Patterns from emails the user approved or rejected

Placeholders only: fill them from the user's repos and the research. Code fences here only mark templates. Format the actual output as SKILL.md "Email shape" says (header table, then a plain-text body).

## Approved shapes

**Infra/AI cold email** (the default shape in SKILL.md). The line before the bullets says why them in the user's terms. Quote their post only when it names a specific problem the user has built against:
```
<their post> says <specific claim>. i built <thing> on the same <api/problem>:
- <project>: ...
```

**Before and after: the email a CTO called AI-generated.** ZKurve, sent 2026-11-29. Nico (CTO) replied: "We currently don't have any open positions… revise your initial email. Reads very AI-generated tbh". `tells.py` flags 16 tells on it. Every claim in it was true.

Before (one bullet of three):
```
rockbox: a sandbox for untrusted code and rl environments, rust engine + elixir control plane, namespaces/seccomp/cgroups, no vm. i paused 1,000 episodes at once, all said ok, only 243 had saved state, so now a pause fails until the engine confirms the snapshot, and after a restart all 1,000 came back exactly. its kvm test (raw kvm ioctls, hand-encoded aarch64 guest) holds 20,000 bare vms open; perf showed 46% of the time under mmu_notifier_register, and one guest-ram mapping per process took it from ~3,700 to ~18,000 vms/s (nested kvm on my mac). github.com/MdSadiqMd/rockbox
```
Followed by a ZK bullet that explained ZK to a ZK CTO, a third project, a "not done:" line and the subject "cold email for a rust engineering role at zkurve".

After (0 tells; not sent, written after the feedback):
```
hey nico, i'm sadiq

i'm an r&d engineer at dognosis. before that i was a founding engineer at scale.jobs, where i was the only dev besides the cto.

i write rust, and i've done some zk on the side:
- tracezero: groth16 merkle-membership proofs verified inside a solana program. github.com/MdSadiqMd/TraceZero
- rockbox: a sandbox for untrusted code, a rust engine with an elixir control plane. pausing 1,000 sandboxes at once said ok for every one, but most hadn't saved anything, so pause now waits for the engine to confirm. github.com/MdSadiqMd/rockbox

would you be open to a call about a rust role at zkurve?
```
What changed: two bullets instead of three, the project closest to their work goes first, one number and one story in the whole email, no brackets or caveats, no definition of ZK, no "not done:" line, and a line saying why them. Subject: "rust role at zkurve".

**Full-stack role matching the current job:**
```
hey <a>, <b>, i'm <name>

i'm <title> at <co>, where <one-line what the co does>. most of my work there is full stack: i build <systems> that <users> use every day, with <stack>. i built <feature>, <feature> and <feature>.

before that i was a founding engineer at <prev> (the only dev besides the cto), where i built <app> and its llm features.

some of my other work:
- <side project>: ...
- <side project>: ...

would you be open to a call?
```

**Research lab with a matching open issue:** one paragraph naming their issue or paper and what the user built that hits the same problem, then the rest as bullets. End with "would you be open to interviewing me? my résumé is attached."

**Follow-up with a gift** (same thread, about a week later):
```
hey <name>,

i read through <their repo> and found <bug> on main (<sha>):
- <repro in one line>
- <cause in one line>
- my fix: <what it does>, about N lines, your existing tests pass

want me to open a pr? and could we talk for 15 minutes this week?
```

**Follow-up answering their public challenge:** restate their challenge in one line, give 2–3 short bullets with one number each, then the link and the ask. Say what isn't done in plain words inside a bullet, not as a "not done:" list.

**Intro request to an incubator or VC partner:**
- Subject: `intro to <person>`.
- Body: two lines, what you want to join and one link, then "would you be open to introducing me to her/him?"

**Strict posting the user doesn't fully meet:** admit the gap in one line, give infra proof, and offer the paid trial/test week ("let the work decide"). Send it once.

## Rejected, and why

| Draft text | User's reaction | Rule |
|---|---|---|
| Paragraph explaining their product to them | "why are we explaining him his own product" | Never describe their product back to them |
| "your post found X, but most Y had no error bars…" | "very cringe" | Don't summarise or critique their work |
| "the part that stuck with me…", "…clicked for me" | "very ai written and wantedly written" | Cut framing; facts plus a direct ask |
| A closing technical question to the founder | "sounds clashy" | Ask for the call instead |
| "i haven't worked on kvm or virtio directly" | "why are we mentioning that" | Don't lead with gaps |
| Bugs in their tool in the first email | "don't talk about bugs in first email" | Bugs only in follow-ups |
| Clinical/internal current-job work in an AI pitch | "doesn't help… don't bring it back" | The current job goes in one line for AI roles |
| Current-job work as a bulleted list of bug stories | "not like a checklist, wording too cringy" | Use one plain paragraph |
| "i'd like to apply for <role>" in the body | "mention role in subject, no need in body" | Role in the subject only |
| Remote/visa lines | "ignore remote, will discuss in call" | Keep logistics out |
| "last one from me", "i'm not a bot" | "don't mention it's last one" | No meta-commentary |
| Ask for "a call" when the goal was a job | "the ask is for interview" | Make the ask about the job |
| Scope limited to one of their projects | "iam not gonna just work on this right?" | Name their wider areas |
| ZKurve first email: dense bullets, stacked numbers, caveats in brackets, "not done:" line, ZK explained to a ZK CTO | Recipient (CTO): "Reads very AI-generated tbh" | See "Why emails read AI-generated" in SKILL.md. Headline only, one number per project |
| ZKurve follow-up the next day: another rockbox stat plus "that's X, not 20k sandboxes running at once" | Rejected the same hour | Wait about a week. The new thing must be about them. No disclaimers |
| Subject "cold email for a rust engineering role at zkurve" | Part of the same rejection | The subject names the role, never the genre |

## Reviewer prompt (for the `fable` review loop)

> You are a harsh, high-bar reviewer of a cold-outreach email. The bar: <recipient>, a busy, slop-allergic founder, <state: hasn't replied / first contact>. Would this make them read to the end and reply, and think better of the sender? Anything that would make an experienced founder wince fails. Read <context.md> and the raw sources it points to, and verify every claim yourself. Don't trust the summary. Judge: (1) every claim true and defensible, (2) adds something new, (3) sounds like the sender typed it: check every row of the "Why emails read AI-generated" table in SKILL.md (density, stacked numbers, bracketed caveats, unasked disclaimers, lists of three, explaining their field to them, labels, same-shape bullets, generic) and run `scripts/tells.py`, (4) length and scannable on a phone, (5) the ask is right. Verdict: SHIP or REVISE, with exact line edits.

For each new round, list the previous round's findings so the reviewer checks they're fixed. Apply the edits, then rerun until it says SHIP.
| CocoIndex follow-up: "i kill -9'd cocoindex 200 times and it converged every time" (their own crash claim confirmed, no bug) | User: "very very dumb" (2026-12-04) | Confirming their claim gives them nothing. With no bug, bring a new project that fits their work instead |
