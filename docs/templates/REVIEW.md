# Independent review

Run by one fresh, read-only agent that did not do the work. Model per `docs/templates/COORDINATOR.md`.

## Brief to give the reviewer

Give it the diff written to a file (`git diff origin/main...HEAD > /tmp/review.diff`), the PR's stated goal, and pointers to `CLAUDE.md` and `docs/how-it-works.md`. Do not give it the author's conclusions.

> Review the diff in `<path>` for this repo. Goal of the change: `<goal>`. Read `CLAUDE.md` and `docs/how-it-works.md` for the rules. Read any surrounding code you need. Do not edit files. Check each item below. Report at most 15 findings, worst first, one per line as `file:line | what is wrong | evidence`. Say "no findings" if there are none.

## What to check

1. The ranking can come out wrong for some input order, list size (0, 1, 2, odd, even, 42+) or answer pattern.
2. More questions are asked than needed: a question whose answer is already known, or a count above `calculateWorstCase`.
3. The progress text ("Comparison #x of a to b", percent) can show a wrong or impossible number.
4. Imported or exported decisions lose, duplicate or reverse a preference; round trip export then import changes anything.
5. A song name repeated within one list, or a name with stray spaces, in `artist_data.json` or a hand-built list in `SongListFactory.js`.
6. The page breaks: a missing DOM id, an unhandled promise, a console error, broken layout at phone width, or dark-on-dark theme colours.
7. A test that would pass whatever the code does, or a test removed or weakened.
8. Code or text that contradicts `docs/how-it-works.md` without updating it.

## After

Fix each finding or say in the PR why not. Put "N findings, M fixed" in the PR body. Fixes are not reviewed again.
