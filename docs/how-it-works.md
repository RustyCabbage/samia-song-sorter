# How it works

As of 2026-12-04.

## Shape

A static site with no build step and no runtime dependencies. GitHub Pages serves `main` as is, so a merge to `main` is live within a minute or two. `index.html` loads `interface.js` as an ES module, and everything else is imported from there.

| File | Role |
|---|---|
| `index.html`, `styles/` | Page and styles. Each screen sits on one card. Colours come from the album theme (five variables set by `interface.js`); the card and line colours are mixed from those with `color-mix()`. The album name and progress bar use `--accent-color`: the button colour when its contrast with the page is 3 or more, otherwise the text colour. Titles, song buttons, the ranking and the decision history use a serif font (`--display-font`); the "Sans-serif" switch adds `sans-font` to `<html>`, saved in `localStorage` as `fontStyle` and applied by an inline script in `<head>` before paint |
| `interface.js` | Wires the DOM: list selection, the two choice buttons, results, toggles |
| `SongListFactory.js` | Builds every sortable list (one per album, plus hand-built discography lists) from `artist_data.json` |
| `artist_data.json` | Song names and colour themes per artist and album |
| `sorter/BaseSorter.js` | Shared sorter logic: asks the user, records decisions, infers known answers by transitivity, progress text and the `#progressBar` value |
| `sorter/MergeInsertionSorter.js` | Ford-Johnson merge-insertion sort, the fewest-comparisons option |
| `sorter/MergeSorter.js` | Plain merge sort, used when the merge-insertion toggle is off (it is on by default) |
| `sorter/SongSorterFactory.js` | Picks the sorter from the toggle and exposes one API to the page |
| `GraphUtils.js` | Transitive closure and reduction over decisions, used for inference and for clean exports |
| `ImportExportManager.js` | Copy decisions or rankings to the clipboard, and import earlier decisions |
| `FaviconManager.js`, `NotificationManager.js` | Favicon colour per theme; toast messages |
| `images/album_art_decomposition.R` | Offline R script used to pick theme colours from album art |

## Sorting

- Songs are identified by name, so a name must not repeat within one list (`tests/artist-data.test.mjs` checks this).
- Each answer is stored as `chosen > rejected`. Before asking, the sorter checks earlier answers and their transitive closure, so imported decisions can skip questions.
- `calculateWorstCase` and `calculateBestCase` set the starting "Comparison #x of a to b" range. `MergeInsertionSorter.calculateWorstCase` matches Ford-Johnson's known worst case (OEIS A001768) for 1 to 42 songs.
- During a merge-insertion sort, each binary-search insertion first counts as the range the starting formulas assume for it. Before each of its questions, and once when it ends, that range is swapped for the exact range still possible (a search over s songs takes floor(log2(s + 1)) or ceil(log2(s + 1)) more questions). So the range always holds the real final count, only narrows, and closes on it when the sort ends.
- There are no ties by design.

## Tests

`npm run check` runs syntax and JSON checks, the docs lint and every `tests/*.test.mjs` file. `tests/sorter-harness.mjs` runs the real sorter classes in Node by stubbing `document` and `requestAnimationFrame`, and answers each question from a hidden true order. The sorter tests check, for 0 to 42 songs and 15 seeded orders each, that the ranking is exact and the questions asked never exceed the worst case. `tests/progress-bar.test.mjs` checks that the progress bar shows the same percent as the progress text. `tests/progress-estimates.test.mjs` checks, for 1 to 60 songs and 12 seeded orders each, that the merge-insertion progress range holds the real count at every question, never widens, and ends with best case, worst case and questions asked equal.

## Known issues

None.

## Not covered yet

- No browser test of the page itself (Playwright is available in cloud sessions).
- Import and export parsing has no tests.
- The harness replaces `requestUserComparison`, so the question queue, `handleOption`, progress display and the import path (`checkCurrentComparison`) are not exercised. `doComparison` and inference run for real.
