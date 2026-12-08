# Fresh audit, 2026-12-08: bars set before testing

Base: `main` at 6cd6565. Kind: adversarial review (each area is assumed to hide a defect until an attack built to expose it comes back clean). Ids B1 to B60; B12 onward are for findings and for pushes past clean results. Written after reading the docs and `sorter/BaseSorter.js`, before running any test. Lead: Fable 5.2. Prompt: `/mnt/project-files/prompts/fresh-audit-2026-12-08.md`.

| Id | Area | Attack and size | Fails when |
|---|---|---|---|
| B1 | Ranking and question count, both sorters | 0 to 300 songs, 20 seeded orders each, through the real question queue, answered in random, newest-first and oldest-first order; a person who changes their mind (answers from an inconsistent order) | a ranking differs from the true order, a pair is asked twice, a count is over `calculateWorstCase`, or a sort hangs |
| B2 | Progress text and bar | as B1, plus imports mid-sort, resume, and focus mode | the real final count leaves the shown range, the range widens, percent is over 100 or not a number, or the range does not close at the end |
| B3 | Question queue and page events | double clicks, an answer to a row just removed, a stale id, an import while rows are open, stop then resume mid-queue, keys and clicks mixed | an answer lands on the wrong question, a question is lost or doubled, or the screen sticks |
| B4 | Saving and resuming | broken JSON, wrong version, a song renamed or removed, two tabs on one list, storage full or blocked, switches changed between save and resume | a resumed sort ranks wrongly, asks an answered question, crashes, or keeps a save that no longer fits |
| B5 | Import and export | names holding `>`, `|`, `1.`, quotes, trailing spaces, look-alike letters; two songs differing only by case; loops; a line twice; a 2,000-line paste | a round trip changes the ranking, a decision is lost, doubled or reversed, a loop is accepted, or the message counts are wrong |
| B6 | Song data and list building | every list on the site | a name repeats ignoring case, spacing and quote style, a discography list misses a song from one of its albums, or a list has no theme with a `cover` |
| B7 | Theme and contrast maths | every theme plus 200 seeded random themes against the documented contrast bars; each JPEG fixture cut off at 10 points | a shown text pair is under its bar, the result differs between runs, or a bad JPEG throws instead of falling back |
| B8 | `npm run add` | copies of the embed fixtures with a changed layout, an empty success, a 403, over 100 songs, a used key, CRLF | it writes bad data instead of stopping with a clear error |
| B9 | The page and its design | every screen at 390 and 1280 wide on the three lowest-contrast lists; a first-time visitor's walk through a sort | sideways scroll, overlap, cut-off text, a control under 24 px, contrast under 4.5, or a step a newcomer cannot work out (design changes: report with a mock-up, do not build) |
| B10 | The checks | 20 small planted faults across sorters, queue, `SavedSort.js`, `DecisionText.js`, `MeshColors.js`, `interface.js` | any planted fault passes `npm run check` |
| B11 | Docs | every claim in `docs/how-it-works.md`, `docs/open-items.md`, `CLAUDE.md` against the code | a claim is wrong or out of date |

Sweeps (report only): each picked constant at half and double, counting lists whose outcome flips; Ford-Johnson against merge sort and binary insertion on question count.

Guess of the weakest three before testing: B5 import and export (two key formats in `BaseSorter.js`, one built with `|`, which song names can hold), B4 saving and resuming (newest code, PR 23), B3 the question queue (only one browser test covers `interface.js`).

Out of scope: the "fix mistakes after a sort" feature (its own thread is open); design choices the owner already picked from mock-ups; items the owner declined (visitor paste box, tie buttons, Atkinson Hyperlegible).

Already settled, not rerun as such: the 2026-12-05 audit (base d596192) held rankings and progress on 3,168 seeded sorts up to 259 songs, speed, and song-name repeats. Areas are re-attacked here where PRs 20 to 24 changed the code or the earlier attack was narrow.
