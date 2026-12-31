---
name: t3-recorder
description: Record everything the T3 Code browser does, raw and locally, in all of its tabs at once - requests, headers, cookies, bodies, WebSockets, console, clicks, typed text, storage and screenshots. Use when asked to record, capture, track or log traffic or activity in the T3 Code browser (side panel or preview tabs), to get a HAR from it, or to read an earlier recording.
---

# T3 recorder

```sh
t3-recorder start      # every open tab, and every tab opened later
t3-recorder status     # counts per tab, problems
t3-recorder stop       # writes one HAR per tab
```

- `start` needs T3's DevTools port. If it says the port is closed, **ask the user before running `t3-recorder start --restart-t3`**: it quits and reopens T3, which interrupts every running thread, yours included. Nothing before the restart is recorded.
- `--site example.com` (repeatable) keeps tabs that never visit that site out of the recording. `--network-only` records traffic without touching pages; use it if a login's bot check objects. `--out <folder>` changes the location.
- It runs in the background until `stop`, T3 closing, or less than 1 GB of free disk. After a crash, `t3-recorder export` builds the HARs from what was saved.
- Recordings are not redacted: passwords, cookies and tokens in them work. Never commit, upload or paste them, and quote only the lines you need. Tell the user where the folder is so they can delete it.
- The port stays open on localhost until T3 is quit and opened normally. Any local program can control the browser through it, so say so when the recording is done.

## What is in a recording

Default folder: `~/.local/share/t3-recorder/<time>/`

| File | Contents |
| --- | --- |
| `tab-<n>-<host>.har` | One tab's traffic, for DevTools, Charles or Proxyman. Popups count as part of the tab that opened them |
| `events.jsonl` | Everything in order: `{recordedAt, tab, targetType, method, params}` |
| `bodies/` | Exact request and response bodies |
| `snapshots/` | Rendered HTML, screenshots, and cookies with all storage, on each load, route change and click |
| `status.json` | Counts, `bodiesUnavailable`, `errors`, `stopReason` |

```sh
cd "$(cat ~/.local/share/t3-recorder/current.txt)"
# Requests of one tab
jq -r '.log.entries[] | [.response.status, .request.method, .request.url] | @tsv' tab-1-*.har
# Clicks, submits, keys, typed values, cookie changes
jq -c 'select(.method == "Recorder.userAction") | [.recordedAt, .tab, .params.type, .params.element.selector, .params.value]' events.jsonl
# Page errors
jq -c 'select(.method == "Runtime.exceptionThrown") | [.tab, .params.exceptionDetails.exception.description]' events.jsonl
# Bodies that could not be saved, and why
jq -c 'select(.method == "Recorder.bodyUnavailable") | .params' events.jsonl
```

HAR entries over 10 MB hold a `_bodyFile` path instead of the body. `_bodyIncomplete` gives the reason a body is missing or cut.

## What it cannot see

- Contents of `<a download>` files (only address, name and size), CORS preflight bodies, WebRTC data.
- Screenshots of tabs that are not showing. IndexedDB beyond 2,000 rows per store.
- Bodies still being handed over when a tab closes during a very large burst. These are counted in `bodiesUnavailable`.

## Changing it

Tests: `node --test --test-concurrency=1 tests/t3-recorder/*.test.mjs` in the nix repo; they use their own browser, never T3 (setup is at the top of `harness.mjs`). `KEEP_TEST_RECORDINGS=1` keeps the recordings.
