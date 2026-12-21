# Coordinator guide

## Threads

- One thread per feature or fix, each with its own branch and PR. Only a direct follow-up to an open PR goes to that PR's thread. Independent asks run in parallel.
- A thread whose feature already has several PRs is retired: follow-ups go to a fresh thread with a short brief (what exists, PR numbers, the ask).
- Small tweaks to one area sent close together go to one thread as one PR.
- Brief every thread with `docs/templates/THREAD_BRIEF.md`.

## Models

A model the owner names wins. Set the model and effort when starting each thread or subagent; if one of them cannot be set, tell the owner which. No Haiku and no 5.5 models for new work.

| Job | Model | Effort |
|---|---|---|
| Fully specified change, no judgment (wording fix, named one-line fix, add an album to `artist_data.json`, routine run). If it turns out to need judgment, report back and stop | Sonnet 5.6 | low |
| Building (features), UI work, debugging and bug fixes. If medium is not enough, move to Opus 5.6 low, not Sonnet high | Sonnet 5.6 | medium |
| Planning, coordinating other agents, analysis, test design, open design (including a sorting change whose approach is not settled), all reviews | Opus 5.6 | low |
| Very hard tasks only, when Opus 5.6 low has fallen short or clearly would | Opus 5.6 | xhigh |

Fable only when the owner asks for it by name.

## Independent review

Before merge, run `docs/templates/REVIEW.md` with a fresh read-only agent that did not do the work.

| Change | Reviewer |
|---|---|
| Any logic or UI behaviour, including `sorter/`, `GraphUtils.js` and `ImportExportManager.js` | Opus 5.6, low |
| Cosmetic only (wording, colour, spacing), song-list or theme data only, docs only | skipped; the PR says so |

## Merging

- PRs open as drafts; CI skips drafts. The thread marks its PR ready once, when done, and merges it itself once `check` passes and review findings are fixed (standing rule, confirmed by the owner on 2026-12-04).
- A merge to `main` is live on the site immediately.
- No check run within about 10 minutes: merge on a local `npm run check` pass from a clean checkout, pasted in the PR.
- A PR with a question open for the owner stays draft until answered or 50 minutes pass.

## Usage

No usage cap (owner, 2026-12-04). CI minutes are free (public repo). Builds and tests use the America/Edmonton time zone.
