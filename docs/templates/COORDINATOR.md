# Coordinator guide

## Threads

- One thread per feature or fix, each with its own branch and PR. Only a direct follow-up to an open PR goes to that PR's thread. Independent asks run in parallel.
- A thread whose feature already carries several PRs is retired: follow-ups go to a fresh thread with a short brief (what exists, PR numbers, the ask).
- Several small tweaks to one area sent close together go to one thread as one PR.
- Brief every thread with `docs/templates/THREAD_BRIEF.md`.

## Models

A model the owner names wins.

| Job | Model | Effort |
|---|---|---|
| Fully specified edit, no judgment (add an album to `artist_data.json`, rename a label) | Haiku | any |
| Anything needing judgment: features, bug fixes, UI work, tests | Opus | medium |
| Open design or a change to sorting logic whose approach is not settled | Fable | medium, as lead; Opus or Haiku helpers do hands-on work |

## Independent review

Before merge, run `docs/templates/REVIEW.md` with a fresh read-only agent that did not do the work, never Haiku and never weaker than the author's model.

| Change | Reviewer |
|---|---|
| `sorter/`, `GraphUtils.js`, `ImportExportManager.js`, or anything that changes rankings or comparison counts | Fable, medium |
| Other logic or UI behaviour | Opus, medium |
| Cosmetic only (wording, colour, spacing), song-list or theme data only, docs only | skipped; the PR says so |

## Merging

- PRs open as drafts; CI skips drafts. The thread marks its PR ready once, when done, and merges it itself once `check` passes and review findings are fixed (standing rule, pending the owner's confirmation in project memory).
- A merge to `main` is live on the site immediately.
- No check run within about 10 minutes: merge on a local `npm run check` pass from a clean checkout, pasted in the PR.
- A PR with a question open for the owner stays draft until answered or 50 minutes pass.

## Usage

No usage cap set by the owner yet. CI minutes are free (public repo).
