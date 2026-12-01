---
name: job-outreach
description: Write cold emails, LinkedIn/X DMs, follow-ups, replies and application-form answers for the user's job hunt, and find founder or CTO email addresses, open roles, pay and send times. Use when the user asks to "apply for", "cold email/DM the founder", "give me the founder's email", "follow up", "reply to this", "fill this form", "which role fits me", or shares a careers page, job post, LinkedIn profile or an email thread.
---

# Job outreach

Goal: one short, true email that makes a busy technical founder want to interview the user, and that reads like the user typed it. Research hard, write little.

The failure to avoid, verbatim from a CTO (Nico, ZKurve, 2026-11-30): "revise your initial email. Reads very AI-generated tbh". That email was true and carefully caveated, and it still failed, because it packed every verified fact into a few long sentences. Being accurate doesn't save an email that reads generated. See "Why emails read AI-generated" below.

## Speed: target about 2 minutes and 6–10 tool calls

The slow run (10 min, 56 calls) went to sequential one-off curls, re-verifying numbers through old sessions, hunting a hiring manager across GitHub users, and a review subagent nobody asked for. Instead:

- **Use the scripts in `scripts/`** (run them from this skill's base directory, stdlib Python plus `gh` and `dig`). Each replaces 5–15 calls and runs its lookups in parallel. Run independent scripts and searches in the **same message** as parallel tool calls.
- **Trust the proof bank, but don't paste from it.** `facts.md` (printed by `context.py`) holds verified facts and caveats, so don't re-verify them. Its bullets are dense on purpose: they're source material, not email text. Pick one fact per project and write it fresh in plain words. Open a repo only for a project or number that isn't there, then add the result to `facts.md`.
- **Stop researching when you have:** the role, one reason this user fits this company, a recipient with a labelled address, and 2 projects. Don't search for a named team lead when the founder or tech lead is the reasonable recipient. Address it to them and say "or pass this to whoever's hiring".
- **No review subagent by default.** Run one only when the user explicitly asks for a review, Fable or a loop. "ultrathink" means think harder, not spawn reviewers. Self-check with `tells.py` and the rules below instead.
- **Write once.** Write it short the first time rather than trimming a long draft. Save it with one write. Save new rules to `facts.md`, not to per-session memory.
- **User adds facts mid-run** (e.g. "i use X at work"): run one `t3_thread_search` per term in parallel on the work environment, then read only the best hit.

## Workflow

1. **Context** (1 call): `python3 scripts/context.py <company>` prints the rules, the proof bank, the company folders and this company's drafts and sent emails.
2. **Company** (1 message, in parallel):
   - `python3 scripts/jobs.py <careers-url> [--grep engineer] [--desc]`: roles, locations and pay from Ashby, Greenhouse, Lever and Workable.
   - 1–2 web searches: founders, what they build now, a recent post or repo.
3. **Address** (1 call): `python3 scripts/emails.py <domain> --name "First Last" [--gh login] [--org gh-org]`. It covers commits by domain and name, the profile, company pages (including Cloudflare-hidden emails), arXiv author lines, MX, and the inferred pattern with a labelled guess. More tricks in [references/finding-contacts.md](references/finding-contacts.md).
4. **Fit**: say honestly how well it fits (years, location rules, "US only", seniority). If it's a long shot, say so in one line and still write the email.
5. **Recipient**: the technical founder or CTO for engineering roles, or the tech lead or whoever wrote the post or repo that connects them to the user. The founder decides at ≤15 people.
6. **Send time** (1 call): `python3 scripts/sendtime.py <zone|city> [--after YYYY-MM-DD]`.
7. **Draft** with the rules below. Save it, then run `python3 scripts/tells.py <email.md>` (add `--followup` for follow-ups). Fix every flag or say in the reasoning why it stays. Then reread it as the recipient (see "The read-aloud test"). Approved and rejected emails are in [references/examples.md](references/examples.md).
8. **Review loop (only on explicit request)**: a harsh reviewer subagent on model `opus`. Give it a context file and the raw sources, have it verify claims itself, and loop until it says SHIP.
9. **Finish**: give a short pre-send checklist (README overclaims listed in `facts.md`, résumé, send time). Save `email.md` in `~/.t3/scratch/2026-11-18-want-to-send-this-as-af038d91/<company>/`.

## Email shape (default)

Present it in two separate parts, so the body can be pasted cleanly.

**1. Header table** (in the reply only, never inside the body):

| To | Cc | Subject | Attach | Send |
|---|---|---|---|---|
| verified address | second founder, only if verified | role name, lowercase, or the posting's exact format | résumé variant renamed `Firstname_Lastname.pdf` | recipient time (IST time) |

**2. Body**: plain paragraphs in the reply. No code fence, blockquote, bold or headings, because copying those pastes white or styled text into Gmail. Never copy it to the clipboard (no `pbcopy`); the user copies from the reply.

Body template:

hey <first name>, i'm <user first name>

i'm <title> at <current co>. before that i was a founding engineer at <prev co>, where i was the only dev besides the cto.

<one plain line on why them, in the user's terms: what they want to work on, or which of their projects is closest to what this company does. it leads into the bullets>
- <project>: <what it is, in the words the recipient would use>. github.com/<user>/<repo>
- <project>: <what it is>. <at most one result, said simply>. github.com/<user>/<repo>

would you be open to a call about <the role or area>?

Best,
<Name>
Portfolio

Hard format rules (check each before replying):
- **Fits on one phone screen**: about 120 words in the body, two bullets. Add a third only if each bullet is one short line. The rest belongs on the call.
- **One project per bullet.** Each bullet ends with that project's own link. No orphan link lines, no "also github.com/…" lines, no link-only paragraphs.
- **Each bullet is one or two sentences, with at most one number.** No brackets, semicolons, slash lists ("a/b/c") or lists of three inside a bullet. A bullet can be just what it is plus the link.
- **Bullets don't need the same shape.** Two with identical structure read like a template.
- No grouping header like "two things from <project>:", and no labels such as "not done:", "POW:" or "note:".
- The body holds nothing from the header (no To, Subject, Attach or Send lines) and no notes in brackets.
- Lowercase, short lines. "Portfolio" is the user's hyperlink to their site, so leave the word as is.
- The role goes in the subject and the ask, not in an "applying for X" line. If you applied through a form too, add "i applied on your careers page too."

## Why emails read AI-generated

Founders now screen for this first. If they decide it's generated, they don't check whether it's true. These are the tells the user's real emails had. `tells.py` catches the mechanical ones.

| Tell | From the ZKurve email | Instead |
|---|---|---|
| Density: every verified fact packed into one sentence | "i paused 1,000 episodes at once, all said ok, only 243 had saved state, so now a pause fails until…, and after a restart all 1,000 came back exactly" | The headline only. Details are what the call is for |
| Number stacking | "46% of the time under mmu_notifier_register… ~3,700 to ~18,000 vms/s" | At most one number per project, and never two in a sentence |
| Caveats in brackets | "(nested kvm on my mac)", "(circom, depth 20)", "(paired bootstrap)" | Choose a claim that is true without a caveat |
| Disclaimers nobody asked for | "that's the quota and billing path at 20k, not 20k sandboxes running at once" | Don't overclaim in the first place, and then you don't need one |
| A setup-and-reveal story in every bullet | "all said ok, only 243 had…, so now…" | At most one story per email, told the way you'd tell a friend |
| Jargon parades and lists of three | "namespaces/seccomp/cgroups", "auth, token budget, safety classifier", "model, adapter or prompt" | Name the thing. They'll ask how |
| Explaining their own field to them | "so you can prove you're in a set without saying which entry", sent to a ZK CTO | Use their vocabulary, never a definition |
| Labels and template scaffolding | "not done:", identical bullet shapes, subject "cold email for a rust engineering role at zkurve" | Plain sentences. The subject names the role, not the genre |
| Generic | Nothing in it was about ZKurve except its name | One line saying why them |
| Too precise for the register | Lowercase "casual" text carrying perf symbols and percentages | Casual words need casual content |

Lowercase doesn't make an email sound human. What sounds human is what the user says and how much of it.

### The read-aloud test

Before replying, read the body as the recipient would:
- Would the user type this on their phone in three minutes? A sentence that took effort to compress reads as written by a model. Unpack it or cut it.
- Could it go to another company with only the name changed? Then the "why them" line is missing or fake.
- Is there anything the recipient knows better than the user? Cut it.
- Does any sentence defend a claim before anyone has questioned it? Cut it.

## How much current job vs proof of work

| Role type | Current job | Proof of work |
|---|---|---|
| AI, research, interp, infra, systems | One line: title + company + previous founding role | 2 bullets, the bulk of the email |
| Full-stack/product role that matches the current job | One plain **paragraph** (what you build, the stack, who uses it). No bug-story checklist | 1–2 bullets for side projects, under "some of my other work:" |
| Research lab with an open problem you've worked on | One line | One short paragraph tying your method to their issue, then bullets |
| Follow-up | None | One new thing only |

- Never pitch the current job's clinical/internal software for AI roles that are unrelated to the industry.
- Use paragraphs only where the content is one connected story. Everything else goes in bullets.

## Words and tone

- Sound like an engineer typing fast: lowercase, plain verbs, comma splices are fine.
- The "why them" line is the user's reason, not praise. Good: "tracezero is the closest thing i've built to what you do", or "i want to work on mpc full time". If the reason isn't in `facts.md` or the conversation, write the factual version ("closest project") and ask the user for their own reason in one line next to the draft.
- Cut these, the user or a recipient has called them cringe or AI-written:
  - compliments ("loved what you're doing", "stuck with me", "clicked for me")
  - summarising their own post or product back to them
  - pointing out the weak spot in their work
  - tidy parallel phrasing and punchline sentences
  - template labels like "POW:" or "not done:"
  - "I care about rigor"-style self-description. Let the work show it.
  - everything in the tells table above
- Questions to them must not sound naive or clashy. If it isn't a sharp question from something the user hit themselves, cut it and ask for the call.
- Ask for an interview or a call, plainly. Never offer only to "chat about ideas".

## Honesty rules

- Every claim must survive the founder opening the repo. To get there, **say less rather than caveat more**: choose the claim that is true as stated ("a sandbox for untrusted code in rust"), round down, or drop the number. Conditions like "on my mac" and "same-host" stay in `facts.md` for the call. Use one in the email only when the claim would mislead without it, and then as plain words in the sentence, not brackets.
- Don't mix numbers from different experiments in one sentence. Don't claim features the code lacks. Use "avoided" when it was never a bug you fixed.
- Don't imply something is deployed, published or finished when it isn't. Don't add a "not done:" list either. If they would otherwise assume it's finished, say so in a few plain words inside the sentence ("not deployed yet").
- Don't state gaps first in writing (e.g. "i haven't used X"). Either frame it as what you want to work on next or leave it out. Never claim the missing skill.
- If an agent wrote the code, tell the user to be ready to explain it, and to say they had an agent's help if asked.
- Don't credit a founder's personal open-source tool as their company's product. Mention it only if it's good or widely used and relevant to the conversation; otherwise ignore it.
- Don't mention visa, relocation or remote unless the user asks. That's for the call. Fill location fields honestly.

## First email vs follow-up

- **First email:** never lead with bugs in their code (unless the user explicitly asks). Never pair a security finding with a job ask, because it reads like leverage. Report security issues privately and separately (security@ or security.txt), first.
- **Follow-up:** assume they read it and passed. The user has read receipts.
  - Wait about a week, and at least 3 business days. The ZKurve follow-up went out the next day and got a no.
  - Never write "bumping this", "in case it got buried", "last email", "i'm not a bot", or mention tracking.
  - Bring one new thing that is about **them**: a bug in their public repo with a tested fix (ask me, i will decide whether to open an issue or pr), a benchmark on their exact problem, an answer to a challenge they posted, or a new project matching their latest post. Another result from a project already in the first email doesn't count. It's more of the user, not something for them.
  - Shorter than the first email, under about 60 words. Easy ask: "could we talk for 15 minutes this week?"
  - When the new thing is a bug you found, say how you came across it, whichever is true: "i was using <product> and hit this, so i traced it back", or "i let my agents go through the <repo/product> to understand how it works, and on the way they found this". Never present it as an audit or as hunting for their bugs.
  - A bug follow-up stays short: what breaks and why, in plain words, in 2–3 lines, plus the issue link if one exists. Don't explain the fix or offer to open a PR, unless a PR is already open (then just link it).
  - Only bring a bug they can't already see. Red CI, failing tests, lint and build errors are already in front of the maintainer: never open an issue for them and never make "why your ci is red" the hook. Don't open issues at all by default; the bug goes in the email.
  - Reply in the same thread.
- One channel at a time (email or DM, not both). Don't send two founders separate copies; Cc instead. If a posting names an apply address, put it in **To** and the founders in **Cc**.

## When they reply

- **No, or no open roles:** reply in the same thread within a day. Two lines: thanks, and ask to be considered if something opens up. Don't re-pitch, attach anything or add a new project. Then add them to "Past targets" in `facts.md` as closed.
- **Criticism of the email:** accept it in a few words ("fair point, i'll rewrite it"). Never argue or explain how it was written. Offer the user, as their choice, an honest line if an agent drafted it ("i leaned on ai to tighten it and overdid it"). Add the quote and the lesson to the rejected table in `references/examples.md`, and to this skill if it's a new kind of mistake.
- **Yes, or a call:** answer the same day with two or three slots in their time zone (`sendtime.py` shows both clocks) and the résumé if it wasn't attached. Nothing else.

## Agents may read the email first

- Don't address the agent, and don't write anything shaped like an instruction.
- Put what you want in the subject and who you are in the first line. The subject names the role ("rust engineer", "founding engineer"), never the genre ("cold email for…", "cold dm…"), which reads like a template to the human.
- Use plain-text links. If you attach an image, describe what it shows in one sentence of text.

## Résumé

- Choose the variant whose top projects match the email (ML, systems, Go, Rust, full stack). If none shows what the email leads with, offer to build a new variant. Keep it to one page, packed with no empty space, and compile to check.
- Always attach the local `updated/` PDF, not the copy on the website.
- The résumé is where the dense details belong (numbers, stack, conditions). The email points to it.

## Forms

- Give field → value tables. Single-line fields get single-line answers. Leave CTC and notice-period values to the user.
- "Why us" answers: tie a real project to their stated work. Tell the user to rewrite anything personal in their own voice. The tells table applies here too.
- Never submit forms or send emails yourself without an explicit "submit"/"send".
- Never create issues, PRs, comments, forks, pushes or commits on any repo (theirs or the user's) without asking first. Prepare the patch and the issue/PR text locally, show them, and wait for an explicit "create"/"open"/"push".

## Where to find what

- **Proof bank and standing rules:** `~/.t3/scratch/2026-11-18-want-to-send-this-as-af038d91/facts.md`. It has verified facts, caveats, identity lines and past targets. Read it via `scripts/context.py`, which also prints outreach memory notes from any project.
- **Drafts, sent emails and replies per company:** `~/.t3/scratch/2026-11-18-want-to-send-this-as-af038d91/<company>/` (`email.md`, `followup.md`, `sent.md`, `reply.md`). Before any follow-up, read `sent.md` or the thread the user pastes; the sent text may differ from the draft.
- **The user's GitHub** (only for projects missing from `facts.md`): `gh api user --jq .login`. List non-fork repos, then read READMEs, `docs/`, result files and tests.
  - Check commit authorship before pitching a fork.
  - Check public descriptions and `docs/decisions.md`, which can read like an AI log.
- **Per-project deep work** (benchmarks, challenge results): search past threads with `agent-history search "<project>"`. Memory notes in those projects hold the verified numbers.
- **Current-job work:** threads on the work machine's linked T3 environment (`t3_environment_links`, then `t3_thread_list`).
- **Résumés:** Typst source in `~/Documents/Resumes/typst/` (shared `experience.typ`, `build.sh`); PDFs in `~/Documents/Resumes/updated/`.

## Output

Lead with the verdict (role, recipient, fit), then the header table, then the plain-text body, then the reasoning: why this angle and this recipient, why each line is there (and what was left out and why), what `tells.py` flagged and what you did about it, what was verified, what to fix before sending, and when to send. Save the draft. List sources.
