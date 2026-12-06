# Claude instructions: Yet Another Song Sorter

A static site that ranks an artist's songs through pairwise choices, with a Ford-Johnson (merge-insertion) option that asks the fewest questions. GitHub Pages serves `main` directly: **a merge is live on the site.**

How it works now: `docs/how-it-works.md`. Waiting work: `docs/open-items.md`. Owner's idea list: `todo.md`. `README.md` is the owner's own voice; do not rewrite it.

Reading: `artist_data.json` is large; use `git diff --stat` and grep, never `cat` it whole. Send output over ~200 lines to a file and grep it.

## Rules

- No build step and no runtime dependencies. Keep it that way unless the owner agrees otherwise. Node 22 is used only for checks. Playwright is the one development dependency (owner agreed 2026-12-06); only `tests/browser/page.browser.mjs` uses it.
- After a change, run `npm run check` (syntax, JSON, docs lint, every `tests/*.test.mjs`, then the page in a browser). A change to `interface.js`, `index.html` or `ImportExportManager.js` needs a case in `tests/browser/page.browser.mjs` that would fail without it. A sorter change needs a test in `tests/` that would fail without it; use `tests/sorter-harness.mjs` to drive the real sorter classes.
- Never weaken, skip or delete a test to get a green check.
- Songs are keyed by name: a name must not repeat within one list.
- The owner judges UI changes from mock-ups: show a mock-up and get a yes before building one. Then serve locally (`python3 -m http.server`) and check it in Playwright at phone and desktop width before the PR.
- Update `docs/how-it-works.md` when behaviour or structure changes.
- Branch per thread; merge `origin/main` into the branch before each push. Open the PR as a draft using the template, and subscribe to its activity.
- Before merging a code PR, run the independent review in `docs/templates/REVIEW.md` with the reviewer named in `docs/templates/COORDINATOR.md`. Fix what it reports or say why not. Cosmetic, song-list-only and docs-only PRs skip it and say so.
- When done: mark the PR ready, wait for `check`, unsubscribe just before the merge call, merge, then send the final reply. No check run in ~10 minutes: merge on a local `npm run check` pass, pasted in the PR.
- A thread that stops before its merge leaves a hand-off note in the PR body: done, left, next command.
- Go ahead without asking: reading, running checks, fixing review findings, editing code and data, opening and merging the thread's own PR. Ask first: deleting the owner's files, changing a standing rule, adding a dependency or build step, anything outside this repo.
- Finish the plan: own every part and finish every item. `docs/open-items.md` holds only work that must wait.
- Writing: replies, PR text and page text follow the `plain-numbers-writing` skill and must not read as machine-written. Repo docs are plain and impersonal, no em-dashes (the docs lint enforces this in `CLAUDE.md` and `docs/`).

## Coordinator

Threads, models, reviewers and merging: `docs/templates/COORDINATOR.md`. Briefs: `docs/templates/THREAD_BRIEF.md`.
