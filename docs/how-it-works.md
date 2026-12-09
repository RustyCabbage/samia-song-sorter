# How it works

As of 2026-12-08.

## Shape

A static site with no build step and no runtime dependencies. GitHub Pages serves `main` as is, so a merge to `main` is live within a minute or two. `index.html` loads `interface.js` as an ES module, and everything else is imported from there.

| File | Role |
|---|---|
| `index.html`, `styles/` | Page and styles. Each screen sits on one card. Colours come from the album theme (five variables set by `interface.js`); the card and line colours are mixed from those with `color-mix()`. The album name and progress bar use `--accent-color`: the button colour when its contrast with the page colour (`--page-color`, below) is 3 or more, otherwise the text colour. Titles, song buttons, the ranking and the decision history use a serif font (`--display-font`); the "Sans-serif" switch adds `sans-font` to `<html>`, saved in `localStorage` as `fontStyle` and applied by an inline script in `<head>` before paint |
| `styles/backdrop.css`, `MeshColors.js` | The moving backdrop: four soft colour fields (`--mesh-1` to `--mesh-4`) drift behind the page under a fixed grey grain layer (SVG noise, overlay blend). They stay still under `prefers-reduced-motion`; at 600px wide or less only three fields show and they drift slower. `MeshColors.js` takes the fields from the button colours and two hue-shifted neighbours, or from a theme's own `meshColors` list of 4 hex colours (any other shape is refused and the plain button colours are used). Each colour keeps its hue and saturation and is moved lighter or darker, whichever is the smaller move, until the text colour reads on it: 4.5 for the page colour (`--page-color`) and 4.7 or more for the fields, raised per theme until every 25, 50 and 75% blend of page and fields also reaches 4.5. If no lightness gets there, black or white is used. If that first try leaves a blend, the muted text or the ranking rows under their bars (see Text contrast), the page and the fields are both held to a higher contrast, in steps of 0.2, until every bar is met; the themes in `artist_data.json` all pass on the first try. The accent is checked against `--page-color`. The cards are 82% opaque so the colour shows through. Written from scratch: Spicy Lyrics, which inspired it, is AGPL |
| `interface.js` | Wires the DOM: list selection, the two choice buttons, the focus-mode question rows, results, toggles |
| `SongListFactory.js` | Builds every sortable list (one per album, plus hand-built discography lists) from `artist_data.json` |
| `artist_data.json` | Song names per artist and list, a theme per list (`themes`) and one per artist (`theme`) |
| `sorter/BaseSorter.js` | Shared sorter logic: asks the user, records decisions, infers known answers by transitivity, progress text and the `#progressBar` value |
| `sorter/MergeInsertionSorter.js` | Ford-Johnson merge-insertion sort, the fewest-comparisons option |
| `sorter/MergeSorter.js` | Plain merge sort, used when the merge-insertion toggle is off (it is on by default) |
| `sorter/SongSorterFactory.js` | Picks the sorter from the toggle and exposes one API to the page |
| `sorter/FixMistakes.js` | Fixing mistakes after a sort: the answers behind a pair, the fewest answers to drop, and the redo question estimate |
| `GraphUtils.js` | The shared pair keys the sorter uses for known answers, and transitive closure and reduction over decisions, used for clean exports and imports |
| `scripts/add-list.mjs` | Adds an album or playlist to `artist_data.json` from a Spotify link or a tracklist, and sets themes from Spotify images (`npm run add`) |
| `scripts/add-server.mjs`, `scripts/add-page.html`, `add-list.bat` | The local add page: the same adding from a page with a paste box, on this computer only (see Adding lists) |
| `scripts/cover-theme.mjs`, `scripts/jpeg-thumb.mjs` | Turn a cover JPEG into a theme (see Themes below). The JPEG reader is written for this repo so there is no image dependency |
| `ImportExportManager.js` | The copy and import controls and the import dialog |
| `SavedSort.js` | Keeps a sort in progress in `localStorage` (see Saved sorts below). No DOM, so tests run it in Node |
| `DecisionText.js` | Reads and writes decisions as text (`1. Song A > Song B`) and works out which imported decisions to add. No DOM, so tests run it in Node |
| `FaviconManager.js`, `NotificationManager.js` | Favicon colour per theme; toast messages |
| `images/album_art_decomposition.R` | Offline R script that was used to pick the old hand-made theme colours; no longer needed |

## Adding lists

`npm run add -- "<Spotify album or playlist link>"` adds a list to `artist_data.json` (`scripts/add-list.mjs`). It reads the tracklist from Spotify's public embed page (`open.spotify.com/embed/...`), so no Spotify account or API key is needed. Spotify's Web API was not used because since February 2026 it needs a Premium account and caps an app at 5 users, and it no longer returns the songs of playlists the user does not own.

- The link goes in quotes, since share links can hold `&`, which Windows shells split on.
- Albums take the artist and name from Spotify; an album whose artists Spotify lists with commas needs `--artist` (a credit such as "A & B" is taken as one artist name). Playlists need `--artist`. `--file` reads a pasted tracklist (track numbers and play times are trimmed).
- Repeats (ignoring case) are left out, since songs are keyed by name. Names are put in composed form (NFC) and lose zero-width characters (U+200B to U+200D, U+FEFF) first, so names that only look the same count as repeats. A name holding a control character is refused. `--skip` leaves out intros and the like; songs under a minute are listed as candidates.
- A new artist, or one in the data whose line is missing or commented out (such as `other`), gets an `addArtistToRepo` line in `SongListFactory.js`, with `displayName` when the key cannot spell the name. A list name that the key cannot spell is set in the album name map, replacing any earlier entry for that key.
- List keys are shared by every artist on the site, so a key already used by another artist is refused, and so are keys ending in `_discography` (the hand-built lists use those ids). Keys may hold letters, numbers, `_`, `&`, `!`, `?`, `.` and `-`.
- Files with CRLF line endings (a Windows checkout) keep them. Relative `--file` and `--html` paths are read from the folder the command was typed in. A `--file` tracklist is read as UTF-8, or as UTF-16 when it starts with a byte order mark (Notepad's "Unicode").
- A new list gets its theme from its cover (see Themes). `--replace` replaces the theme too; `--theme-only` redoes only the theme of an existing list (`--key` names it when the key is not made from the album name). An artist link (`npm run add -- "<artist link>"`) sets the artist's theme from their photo and changes no songs. `--image` reads a saved JPEG instead of fetching the cover.
- Artists with a hand-built discography list need the new songs added to it by hand; the script says so.
- Embed pages show at most 100 songs of a playlist. If Spotify changes the page, or the page is cut off, the script stops with an error and `--file` still works.

### The local add page

`add-list.bat` (double-click on Windows) or `npm run add:page` starts `scripts/add-server.mjs` and opens `http://localhost:8017/add` (the next free port up to 8026 if that one is taken). The page does what `npm run add` does: Look up reads the link and shows the list in its cover colours, with the artist, the list name and the key to change and a box per song (songs under a minute start unticked). Add writes the files through the same code as the command (`addFromSource` in `scripts/add-list.mjs`), using the tracklist and cover read at Look up. "Only redo the colours" shows when the key is already taken and does what `--theme-only` does; an artist link sets the artist colours. When a list's key is already used by another artist, Look up suggests `<key>_<artist key>`. Error messages that name command-line options are reworded for the page.

The same server serves this folder's copy of the site, so "Open it in the sorter" opens `/?list=<key>`. The site itself reads `?list=` on load and starts on that list (an unknown key is ignored), which works on the live site too.

The server listens on 127.0.0.1 only and answers only requests whose Host is `localhost` or `127.0.0.1` on its port. The two actions (`/api/lookup`, `/api/add`) take JSON by POST only and refuse another Origin, so a web page elsewhere cannot add a list. Hidden files and files outside the folder are not served. The page is in the repo, so GitHub Pages serves a copy of it, but there it only says how to start it locally. `tests/add-server.test.mjs` and the browser test drive the server with Spotify's replies taken from `tests/fixtures`.

## Themes

Every theme comes from a Spotify image, not by hand. `npm run add` reads the image link from the embed page (the size closest to 300 pixels), fetches it from Spotify's image servers and builds the theme in `scripts/cover-theme.mjs`:

1. `jpeg-thumb.mjs` reads one colour per 8x8 block from the JPEG (the block average, from the DC coefficient), for baseline and progressive files. A file that says it is over 4096 pixels a side (Spotify covers are 640 at most), has a sampling factor outside 1 to 4, or whose image data ends long before the image does is refused.
2. The block colours are grouped into up to 6 colours by k-means, started from colours spread by brightness so the result is the same each run. Groups closer than 12 (RGB distance) are merged.
3. The page colour is the biggest group. The text is a cover colour with contrast 7 or more on the page, else near-white or near-black tinted with the page (plain white or black if the tint drops it under 4.5). The button is the group with the best score for colourfulness, share and distance from the page, among groups at least 50 (RGB) from the page when there are any; it is then made lighter or darker until its contrast with the page is 2 or more. Button text is whichever of text, page, near-white and near-black reads best on the button, and the button is moved until that reaches 4.5. Hover is the button moved up to 18% away from the button text (lighter under dark text), keeping 4.5. If that last move takes the button under 2 on the page, the button gets a lightness that meets both bars. `meshColors` are the 4 biggest groups that differ from the page and each other by 28 or more; when fewer than 4 do, the rest are taken from the other groups and then from mixes.
4. The theme is checked against every bar the site holds it to (above, the backdrop and Text contrast). If one fails, near-white, near-black, white and black text are tried in turn and the first that passes them all is kept. In 20,000 random palettes none was left failing; if one ever is, the command prints a warning naming the bar. A colour that is not `#RRGGBB` stops the theme with an error.

Each theme stores the image it came from in `cover` (`album/<id>`, `playlist/<id>` or `artist/<id>`), using the id in the link typed (the page's own id only when it is valid and there is no link). With no valid id no theme is written. If the image cannot be fetched or read (a cut-off file, CMYK, arithmetic coding, 12-bit, the faults above), the command says why and uses Spotify's own colour picks from the embed page, put through the same steps 3 and 4. `--image` needs a Spotify link too, so `cover` is always set; `--replace` from a tracklist removes the old list colours, so the list falls back to the artist's. Links on the page hover in `--accent-color`, which is held to contrast 3 with the page. A list without its own theme (no cover, such as a pasted tracklist or a hand-built discography list) takes the artist's theme from their photo; an artist without one takes Bloodless (`DEFAULT_THEME` in `SongListFactory.js`), which is also the look before a list is picked. `tests/artist-data.test.mjs` checks that every list on the site has a theme with a `cover`.

## Sorting

- Songs are identified by name, so a name must not repeat within one list (`tests/artist-data.test.mjs` checks this).
- Each answer is stored as `chosen > rejected`. Before asking, the sorter checks earlier answers and the chains they form (a > b and b > c settle a > c), so imported decisions can skip questions. The known answers are kept in step with the history as it grows, not rebuilt: a map of direct answers per pair, and per song the songs it beat by an answer or import, searched for a chain when a pair has no direct answer. Answers the sorter worked out add no chain, so they only go in the direct map. Importing a full export of the 259-song Taylor Swift discography and sorting through it takes about 0.1 s of CPU (it took 14 to 20 s when each worked-out answer rebuilt the whole transitive closure); `tests/import-speed.test.mjs` holds it under 2 s.
- Pairs and decisions are keyed with `pairKey` and `decisionKey` from `GraphUtils.js`, which join the names with a character that cannot be in a song name, since names can hold `|` (`... | The Eras Tour`).
- `calculateWorstCase` and `calculateBestCase` set the starting "Comparison #x of a to b" range (in focus mode the text reads "x done of a to b", where done includes comparisons inferred from imports). `MergeInsertionSorter.calculateWorstCase` matches Ford-Johnson's known worst case (OEIS A001768) for 1 to 42 songs. Both give 0 for 0 or 1 songs, and the percent is 0 when there is nothing to ask.
- During a merge-insertion sort, each binary-search insertion first counts as the range the starting formulas assume for it. Before each of its questions, and once when it ends, that range is swapped for the exact range still possible (a search over s songs takes floor(log2(s + 1)) or ceil(log2(s + 1)) more questions). So the range always holds the real final count, only narrows, and closes on it when the sort ends.
- A known answer is cached per pair as "the first song of the pair's key won", so the lookup gives the same answer whichever way round the pair is asked (`tests/known-preference.test.mjs`).
- There are no ties by design.
- Every question that does not wait on another answer is open at once. Merge sort runs all its merges at the same time, and each merge passes songs on as soon as it places them, so a merge in the next round can ask about the top songs of its two lists early. Ford-Johnson asks each pairing as soon as both songs are known, including pairings of winners in deeper rounds; its insertions stay one at a time, since each answer picks the next question. The questions asked are the same whatever order they are answered in (`tests/open-questions.test.mjs`).
- Focus mode (on by default) shows up to 10 open questions as rows, with a note saying how many more are waiting. Answering a row removes it and the next waiting question takes its place, so the rows under the pointer do not change; further new questions join the bottom. A row that is new in its place, or that moved up because no question was left to fill a gap, is faded and ignores taps for 0.4 s after its last move (`FRESH_ROW_MS`, class `fresh`), so a second tap in the same spot cannot answer a question nobody has read. Keyboard answers are not held back. With focus mode off, the page shows the oldest open question as two big buttons, as before. Open questions live in `compareQueue` with an id; `handleOption(selectedLeft, id)` answers one, and an import answers every open question it settles. The big buttons answer the id of the question they show (`answerShown`), as the rows do, so a second click before the next question is drawn does nothing.

## Fixing mistakes after a sort

The results page lets a person drop answers they now think were wrong and sort again, as many times as they like. Logic is in `sorter/FixMistakes.js`; the page side is the `fix` section of `interface.js`, styled by `styles/fix-mistakes.css`.

- Each ranked song is a button. Tapping one, then a song above it, opens a panel under it: "Why Y is above X", with the shortest run of the person's answers that puts Y over X (`answerChain`), each with a Wrong tick. When other answers also put Y over X, the panel says ticking these alone may not move it.
- "Choose between the two" in the panel: picking X drops the fewest answers that put Y over X (a minimum cut by max flow, `fewestToDrop`), records X > Y as a new answer, and sorts again. Picking Y closes the panel.
- The decision history has a Wrong column. Any ticked answer, in the table or the panel, shows the redo bar, which counts the ticks and says about how many questions a redo asks.
- A redo starts the same sorter on the same song order (`BaseSorter.startRedo`) with every answer not dropped given back as it was, so only what they no longer settle is asked. New answers are numbered after the last one. Dropped answers are never flipped, since a flipped answer can contradict the rest.
- The question estimate runs the redo on spare sorters (`countRedoQuestions`), answering from a few likely rankings: the current one, and for each dropped answer (up to 4) the loser moved just above the winner or the winner just below the loser, and one with every dropped answer's loser moved above its winner at once. It gives the range as "about a to b"; it is not a bound.
- After a redo the page says how many answers were dropped and added and how many songs moved, with an arrow and place count on each moved song. Dropped answers stay in the table crossed out and are left out of the copied history; the latest round's new answers have a bar at the left edge (not a shaded row, which put the text under 4.5 in 4 themes). Copy ranking reads only the song names.
- During a redo the progress line reads "Redo: question n" (or "Redo: n answered" in focus mode), counting only the redo's questions, so the number matches the history. "Inferred N comparisons" toasts are not shown for the kept answers, only after an import made during the redo. Imported answers are named "an imported answer" in the panel and redo text.
- A redo is not saved: the stop button is hidden and the sorting screen says so. The finished ranking was not saved either.
- `tests/fix-mistakes.test.mjs` checks, for both sorters, 2 to 30 songs and 6 orders each with about 15% wrong answers, that dropping the wrong answers and redoing gives the true order, asks only open questions, keeps the old numbers and that the estimate is exact when answered from the true order; that a chosen pair ends the right way round with every kept answer still holding; and that `fewestToDrop` matches a brute-force smallest set. The browser test runs both ways in at phone and desktop width.

## Import and export

- Export writes one line per decision, winner first: `1. Song A > Song B`. With "clean preferences" on, only decisions the others do not imply are written, from the top of the ranking down.
- Import reads lines of that shape and skips the rest. A name is matched to the current list exactly first, then with spaces at either end trimmed, then without regard to case when only one song of the list fits (two songs that differ only by case are told apart). Quote marks around a name are dropped unless the quoted name is itself a song (`"Slut!"`).
- A name can hold ` > `, so each ` > ` of a line is tried, first as export writes it (one space after the number, names untrimmed), then with any spacing. The first split with a song of the list on both sides is taken; when none has, the line is split at its first ` > `. A line that fits two ways (songs `A`, `A > B`, `B > C` and `C`, line `A > B > C`) is read at the first split.
- A decision is left out when the sort already holds that exact decision, when it names a song outside the list, or when it contradicts earlier answers or earlier lines (it would close a loop). With "clean preferences" on, decisions the others imply are left out too, and two lines about a song outside the list can join into one decision between songs inside it. The message after an import counts each reason; with "clean preferences" on it opens with the decisions added and the lines read, then the reasons. A line about a song outside the list counts as that even when it would also close a loop (`zz > zz`), and in both modes a line that contradicts the sort's answers counts as a contradiction, not as implied.
- `tests/decision-text.test.mjs` checks that every song name on the site survives export then import, as do names that hold ` > `, differ only by case or start or end with a space, and that a finished sort of each list up to 31 songs, exported and imported, answers every question of a new sort. `tests/artist-data.test.mjs` keeps the site's lists free of names that differ only by case or start or end with a space.

## Text contrast

- Notes, counts, hints and the "or" between songs use `--muted-text-color`, not opacity. `mutedTextColor` in `MeshColors.js` starts at 75% text over the card and moves toward the text colour until it reaches 4.6 on every card colour the theme can show: the 82% card over the page, over each backdrop field and over an even blend of any two (`cardColours`). If even the text colour falls short there, its lightness is moved away from the cards. If no lightness reaches the bar, the backdrop is held to a higher contrast (see the `MeshColors.js` row of Shape).
- Ranking rows and the decision table sit on `--tile-color`: 12% white under dark text or 12% black under light text (`tileColor`), so the text keeps 4.5 or more; the backdrop check holds this bar too. A tint toward the text colour put 10 of 40 lists under 4.5.
- `:root` in `styles/main.css` holds Bloodless's values for both, for the first paint. `tests/mesh-colors.test.mjs` checks every theme against these bars and that the CSS default matches Bloodless.
- The album name (`.list-name`) uses `--accent-text-color`: the accent mixed toward the text colour, as little as it takes, until it reaches 4.5 on every card colour (`accentTextColor` in `MeshColors.js`); where no mix gets there, the text colour pushed lighter or darker until it does (Taylor Swift's Red: the text colour is 4.47 on one card). The progress bar keeps `--accent-color`, which is held to 3. 12 of the 45 themes get a moved colour, Bloodless among them.

## Keyboard and screen readers

- Every control is a real `<button>`, `<select>` or checkbox, including the copy and import links, and shows a focus ring when reached by keyboard.
- An answer given by keyboard keeps the focus for the next question: on the same big button, or in focus mode on the row that takes the answered row's place. A click or tap drops the focus so the button does not stay highlighted (`event.detail` tells the two apart).
- Toggles are 44 by 24 px and the copy and import buttons 44 px tall. Each "?" is a 28 px button after its toggle's label (outside the `<label>`, so it does not flip the toggle). Its hint (`.help-text`) opens under the row: a tap or click toggles it, keyboard focus opens it and moving focus away closes it unless a click opened it, and Escape closes it (`setupHelpHints` in `interface.js`).
- The import box is a `role="dialog"`. Tab stays inside it, Escape closes it, and closing gives the focus back to "Import preferences".
- The "source" link sits at the end of the page, under the card, with padding that gives it a tap area of about 60 by 37 px. It is not fixed to the screen: a fixed link sat on top of song buttons and "?" buttons at phone widths.
- At 200% text size on a phone the labels of the switches move to their own line (`min-width` on `.slider-label`), so nothing runs off the side, and long song names in the ranking break inside a word if they must. Answer numbers in the decision history stay on one line.

## Saved sorts

A sort in progress is saved in the browser after each answer and each import, one save per list, under `savedSort:<list id>` in `localStorage`. A save holds the song order the sort started with, which sorter it uses, the imported decisions, the person's own answers, the percent shown and the time of the last answer or import (giving back saved answers on resume does not move it). Answers the sorter worked out are not saved, since a resumed sort works them out again.

- When the chosen list has a save, the selection screen shows "You have a sort in progress" with Resume ranking and Start over in place of Start Ranking. On load the page opens on the list saved most recently.
- Resuming starts the same sorter on the saved order, adds the imports first, then gives each saved answer again as its question comes up (`replay` in `BaseSorter.doComparison`, checked before inference). The shuffle and Ford-Johnson switches do not apply to a resumed sort (the box says so); focus mode does. "Inferred N comparisons" toasts are not shown again while a resume catches up, which ends at the person's first answer or import. The box counts imported decisions apart from the person's own answers.
- "Stop here and finish later" on the sorting screen saves at once and goes back to the selection screen. Finishing a sort, or Start over, deletes the save.
- A save is deleted when it no longer fits its list (a song added, removed or renamed), when it cannot be read, when its format version is not 1, when its time is not a valid date or when its percent is outside 0 to 100.
- When the browser blocks storage, nothing is saved, the stop button is hidden and the sorting screen says refreshing will lose the answers. A save that fails part-way (storage full) switches the sorting screen to the same state (stop button hidden); if the save made by "Stop here and finish later" itself fails, the page stays on the sorting screen. The next save that works switches it back.

## Tests

`npm run check` runs syntax and JSON checks, the docs lint, every `tests/*.test.mjs` file, and then the page in a real browser (below). `tests/sorter-harness.mjs` runs the real sorter classes in Node by stubbing `document` and `requestAnimationFrame`, and answers each question from a hidden true order. The sorter tests check, for 0 to 42 songs and 15 seeded orders each, that the ranking is exact and the questions asked never exceed the worst case. `tests/progress-bar.test.mjs` checks that the progress bar shows the same percent as the progress text. `tests/progress-estimates.test.mjs` checks, for 1 to 60 songs and 12 seeded orders each and for both sorters, that the progress range holds the real count at every question, never widens, and ends with best case, worst case and questions asked equal. `tests/graph-utils.test.mjs` checks the transitive closure, reduction and ordering in `GraphUtils.js`, including that decisions with the same winner are listed from the top down. `tests/import-speed.test.mjs` imports a full export of the longest list into a new sort and holds the CPU time under 2 s. `tests/artist-data.test.mjs` also checks that each artist's album lists are offered newest first (the reverse of their order in `artist_data.json`), with a discography list last. `tests/resume-sort.test.mjs` stops each sorter part-way (2 to 34 songs, 3 orders, 3 stopping points), saves and reloads through `SavedSort.js`, resumes, and checks that the ranking is exact, no answered question is asked again, and the questions asked in total match an unbroken sort. It also checks that imports survive a resume, that 150 songs resume in under a second, that a save keeps the time of the last answer, and that saves that no longer fit their list, or hold a time or percent the page cannot show, are dropped. `tests/known-preference.test.mjs` checks that "Inferred" toasts come back after the first answer of a resumed sort.

### The page in a browser

`tests/browser/page.browser.mjs` serves the repo from a local port and drives it in Chromium through Playwright, using only the page's own buttons and keys:

- a full sort by clicks at phone (390) and desktop (1280) width, in focus mode and one-question mode, with both sorters: the ranking shown is exact, the progress bar matches the percent, nothing scrolls sideways and the console stays free of errors;
- copy history and copy ranking, then an import through the dialog that answers every question of a new sort, with only the imported decisions in the history table;
- in one-question mode, two clicks in the same frame answer one question;
- storage that fills up part-way: the sorting screen switches to the cannot-save note and back;
- a keyboard-only run: answers keep the focus, Tab reaches the copy and import buttons, the dialog holds Tab and Escape gives the focus back;
- a reload part-way through, Resume ranking (with Start Ranking hidden), and the right ranking at the end.
- a link with `?list=` opens on that list;
- the local add page at phone and desktop width on a copy of the repo: a bad link shows its error, Look up, unticking, Add, then "Open it in the sorter" shows the new list.

Playwright (pinned in `package.json`) is the only development dependency; the site still loads nothing from it. CI installs it with `npm ci` and `npx playwright install --with-deps chromium`. On a machine without Playwright or its Chromium, `npm run check` prints `skip` for this step and says which is missing; in CI that is a failure. The check also looks for Playwright on `NODE_PATH` and beside Node, where a cloud session has it. The test picks the first list of 8 to 14 songs, so no list is named in it. `npm run test:page` runs this file alone.

## Known issues

None.

## Not covered yet

- The browser test runs in Chromium only, not Safari or Firefox, and uses one short list.
- `runSort` in the harness replaces `requestUserComparison`; `runQueued` goes through the real question queue and `handleOption`, answering open questions in a chosen order. `doComparison` and inference run for real.
