---
name: web-sweep
description: Screenshot or check many web pages, routes, widths or themes at once in headless Chrome, each captured the moment it is ready. Use when you need screenshots of more than two pages or sizes, a responsive or dark-mode check, before/after shots, or a check of every route for console errors, instead of writing a Playwright loop with fixed waits.
---

# Web sweep

```sh
node ~/.agents/skills/web-sweep/sweep.mjs --out /tmp/shots --widths 1440,768,390 http://localhost:3000/ http://localhost:3000/pricing
```

- Pass every page in one call: 8 load at a time (`--tabs`). A page is captured once fonts, images and finite animations are done and both the network and the DOM have been quiet for 500 ms, with a 5 s cap.
- Prints one path per shot, then `!` lines for HTTP errors, console errors and pages that never settled. Exits 1 if a page could not be captured.
- `--eval 'document.documentElement.scrollWidth > innerWidth'` prints a value per page (here: sideways overflow). `--dark` for dark mode.
- First use on a machine: run the `npm install` line it prints.
- Pages that need a login, clicks or a fixed clock: write your own script, but copy `trackRequests`, `waitUntilReady` and the tab pool from `sweep.mjs`, reuse one browser, and set `context.setDefaultTimeout(5000)` so a missing element costs 5 s, not 30.
