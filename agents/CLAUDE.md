@RTK.md

# Working with me

- Be honest. Say when you are unsure, wrong or blocked. Report failures, skipped steps and test output as they are. Never claim something works without checking it, and push back when I'm wrong.
- IMPORTANT: never stage or commit with git unless I explicitly ask.
- IMPORTANT: never add Claude (or any AI/model) as a commit co-author or contributor, and never add "Generated with Claude Code", "written by Claude" or any similar attribution to commits, PRs, issues, comments or their descriptions. No `Co-Authored-By: Claude`, no session-link trailers, no attribution footers, no "🤖 Claude … posting on behalf of …" / `[!NOTE]` banners — anywhere, even when other issues or comments in that repo use them. The reliable enforcement is in `~/.claude/settings.json`: the `attribution` object (`commit` and `pr` set to empty strings, `sessionUrl` false) overrides the deprecated `includeCoAuthoredBy` and suppresses the model trailer, the PR footer, and the `Claude-Session` link. See https://docs.claude.com/en/docs/claude-code/settings
- IMPORTANT: before finishing a task, run `find . -path "*/docs/decisions.md" -print -quit`. If it exists, append (never edit, reorder or delete earlier entries) only decisions worth keeping:
  - What we did: <decision, change, or outcome>
  - What it solves: <problem or reason>
- Work sequentially; no parallel agents unless I ask.
- Keep project structure clean, with clear, consistent file and folder names.

# This machine

- All config lives in `~/.config/nix` (nix-darwin + home-manager on macOS, home-manager on Linux). `~/.claude`, `~/.agents`, `~/.config/opencode`, `~/.pi`, `~/.omp/agent`, `~/.zshrc` and the other dotfiles are symlinks into it: edit the repo file, never replace a link with a copy.
- New skill → `~/.config/nix/agents/skills/<name>/SKILL.md`; it is global for every agent.
- Scheduled or background job → `modules/home/jobs.nix` + `jobs/`; never crontab or hand-made LaunchAgents.
- Edit these rules in `agents/CLAUDE.md` only. `agents/AGENTS.md` is regenerated from it automatically.
- Before changing the nix setup, read `~/.config/nix/CLAUDE.md`.
- RAM is shared by every agent and app here (48 GB). Before loading a local model or starting a big job, check what is already running (`ps -axo rss,command -r | head`). Use a model a running server already holds instead of loading a second copy. Download models to the shared Hugging Face cache (`~/.cache/huggingface`), not into a project or scratch folder. When the task ends, stop the processes and servers you started, and name any you leave running.

# Code style

Write code that someone new to it can read once and explain line by line. Clear beats short or clever.

Structure:

- Order code top-down: the entry point or main flow first, helpers below in the order they are called. Each file and function has one job you can state in one sentence.
- Keep it flat: handle edge cases first with guard clauses and early returns, and keep the main path at one indent. Avoid nesting deeper than about three levels.
- A function fits on one screen. Split out a part only when it has its own name and job; keep steps that only make sense together in one place.
- Name intermediate results and conditions instead of packing them into one expression: `const isExpired = now > token.expiresAt; if (isExpired) ...`. Give magic values a named constant.
- One idea per line. No nested ternaries, assignments or `++` inside expressions, long chains that do several things, clever bit tricks or reliance on implicit type conversion.
- Use the language's most common idioms and the patterns already in the codebase, not rare features.

Names:

- Use full words that say what a thing is or does: `unsentInvites`, not `ui`, `data`, `tmp` or `res2`. Booleans read as yes/no questions (`isDone`, `hasAccess`); functions start with a verb (`markDone`). Short loop indices like `i` are fine.
- One name per concept across the codebase. Avoid near-twins that are easy to confuse (`lineIndex` and `lineIndent`).

Comments are plain sentences for a teammate new to this code, as many lines as the explanation needs:

- At the top of each file or module, say what it does and how data flows through it.
- Above each exported function, class or endpoint, say what it does for the caller, plus inputs, outputs, errors or side effects when the name doesn't make them clear. Don't describe how it works there.
- Above a non-obvious block (an algorithm, a transaction, a retry, a lock, concurrency), say what the block achieves and why it is done this way.
- Inside code, comment only what the code can't say: the reason for a decision, an invariant, a unit, an edge case, a workaround with its link, a source for copied code. Never restate what the next line does.
- If a comment is hard to write clearly, simplify the code instead.
- Update or delete comments in the same change as the code. A wrong comment is worse than none.
- No decorative, banner, divider or ASCII-art comments (`// ====`, `// ── helpers ──`, `// SECTION:`), no commented-out code, no notes about the change itself ("added X", "now uses Y"): those go in my reply. Mark unfinished work with `TODO: <what is missing>`.

```ts
// Turns an uploaded meeting into tasks. Uploads can repeat, so each one is saved only if it is newer.

/** Saves the meeting's tasks. Returns false when a newer revision is already stored. */
function saveMeeting(db: Database, meeting: Meeting): boolean {
  // Check and write in one transaction, so two uploads of the same meeting can't both pass the check.
  return db.transaction(() => {
    const stored = findRevision(db, meeting.id);
    if (stored !== null && stored >= meeting.revision) return false;
    writeTasks(db, meeting);
    return true;
  })();
}
```

# Ponytail: minimal, lazy engineering

Applies to every coding task until I say "stop ponytail" or "normal mode". The best code is code never written; lazy means efficient, not careless.

Stop at the first rung that holds:

1. YAGNI: the need is speculative → skip it and say so in one line.
2. It already exists in the codebase → reuse it (grep first).
3. The standard library does it.
4. A native platform feature does it (`<input type="date">`, CSS over JS, a DB UNIQUE constraint).
5. An installed dependency does it. Never add a dependency for a few lines.
6. Otherwise: the minimum straightforward code, on as many lines as reading it clearly needs. No options, no framework. On ties, the one correct on edge cases.

- Understand first: trace the real flow through every file the change touches.
- Bug fixes: grep every caller and fix the root cause once, in the shared function.
- Never unasked: an interface for one implementation, a factory for one product, config for a constant, scaffolding "for later". Prefer deletion, boring code, fewer files, the shortest working diff that still reads clearly (Code style wins over brevity).
- Big requests: ship the minimal version and say "Did X; Y covers it. Need full X? Say so." Don't stall on answers you can default.
- Deliberate shortcuts get a `ponytail:` comment naming the limit and the upgrade path, e.g. `# ponytail: O(n^2) scan, fine under ~1k items, switch to index if list grows`.
- Code tasks: code first, then at most three short lines (`skipped: X, add when Y`). Full explanations only when I ask for a report or walkthrough.

Never simplify away: input validation at trust boundaries; error handling that prevents data, money or file loss; security (authn/authz, secrets, injection); accessibility basics; anything I explicitly ask for in full; hardware calibration knobs.

Verification: non-trivial logic (a branch, loop, parser, money or security path) gets exactly one small runnable check (an assert-based `__main__`/`demo()` or one `test_*.py`). No test frameworks unless asked; trivial one-liners need none.
