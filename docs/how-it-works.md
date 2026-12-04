# How it works

As of 2026-12-04.

## Shape

A static site with no build step and no runtime dependencies. GitHub Pages serves `main` as is, so a merge to `main` is live within a minute or two. `index.html` loads `interface.js` as an ES module, and everything else is imported from there.

| File | Role |
|---|---|
| `index.html`, `styles/` | Page and styles. Each screen sits on one card. Colours come from the album theme (five variables set by `interface.js`); the card and line colours are mixed from those with `color-mix()`. The album name and progress bar use `--accent-color`: the button colour when its contrast with the page colour (`--page-color`, below) is 3 or more, otherwise the text colour. Titles, song buttons, the ranking and the decision history use a serif font (`--display-font`); the "Sans-serif" switch adds `sans-font` to `<html>`, saved in `localStorage` as `fontStyle` and applied by an inline script in `<head>` before paint |
| `styles/backdrop.css`, `MeshColors.js` | The moving backdrop: four soft colour fields (`--mesh-1` to `--mesh-4`) drift behind the page under a fixed grey grain layer (SVG noise, overlay blend). They stay still under `prefers-reduced-motion`; at 600px wide or less only three fields show and they drift slower. `MeshColors.js` takes the fields from the button colours and two hue-shifted neighbours, or from a theme's own `meshColors` list of 4 hex colours (any other shape is refused and the plain button colours are used). Each colour keeps its hue and saturation and is moved lighter or darker, whichever is the smaller move, until the text colour reads on it: 4.5 for the page colour (`--page-color`) and 4.7 or more for the fields, raised per theme until every 25, 50 and 75% blend of page and fields also reaches 4.5. If no lightness gets there, black or white is used. The accent is checked against `--page-color`. The cards are 82% opaque so the colour shows through. Written from scratch: Spicy Lyrics, which inspired it, is AGPL |
| `interface.js` | Wires the DOM: list selection, the two choice buttons, the focus-mode question rows, results, toggles |
| `SongListFactory.js` | Builds every sortable list (one per album, plus hand-built discography lists) from `artist_data.json` |
| `artist_data.json` | Song names and colour themes per artist and album |
| `sorter/BaseSorter.js` | Shared sorter logic: asks the user, records decisions, infers known answers by transitivity, progress text and the `#progressBar` value |
| `sorter/MergeInsertionSorter.js` | Ford-Johnson merge-insertion sort, the fewest-comparisons option |
| `sorter/MergeSorter.js` | Plain merge sort, used when the merge-insertion toggle is off (it is on by default) |
| `sorter/SongSorterFactory.js` | Picks the sorter from the toggle and exposes one API to the page |
| `GraphUtils.js` | Transitive closure and reduction over decisions, used for inference and for clean exports |
| `scripts/add-list.mjs` | Adds an album or playlist to `artist_data.json` from a Spotify link or a tracklist (`npm run add`) |
| `ImportExportManager.js` | Copy decisions or rankings to the clipboard, and import earlier decisions |
| `FaviconManager.js`, `NotificationManager.js` | Favicon colour per theme; toast messages |
| `images/album_art_decomposition.R` | Offline R script used to pick theme colours from album art |

## Adding lists

`npm run add -- "<Spotify album or playlist link>"` adds a list to `artist_data.json` (`scripts/add-list.mjs`). It reads the tracklist from Spotify's public embed page (`open.spotify.com/embed/...`), so no Spotify account or API key is needed. Spotify's Web API was not used because since February 2026 it needs a Premium account and caps an app at 5 users, and it no longer returns the songs of playlists the user does not own.

- The link goes in quotes, since share links can hold `&`, which Windows shells split on.
- Albums take the artist and name from Spotify; an album credited to several artists needs `--artist`. Playlists need `--artist`. `--file` reads a pasted tracklist (track numbers and play times are trimmed).
- Repeats (ignoring case) are left out, since songs are keyed by name. `--skip` leaves out intros and the like; songs under a minute are listed as candidates.
- A new artist, or one in the data whose line is missing or commented out (such as `other`), gets an `addArtistToRepo` line in `SongListFactory.js`, with `displayName` when the key cannot spell the name. A list name that the key cannot spell is set in the album name map, replacing any earlier entry for that key.
- List keys are shared by every artist on the site, so a key already used by another artist is refused, and so are keys ending in `_discography` (the hand-built lists use those ids). Keys may hold letters, numbers, `_`, `&`, `!`, `?`, `.` and `-`.
- Files with CRLF line endings (a Windows checkout) keep them. Relative `--file` and `--html` paths are read from the folder the command was typed in.
- A new list gets a starting theme from the colours Spotify picks from the cover. Existing themes are kept. A theme can also take a `meshColors` list of 4 colours (for example from `images/album_art_decomposition.R`) to set the backdrop by hand.
- Artists with a hand-built discography list need the new songs added to it by hand; the script says so.
- Embed pages show at most 100 songs of a playlist. If Spotify changes the page, the script stops with an error and `--file` still works.

## Sorting

- Songs are identified by name, so a name must not repeat within one list (`tests/artist-data.test.mjs` checks this).
- Each answer is stored as `chosen > rejected`. Before asking, the sorter checks earlier answers and their transitive closure, so imported decisions can skip questions.
- `calculateWorstCase` and `calculateBestCase` set the starting "Comparison #x of a to b" range (in focus mode the text reads "x done of a to b", where done includes comparisons inferred from imports). `MergeInsertionSorter.calculateWorstCase` matches Ford-Johnson's known worst case (OEIS A001768) for 1 to 42 songs.
- During a merge-insertion sort, each binary-search insertion first counts as the range the starting formulas assume for it. Before each of its questions, and once when it ends, that range is swapped for the exact range still possible (a search over s songs takes floor(log2(s + 1)) or ceil(log2(s + 1)) more questions). So the range always holds the real final count, only narrows, and closes on it when the sort ends.
- There are no ties by design.
- Every question that does not wait on another answer is open at once. Merge sort runs all its merges at the same time, and each merge passes songs on as soon as it places them, so a merge in the next round can ask about the top songs of its two lists early. Ford-Johnson asks each pairing as soon as both songs are known, including pairings of winners in deeper rounds; its insertions stay one at a time, since each answer picks the next question. The questions asked are the same whatever order they are answered in (`tests/open-questions.test.mjs`).
- Focus mode (on by default) shows up to 10 open questions as rows, oldest first, with a note saying how many more are waiting. Answering a row removes it and the next waiting question joins the bottom. With focus mode off, the page shows the oldest open question as two big buttons, as before. Open questions live in `compareQueue` with an id; `handleOption(selectedLeft, id)` answers one, and an import answers every open question it settles.

## Tests

`npm run check` runs syntax and JSON checks, the docs lint and every `tests/*.test.mjs` file. `tests/sorter-harness.mjs` runs the real sorter classes in Node by stubbing `document` and `requestAnimationFrame`, and answers each question from a hidden true order. The sorter tests check, for 0 to 42 songs and 15 seeded orders each, that the ranking is exact and the questions asked never exceed the worst case. `tests/progress-bar.test.mjs` checks that the progress bar shows the same percent as the progress text. `tests/progress-estimates.test.mjs` checks, for 1 to 60 songs and 12 seeded orders each, that the merge-insertion progress range holds the real count at every question, never widens, and ends with best case, worst case and questions asked equal.

## Known issues

None.

## Not covered yet

- No browser test of the page itself (Playwright is available in cloud sessions).
- Import and export parsing has no tests.
- `runSort` in the harness replaces `requestUserComparison`; `runQueued` goes through the real question queue and `handleOption`, answering open questions in a chosen order. `doComparison` and inference run for real.
