# How it works

As of 2027-01-01.

## Shape

A static site with no build step and no runtime dependencies. GitHub Pages serves `main` as is, so a merge is live within a minute or two. `index.html` loads `interface.js` as an ES module, which imports everything else. The head of `index.html` also has a script tag for every module needed at start and one that imports the song data, so the browser fetches them together, not one import at a time (on a slow phone connection the lists are ready about 0.4 s sooner). A new import needs a line there; `tests/module-preload.test.mjs` fails without it. These are not `modulepreload` links because Safari's engine then showed old copies after a refresh.

| File | Role |
|---|---|
| `index.html`, `styles/` | Page and styles; each screen is one card. Five theme variables set by `interface.js` give the colours, and `color-mix()` mixes card and line colours from them. `--accent-color` (progress bar, link hover) is the button colour when its contrast with `--page-color` is 3 or more, else the text colour; the album name uses a readable form of it (see Text contrast). Titles, song buttons, ranking and Preference History use the serif `--display-font`. The "Sans-serif" switch adds `sans-font` to `<html>`, saved as `fontStyle` in `localStorage` and applied before paint by an inline `<head>` script. It sets the whole page in Inter (`fonts/Inter.woff2`, Latin letters only, SIL Open Font License in `fonts/OFL.txt`); other letters fall back to the system font, and the file loads only when the switch is on |
| `styles/backdrop.css`, `Backdrop.js`, `MeshColors.js` | The moving backdrop: four colour fields (`--mesh-1` to `--mesh-4`) drift under a fixed grain layer (SVG noise, overlay blend). They stay still under `prefers-reduced-motion`; at 600px wide or less, three fields drift slower. CSS spans define the look and paths. `Backdrop.js` draws the same fields on one canvas at 1/8 of the screen size, 15 times a second, and hides the spans (class `backdrop-canvas`), since four screen-sized layers made dropdowns lag (PR 30). On a device that cannot keep up it stops the drift and keeps the picture: after a draw it times the next two frames, and if two thirds of such samples from the last 6 s take over 75 ms it holds still. It waits 3 s after loading or a tab change before counting, and checks about the first 250 samples. The result is kept in localStorage (`backdropStill`, not part of Save Backup) for 1 day, during which visits start still. It follows the theme on `<html>` through a MutationObserver, fading over 0.6 s from the colours on screen (at once when held still for slowness), and holds still from a dropdown press until a choice is made or focus leaves (the dropdowns restyled for mouse screens move focus into their list, so it keeps drifting behind those). If it fails, at start or later, it removes the canvas and the CSS spans take over; the browser test checks both draw the fields in the same place. `MeshColors.js` takes the fields from the button colours and two hue-shifted neighbours, or from a theme's `meshColors` list of 4 hex colours (any other shape is ignored). Each field keeps hue and saturation and moves lighter or darker, whichever is less, until the text reads on it: 4.5 on `--page-color` and 4.7 or more on the fields, raised per theme until every 25, 50 and 75% blend of page and field also reaches 4.5. If no lightness gets there, black or white is used. If a blend, the muted text or the ranking rows still miss their bars (see Text contrast), page and fields are raised in steps of 0.2 until all pass. Written from scratch: Spicy Lyrics, which inspired it, is AGPL |
| `interface.js` | Wires the DOM: list selection, the two choice buttons, the question rows, results, toggles |
| `styles/buttons.css` | Buttons, switches and the two dropdowns. With a mouse, in a browser that supports `appearance: base-select`, the dropdown lists take the list's colours; touch screens and other browsers keep their own picker |
| `SongListFactory.js` | Builds every sortable list (one per album, plus hand-built discography lists) from `artist_data.json` |
| `artist_data.json` | Song names per artist and list, a theme per list (`themes`) and one per artist (`theme`) |
| `sorter/BaseSorter.js` | Shared sorter logic: asking, recording decisions, inferring known answers by transitivity, progress text and `#progressBar` |
| `sorter/MergeInsertionSorter.js` | Ford-Johnson merge-insertion sort, the fewest-comparisons option |
| `sorter/MergeSorter.js` | Plain merge sort, used when the merge-insertion toggle (on by default) is off |
| `sorter/SongSorterFactory.js` | Picks the sorter from the toggle and gives the page one API |
| `sorter/FixMistakes.js` | Fixing mistakes after a sort: the answers behind a pair, the fewest answers to drop, the redo question estimate |
| `GraphUtils.js` | Pair keys for known answers, and transitive closure and reduction for clean exports and imports |
| `scripts/add-list.mjs` | `npm run add`: adds an album or playlist to `artist_data.json` from a Spotify link or a tracklist, and sets themes from Spotify images |
| `scripts/add-server.mjs`, `scripts/add-page.html`, `add-list.bat` | The local add page (`docs/add-page.md`) |
| `scripts/edit-list.mjs` | Reads and changes lists, the album name map and the discography arrays, for the add page |
| `scripts/add-git.mjs` | Commit, list unpushed commits, push to main and check the live site, for the add page |
| `scripts/cover-theme.mjs`, `scripts/jpeg-thumb.mjs` | Turn a cover JPEG into a theme (see Themes), with the repo's own JPEG reader instead of an image dependency |
| `ImportExportManager.js` | Copy and import controls and the import dialog |
| `SavedSort.js` | Keeps one sort per list, in progress or finished, and its past rankings in `localStorage` (see Saved sorts) |
| `Backup.js`, `BackupScreen.js` | Save Backup and Restore Backup (see Backups) |
| `OwnListScreen.js`, `OwnLists.js`, `LinkImport.js`, `SongText.js` | Lists a visitor pastes in (see Your own lists) |
| `relay/spotify-relay.js` | Cloudflare Worker that reads Spotify tracklists for the page (`docs/spotify-relay.md`); not served by the site's code |
| `QuickTimer.js` | The countdown on each question (see Timer) |
| `DecisionText.js` | Reads and writes decisions as text (`1. Song A > Song B`) and picks which imported decisions to add |
| `FaviconManager.js`, `NotificationManager.js` | Favicon colour per theme; toast messages |

`SavedSort.js`, `Backup.js` and `DecisionText.js` have no DOM, so tests run them in Node.

## Adding lists

`npm run add -- "<Spotify album or playlist link>"` (`scripts/add-list.mjs`) adds a list to `artist_data.json`. It reads the tracklist from Spotify's public embed page (`open.spotify.com/embed/...`), so it needs no account or API key. Spotify's Web API is not used: since February 2026 it needs Premium, caps an app at 5 users and hides songs of playlists the user does not own.

- Quote the link: share links can hold `&`, which Windows shells split on.
- Albums take the artist and name from Spotify. An album whose artists Spotify lists with commas needs `--artist`; a credit such as "A & B" is one artist. Playlists need `--artist`. `--file` reads a pasted tracklist and trims track numbers and play times.
- Songs are keyed by name, so repeats (ignoring case) are left out (`tests/artist-data.test.mjs` checks the site's lists). Names are first put in NFC and lose zero-width characters (U+200B to U+200D, U+FEFF), so look-alikes count as repeats. A name with a control character is refused. `--skip` leaves out intros and the like; songs under a minute are listed as candidates.
- An artist without a live `addArtistToRepo` line in `SongListFactory.js` (new, missing or commented out, such as `other`) gets one, with `displayName` when the key cannot spell the name. A list name the key cannot spell goes in the album name map, replacing any entry for that key.
- List keys are shared by all artists. A key another artist uses is refused, as are keys ending in `_discography` (the hand-built lists' ids). Keys may hold letters, numbers, `_`, `&`, `!`, `?`, `.` and `-`. A name of digits only gets a word in front (album "30" is `album_30`, artist "311" is `artist_311`), since JSON objects put number keys first; a key of digits only is refused.
- CRLF files keep their line endings. Relative `--file` and `--html` paths are read from the folder the command was typed in. A `--file` tracklist is read as UTF-8, or UTF-16 when it starts with a byte order mark (Notepad's "Unicode").
- A new list's theme comes from its cover (see Themes); `--replace` replaces it too. `--theme-only` redoes only the theme, with `--key` when the key is not made from the album name. An artist link (`npm run add -- "<artist link>"`) sets the artist's theme from their photo. `--image` reads a saved JPEG instead of fetching.
- New songs must be added to a hand-built discography list by hand; the script says so. The add page can add a whole list to it. A new or replaced list that would put a name twice in the artist's discography is refused, with nothing written.
- Embed pages show at most 100 songs of a playlist. If Spotify changes the page or cuts it off, the script stops with an error; `--file` still works.

The local add page (`add-list.bat`), editing lists, where a list shows, and Commit and Push: `docs/add-page.md`.

## Your own lists

"Your Own List" is the last entry in the Artist picker. Its song lists are the visitor's own, then "New List", which shows a form: an optional link, a name, and one song per line.

- `parsePaste` (`OwnLists.js`) trims track numbers and play times as `npm run add` does (`SongText.js`), leaves out repeats ignoring case, turns ` > ` into ` / `, drops control characters and stops at 500 songs.
- Lists are kept in `localStorage` under `ownLists` with ids `own:<random>`, and join `songListRepo` under the artist "Your Own List", so sorting, saved sorts and results work as for any list. They use the default theme. When storage refuses, the list lasts until the page closes and the page says so.
- Edit keeps the ranking when only the name or song order changes; other song changes clear it, but not the past rankings. Delete asks first and removes those too.
- "Copy Link to This List" puts the name and songs after `#list=` in the address (base64url JSON), which browsers send to no server. Opening it adds the list, or picks the same one already kept, and removes the part after `#`.
- "Get Songs" (`LinkImport.js`) fills the form from a link. Apple Music albums come from `itunes.apple.com/lookup`; Apple playlists cannot be read. Deezer albums and playlists come from `api.deezer.com` as JSONP, since it sends no CORS header, so a script from Deezer runs in the page for that request. Spotify goes through the relay at `SPOTIFY_RELAY`; with that empty, the page says Spotify links are not set up.
- Tests: `tests/own-lists.test.mjs`, `tests/link-import.test.mjs` (the relay included) and the browser test, which stands in for the music services.

## Themes

The ideas and maths behind these rules, with pictures: `docs/background.md`.

Every theme comes from a Spotify image. `npm run add` fetches the embed page's image (the size closest to 300 pixels) from Spotify's image servers, and `scripts/cover-theme.mjs` builds the theme:

1. `jpeg-thumb.mjs` reads each 8x8 block's average colour (the DC coefficient) from baseline and progressive JPEGs, refusing a file that claims over 4096 pixels a side (Spotify covers are 640 at most), has a sampling factor outside 1 to 4, or whose image data ends long before the image does.
2. K-means groups the blocks into up to 6 colours, seeded by brightness so each run gives the same result. Groups closer than 12 (RGB distance) are merged.
3. The page colour is the biggest group. The text is a cover colour with contrast 7 or more on the page; failing that, near-white or near-black tinted with the page, or plain white or black if the tint drops it under 4.5. The button is the group scoring best on colourfulness, share and distance from the page (among groups at least 50 RGB away, if any), moved lighter or darker to contrast 2 with the page. Button text is whichever of text, page, near-white and near-black reads best on it, and the button moves until that reaches 4.5. Hover is the button moved up to 18% away from the button text (lighter under dark text), keeping 4.5. If that drops the button under 2 on the page, it gets a lightness meeting both bars. `meshColors` are the 4 biggest groups that differ from the page and each other by 28 or more, filled from the other groups and then from mixes.
4. The theme is checked against every bar: those above, the backdrop and Text contrast. On a failure, near-white, near-black, white and black text are tried in turn, keeping the first that passes; if none does, the command warns, naming the bar. A colour that is not `#RRGGBB` stops the theme with an error.

`cover` stores the source image (`album/<id>`, `playlist/<id>` or `artist/<id>`): the id in the link typed, or the page's own id when that is valid and there is no link. With no valid id, no theme is written. If the image cannot be fetched or read (a cut-off file, CMYK, arithmetic coding, 12-bit, the faults above), the command says why and runs the embed page's own colour picks through steps 3 and 4. `--image` needs a Spotify link too, so `cover` is always set. `--replace` from a tracklist removes the list's colours. A list without a theme (a pasted tracklist or hand-built discography list) takes the artist's; an artist without one takes Bloodless (`DEFAULT_THEME` in `SongListFactory.js`), also the look before a list is picked. `tests/artist-data.test.mjs` checks that every list has a theme with a `cover`.

## Sorting

- Answers are stored as `chosen > rejected`. Before asking, the sorter checks earlier answers and their chains (a > b and b > c settle a > c), so imports can skip questions. Known answers are a map of direct answers per pair plus, per song, the songs it beat by answer or import; a pair with no direct answer is searched for a chain. Worked-out answers go only in the direct map. The answers are updated as history grows, since rebuilding the transitive closure per worked-out answer made a 259-song import take 14 to 20 s; `tests/import-speed.test.mjs` holds that import and sort under 2 s of CPU.
- `pairKey` and `decisionKey` in `GraphUtils.js` join names with a character no song name can hold; names can hold `|` (`... | The Eras Tour`).
- `calculateWorstCase` and `calculateBestCase` set the starting range of "Comparison #x of a to b"; the list view reads "x of a to b done", where done counts comparisons inferred from imports. `MergeInsertionSorter.calculateWorstCase` matches Ford-Johnson's worst case (OEIS A001768) for 1 to 42 songs. Both give 0 for 0 or 1 songs, and the percent is 0 when there is nothing to ask.
- In merge-insertion, each binary-search insertion first counts as the formulas assume; before each of its questions, and when it ends, that is replaced by the exact range left: a search over s songs takes floor(log2(s + 1)) or ceil(log2(s + 1)) more questions. The range always holds the final count and only narrows.
- A known answer is cached per pair as "the first song of the pair's key won", so either order gets the same answer (`tests/known-preference.test.mjs`).
- There are no ties.
- Every question not waiting on another answer is open at once. Merge sort runs all merges together, each passing songs on as it places them, so the next round can start early. Ford-Johnson asks each pairing, deeper rounds included, as soon as both songs are known; its insertions stay one at a time, since each answer picks the next question. The questions asked do not depend on answer order (`tests/open-questions.test.mjs`).
- The list view (default) shows up to 10 open questions as rows and how many wait. The next waiting question takes an answered row's place, so rows under the pointer do not move; others join the bottom. A row new in its place, or moved up because nothing filled a gap, is faded and ignores taps for 0.4 s after its last move (`FRESH_ROW_MS`, class `fresh`), so a second tap cannot answer an unread question. Keyboard answers are not held back. Focus mode (a switch, off by default) shows the oldest open question as two big buttons. In code the list view is `state.listView`, the opposite of the switch (`focusModeToggle`). The sorting screen has its own Focus mode and Sans-serif switches (`sortFocusModeToggle`, `sortSansFontToggle`), kept in step with the first screen's. Switching focus mode mid-sort calls `SongSorterFactory.setShowAll`, which redraws the open questions the new way; queue, answers and progress stay as they were. Rows drawn by the switch all get the `fresh` wait, since they land where the pointer may be. Open questions live in `compareQueue` with an id. `handleOption(selectedLeft, id)` answers one; an import answers every open question it settles. Big buttons and rows answer the id of the question shown (`answerShown`), so a second click before the next is drawn does nothing.

## Timer

An optional limit of 10 seconds, 30 seconds or 1 minute per question, off by default and not kept over visits. When it runs out, one of the two songs is picked at random (`SongSorterFactory.pickAtRandom`).

- One clock cannot cover a list of questions, so the timer turns focus mode on, and turning focus mode off turns it off.
- The time stands still while the tab is hidden, while the import box is open, and after Pause. After 3 random picks in a row (`STREAK_LIMIT`) the question is hidden until Continue, so a sort left alone is not filled in at random.
- For 0.4 s after a random pick the two buttons ignore presses, so a late press does not answer an unread question.
- A redo has no timer.
- A random pick is an ordinary answer with `random: true` on its history entry. A save of a sort in progress lists those pairs in `random`; a finished record keeps the flag in `log`. Answering the question by hand after an undo removes it.
- The Preference History tags these answers "random". "Tick All Random" ticks the ones not yet dropped, and a redo asks them again.
- `QuickTimer.js` has no DOM, so `tests/quick-timer.test.mjs` runs it with a stand-in clock, and the browser test fakes the page's clock.

## Undo

Undo, beside "Finish Later", takes back the person's last answer; each press takes back one more, also after a resume.

- `SongSorterFactory.undoLast` starts the same sorter again on the same song order with every other answer and import, as a resume does, and puts the undone question first in the queue (`firstKey`). On the 263-song list with 1,450 answers it takes about 40 ms at 4 times slower CPU.
- `sortState.answers` keeps the answers in the order given, and saves store them in that order. The history cannot say which came last: a resume gives answers again in question order.
- Imports stay. If a later import implies the undone answer, the question does not come back.
- In a redo, Undo takes back only the redo's own answers. Once the ranking shows, mistakes are fixed as below.
- `tests/undo.test.mjs` runs both sorters with wrong answers undone at once: the other answers must stay, the question must come first, and the ranking and worst case must hold.

## The Back button

The sorting and results screens sit on one history entry (`{away: true}`) above the list screen, so the browser's Back returns to the list, as "Finish Later" and "Rank Another List" do (`matchHistory` and `onPopState` in `interface.js`). Leaving by a button takes the entry off again, and a Forward press is stepped back. Back asks first when it would lose something: a redo part-way, or answers or a ranking that could not be saved.

## Fixing mistakes after a sort

On the results page a person can drop answers and sort again, any number of times (`sorter/FixMistakes.js`; page side in the `fix` section of `interface.js` and `styles/fix-mistakes.css`).

- Tapping a ranked song, then one above it, opens a panel, "Why Y is above X", with the shortest run of the person's answers that puts Y over X (`answerChain`), each with a Wrong tick. If other answers also do, the panel says ticking these may not move it.
- "Pick again": picking X drops the fewest answers that put Y over X (a minimum cut by max flow, `fewestToDrop`), records X > Y, and sorts again. Picking Y closes the panel.
- The Preference History starts closed and shows 50 answers a page (`HISTORY_PAGE`), since a 263-song sort made the page about 160 phone screens tall. After a redo it is on the page of the first new answer. Ticks hold across pages.
- The Preference History table has a Wrong column. Any tick shows the redo bar: the tick count and about how many questions a redo asks.
- A redo starts the same sorter on the same song order (`BaseSorter.startRedo`) and gives back every answer not dropped, so it asks only what they no longer settle. New answers are numbered after the last one. Dropped answers are never flipped, since that can contradict the rest.
- The estimate (`countRedoQuestions`) runs the redo on spare sorters against a few likely rankings: the current one; per dropped answer (up to 4), one with the loser just above the winner and one with the winner just below the loser; and one with every dropped answer's loser above its winner. It reads "about a to b" and is not a bound.
- After a redo the page counts answers dropped and added and songs moved (each with an arrow and place count). Dropped answers stay crossed out in the table and leave the copied history. The latest round's new answers have a bar at the left edge (shading put text under 4.5 in 4 themes). Copy Ranking reads only the song names.
- During a redo the progress line reads "Redo: question n" (list view: "Redo: n answered"), counting only the redo's questions to match the history. "Inferred N comparisons" toasts show only after an import made during the redo, not for kept answers. Imported answers are called "an imported answer" in the panel and redo text.
- A redo is not saved part-way: the stop button is hidden and the sorting screen says "Fixes are saved when you finish." The earlier ranking stays stored until then, and the finished redo replaces it (see Saved sorts). When nothing can be saved, the screen says the fixes aren't saved.
- `tests/fix-mistakes.test.mjs` runs both sorters on 2 to 30 songs, 6 orders each, about 15% answers wrong. Redoing without them must give the true order, ask only open questions and keep old numbers, and the estimate must be exact when answered from the true order; a picked pair must end the right way round with kept answers holding; `fewestToDrop` must match a brute-force smallest set. The browser test runs both ways in at phone and desktop width.

## Import and export

- Export writes one line per decision, winner first: `1. Song A > Song B`. "Clean preferences" writes only decisions the others do not imply, from the top of the ranking down.
- Import reads lines of that shape and skips the rest. A name matches the list exactly first, then trimmed, then ignoring case when only one song fits, so songs that differ only by case stay apart. Quotes around a name are dropped unless the quoted name is a song (`"Slut!"`).
- A name can hold ` > `, so each ` > ` of a line is tried, first as export writes it (one space after the number, names untrimmed), then with any spacing. The first split with a song of the list on both sides wins, else the first ` > `. A line that fits two ways (songs `A`, `A > B`, `B > C`, `C`; line `A > B > C`) is read at the first split.
- A decision is left out when the sort already holds it, when it names a song outside the list, or when it contradicts earlier answers or lines (it would close a loop). With "clean preferences", implied decisions are left out too, and two lines through a song outside the list can join into one decision between songs inside it. The message after an import counts each reason, and with "clean preferences" opens with the decisions added and lines read. A line naming a song outside the list counts as that even if it would also close a loop (`zz > zz`). A line that contradicts the sort's answers counts as a contradiction, not as implied.
- `tests/decision-text.test.mjs` round-trips every song name on the site and names that hold ` > `, differ only by case, or start or end with a space; an exported finished sort of each list up to 31 songs must answer every question of a new sort. `tests/artist-data.test.mjs` keeps the lists free of names that differ only by case or start or end with a space.

## Text contrast

- Notes, counts, hints and the "or" between songs use `--muted-text-color` (`mutedTextColor` in `MeshColors.js`), not opacity. It starts at 75% text over the card and moves toward the text colour until it reaches 4.6 on every card colour the theme can show (`cardColours`: the 82% card over the page, each backdrop field and an even blend of any two). If even the text colour falls short, its lightness moves away from the cards; if no lightness works, the backdrop is raised (the `MeshColors.js` row of Shape).
- Ranking rows and the decision table sit on `--tile-color` (`tileColor`): 12% white under dark text or 12% black under light, keeping 4.5 or more (a tint toward the text put 10 of 40 lists under 4.5).
- `:root` in `styles/main.css` holds Bloodless's values for the first paint. `tests/mesh-colors.test.mjs` checks every theme against these bars and that the CSS default matches Bloodless.
- The album name (`.list-name`) uses `--accent-text-color` (`accentTextColor` in `MeshColors.js`): the accent mixed toward the text colour, as little as it takes, to 4.5 on every card colour. Failing that, it is the text colour pushed lighter or darker until it does (Taylor Swift's Red: the text colour is 4.47 on one card). The progress bar keeps `--accent-color`, held to 3.

## Keyboard and screen readers

- Every control, the copy and import links included, is a real `<button>`, `<select>` or checkbox with a keyboard focus ring.
- A keyboard answer keeps focus for the next question (the same big button, or the row taking the answered row's place). A click or tap drops focus so the button does not stay highlighted; `event.detail` tells them apart.
- Toggles are 44 by 24 px; copy and import buttons are 44 px tall. Each "?" is a 28 px button outside its toggle's `<label>`, so it does not flip the toggle. Its hint (`.help-text`, `setupHelpHints` in `interface.js`) opens under the row: a tap or click toggles it, keyboard focus opens it, and leaving focus (unless a click opened it) or Escape closes it.
- The import box is a `role="dialog"`: Tab stays inside, and Escape closes it and returns focus to "Import Preferences".
- The "source" link sits under the card at the end of the page, with a tap area of about 60 by 37 px; fixed to the screen, it covered buttons at phone widths.
- At 200% text size on a phone, switch labels wrap to their own line (`min-width` on `.slider-label`). Long song names in the ranking may break inside a word. Answer numbers in the Preference History stay on one line.

## Saved sorts

Each list has at most one save, besides its past rankings, under `savedSort:<list id>` in `localStorage`: a sort in progress or a finished one. A sort in progress is saved after each answer and import. Its save holds the starting order, the sorter, imports, the person's answers, the percent shown and the time of the last answer or import (replays on resume do not move it). Worked-out answers are not saved; a resumed sort works them out again.

- A list with a sort in progress shows "Sort in progress" with Resume and Start Over in place of Start.
- Resume starts the same sorter on the saved order, adds the imports, then replays each saved answer as its question comes up (`replay` in `BaseSorter.doComparison`, checked before inference). The shuffle and Ford-Johnson switches do not apply to a resumed sort, and the box says so; focus mode does. "Inferred N comparisons" toasts stay hidden until the person's first answer or import (`tests/known-preference.test.mjs`). The box counts imported decisions apart from the person's answers.
- "Finish Later" saves at once and returns to the selection screen. Start Over deletes the save.
- When a sort finishes, a finished record replaces the save: `finished: true`, the song order, the sorter, the ranking, every answer of the history (number, both songs, type, time taken, and the `dropped`, `isNew` and `random` marks), the finish time (`savedAt`) and the run's `runId`. A finished redo writes it again with a new finish time. The move arrows and the "Fixed" line are not kept.
- A list with a finished record shows "Ranking finished" with the answer count, the finish time and the top 3 (top 2 for 2 songs), and See Ranking and Rank Again in place of Start. See Ranking opens the results screen with no questions: `SongSorterFactory.restoreSorter` rebuilds the sorter from the song order and the answers not dropped, so copying and fixing work as after the sort. Rank Again moves the record to the past rankings and starts a new sort.
- On load the page opens on the list saved most recently, in progress or finished.
- The results screen says "Saved in this browser. Safe to close the tab.", or "Can't save in this browser. Refreshing loses this ranking." when the write failed or storage is blocked. If it fails, what was stored before stays: the sort in progress, or for a redo the earlier ranking.
- A save is deleted when it no longer fits its list (a song added, removed or renamed), cannot be read, has a format version other than 1 or a time that is not a valid date, or mixes the fields of the two kinds. A sort in progress is also deleted for a percent outside 0 to 100, and a finished one for a ranking that does not hold each song once or an answer that is not well formed.
- When storage is blocked (nothing is saved) or a save fails part-way (storage full), the stop button is hidden and the sorting screen says refreshing will lose the answers; if the "Finish Later" save fails, the page stays on the sorting screen. The next save that works switches it back.

- Each start or resume gets a random `runId`, kept in the save, so two tabs on one list do not overwrite each other. A run saving part-way writes only over no save, its own, or a sort in progress with fewer answers (decisions plus imports), never over another run's finished record. Finishing always writes. A run that is behind shows "Another tab saved this list too. Answers here aren't saved." and hides "Finish Later" until it holds more answers. Resuming claims the save under the new id at once. A `storage` event updates the note, the box on the list screen and the results screen's note as soon as another tab saves or clears. Start Over deletes any save in progress. A tab still sorting after another finished keeps the note until it finishes; then its ranking becomes the list's own and the other tab's a past one. With no room to set that one aside, it stays and the new one is not saved.

### Past rankings

- Each is a finished record under `pastRanking:<list id>:<run id>`, listed on the list screen newest first with its finish time and top 3: five, then "Show All". If storage has no room to move a ranking there, Rank Again says so and does nothing.
- They are checked against their own song order, not the list's, so they stay when songs are added to a list.
- Tapping one opens it on the results screen with its finish time and "Delete This Ranking", which asks first. A redo there changes that ranking alone and keeps its finish time.
- "Compare with" shows when the list has another finished ranking. Each song then shows its place there: "was 3" for an earlier ranking, "later 3" when a past ranking is compared with a newer one, "same", or "not in it". Its arrow points up when the song stands higher in the newer of the two. The choice is not saved.
- `tests/past-rankings.test.mjs` covers the storage; the browser test the screens.

## Backups

"Save Backup", at the bottom of the list screen, downloads `song-sorter-backup-YYYY-MM-DD.json`: your own lists, every save (in progress or finished) and every past ranking. The font choice is not in it. "Restore Backup" reads such a file, shows what it holds and, once confirmed, adds it to what the browser has. Both are hidden when storage is blocked.

- Two finished rankings of a list: the newer one (`savedAt`) is the list's, the older becomes a past ranking.
- A sort in progress in the browser stays, unless the file's is the same sort (order and sorter) with every one of its answers and more.
- A finished ranking and a sort in progress: a sort here stays and the file's ranking becomes a past one. A file's sort takes the place of a ranking here, which becomes a past one, only when the sort is newer; an older one is left out.
- A finished ranking made before the site's list changed becomes a past ranking; a sort in progress from then is left out.
- One of your own lists with the same id but other songs arrives as a second list, "name (2)", with the file's rankings. A list with the same name and songs under another id is taken as the same list.
- Restoring the same file again changes nothing. If storage has no room for all of it, nothing is written.
- Records that do not hold together are skipped, as are files without `app: "samia-song-sorter"` and `v: 1`.
- Tests: `tests/backup.test.mjs` and the browser test.

## When the page cannot load

A plain script in `index.html` shows "The song lists didn't load..." and hides Start when `interface.js` or anything it imports fails, or when the page has loaded without `window.appStarted` (set at the end of `initializeApp`). A `noscript` line covers JavaScript turned off. If only `ImportExportManager.js` fails, nothing is shown.

## Tests

`npm run check` runs syntax and JSON checks, the docs lint, `tests/*.test.mjs`, then the page in a browser (below). `tests/sorter-harness.mjs` runs the real sorters in Node (stubbing `document` and `requestAnimationFrame`), answering from a hidden true order. The sorter tests check, for 0 to 42 songs and 15 seeded orders each, that the ranking is exact and the questions never exceed the worst case. `tests/progress-bar.test.mjs` checks that bar and progress text show the same percent. `tests/progress-estimates.test.mjs` runs both sorters on 1 to 60 songs, 12 seeded orders each: the range must hold the real count at every question, never widen, and end with best case, worst case and questions asked equal. `tests/graph-utils.test.mjs` checks closure, reduction and ordering in `GraphUtils.js`, including that decisions with the same winner are listed top down. `tests/artist-data.test.mjs` also checks that each artist's albums are offered newest first (the reverse of `artist_data.json` order), with a discography list last. `tests/switch-view.test.mjs` switches focus mode on and off mid-sort with both sorters: the open questions, their ids and the ranking must stay the same, and a stopped sort ignores the switch.

`tests/resume-sort.test.mjs` stops each sorter part-way (2 to 34 songs, 3 orders, 3 stopping points), saves and reloads through `SavedSort.js`, and resumes. The ranking must be exact, no question asked twice and the total equal to an unbroken sort's; imports must survive, 150 songs must resume in under a second, a save must keep the time of the last answer, and saves that no longer fit their list or hold a bad time or percent must be dropped.

`tests/finished-sort.test.mjs` stores finished sorts of both sorters and loads them back, restores the sorter and checks that a redo asks the same questions and gives the same ranking as one from the original, that damaged or mixed records are dropped, and that only finishing writes over another run's finished record.

### The page in a browser

`tests/browser/page.browser.mjs` serves the repo on a local port and drives it through Playwright (Chromium unless `PAGE_BROWSER` says `firefox` or `webkit`, Safari's engine), using only the page's own buttons and keys:

- a full sort by clicks at 390 and 1280 px wide, list view and focus mode, both sorters: exact ranking, progress bar matching the percent, no sideways scroll, no console errors;
- copy history and ranking, then an import that answers every question of a new sort, with only imported decisions in the history;
- focus mode: two clicks in one frame answer one question;
- focus mode and sans-serif switched mid-sort at phone and desktop width: the view changes, the count carries on, rows shown by the switch wait before taking taps, and the ranking is exact;
- sans-serif on: titles and song buttons use Inter from `fonts/`;
- storage filling part-way: the cannot-save note shows, then clears;
- the timer on a faked clock at phone and desktop width: Pause and the import box hold it, it stops after three random picks, the picks can be ticked, and a redo has no timer;
- keyboard only: answers keep the focus, Tab reaches the copy and import buttons, the dialog holds Tab and Escape returns the focus;
- a reload part-way, Resume (Start hidden) and the right final ranking;
- a reload after finishing: See Ranking gives the same ranking and history, a fix made there survives a second reload with its dropped answers, and Rank Again clears it, at phone and desktop width;
- storage full at finish, and a tab behind a finished ranking;
- a `?list=` link opens on that list;
- a refused or missing clipboard, two tabs on one list, scripts or data that do not load, JavaScript off, the tab icon, move arrows after a fix, and a still backdrop under reduced motion or slow frames;
- the local add page at phone and desktop width on a copy of the repo: every site theme reads on it (contrast 4.5), a bad link shows its error, then Look Up, unticking, Add and "Open in Sorter" show the new list.

`npm run check` runs these tests in 4 parts side by side (`PAGE_TEST_PART`); `npm run test:page` runs them in one. `.github/workflows/check.yml` runs the check on pull requests and on every push to `main`.

Playwright (pinned in `package.json`) is the only development dependency. CI installs it with `npm ci` and `npx playwright install --with-deps <browser>`, and runs the whole check three times, all on Linux: `check (chromium)`, `check (webkit)` and `check (firefox)`. The job `check` passes only when all three do. In WebKit, widths of 390 px and less also act as a phone (touch, mobile viewport). Engine differences the test allows for: Safari on a Mac tabs to buttons only with Option+Tab; Playwright's Firefox lets `index.html` load from disk; only browsers with `base-select` get the restyled dropdowns. Without Playwright or the browser, `npm run check` prints `skip` for this step and names what is missing; in CI that fails. The check also looks for Playwright on `NODE_PATH` and beside Node, where a cloud session has it. The test sorts the first list of 8 to 14 songs, so it names no list.

## Known issues

None.

## Not covered yet

- The browser test uses one short list for most cases. Its WebKit is not Safari on an iPhone, and the Mac build of WebKit is not run.
- `runSort` in the harness replaces `requestUserComparison`; `runQueued` goes through the real question queue and `handleOption`, answering open questions in a chosen order. `doComparison` and inference run for real.
