import {songListRepo, DEFAULT_THEME} from './SongListFactory.js';
import {createOwnListScreen, NEW_LIST, OWN_ARTIST} from './OwnListScreen.js';
import {setupBackup} from './BackupScreen.js';
import {songSorterFactory} from './sorter/SongSorterFactory.js';
import notificationManager from './NotificationManager.js';
import {faviconManager} from './FaviconManager.js';
import {accentTextColor, contrastRatio, meshColors, mutedTextColor, pageColor, tileColor, TILE_TINT} from './MeshColors.js';
import {
  archiveFinished, canSave, claimSort, clearOwnSort, clearPast, clearSort, isAheadElsewhere, isPastStored, isStored,
  latestSavedListId, loadPast, loadSort, readFinished, saveFinished, savePast, saveSort
} from './SavedSort.js';
import {QuickTimer} from './QuickTimer.js';
import {answerChain, answerModels, fewestToDrop, movedSongs} from './sorter/FixMistakes.js';

// Elements by id, looked up once
const DOM = (() => {
  const elements = {
    appTitle: "appTitle",
    artistSelector: "artistSelector",
    // Selection interface
    selectionInterface: "selectionInterface",
    listSelector: "listSelector",
    songCount: "songCount",
    startButton: "startButton",
    shuffleToggle: "shuffleToggle",
    mergeTypeToggle: "mergeTypeToggle",
    focusModeToggle: "focusModeToggle",
    sansFontToggle: "sansFontToggle",
    resumeBox: "resumeBox",
    resumeTitle: "resumeTitle",
    resumeDetail: "resumeDetail",
    resumeButton: "resumeButton",
    startOverButton: "startOverButton",
    pastBox: "pastBox",
    pastList: "pastList",
    pastMore: "pastMore",

    // Sorting interface
    sortingInterface: "sortingInterface",
    progress: "progress",
    comparison: "comparison",
    btnA: "btnA",
    btnB: "btnB",
    choices: "choices",
    batchNote: "batchNote",
    pairList: "pairList",
    saveNote: "saveNote",
    undoButton: "undoButton",
    leaveButton: "leaveButton",
    copyDecisionsButton: "copyDecisionsButton",
    importDecisionsButton: "importDecisionsButton",
    sortFocusModeToggle: "sortFocusModeToggle",
    sortSansFontToggle: "sortSansFontToggle",
    timerToggle: "timerToggle",
    timerSeconds: "timerSeconds",
    sortTimerToggle: "sortTimerToggle",
    sortTimerSeconds: "sortTimerSeconds",
    timerRow: "timerRow",
    timerBar: "timerBar",
    timerLeft: "timerLeft",
    timerPause: "timerPause",
    timerStopped: "timerStopped",
    timerContinue: "timerContinue",
    randomRow: "randomRow",
    randomCount: "randomCount",
    tickRandom: "tickRandom",
    cleanPrefsToggle: "cleanPrefsToggle",

    // Results interface
    resultsInterface: "resultsInterface",
    resultList: "resultList",
    decisionHistoryBody: "decisionHistoryBody",
    copyButton: "copyButton",
    copyHistoryButton: "copyHistoryButton",
    copyStatus: "copyStatus",
    resultsSaveNote: "resultsSaveNote",
    resultsCleanPrefsToggle: "resultsCleanPrefsToggle",
    restartButton: "restartButton",
    pastDate: "pastDate",
    compareRow: "compareRow",
    compareSelect: "compareSelect",
    deletePast: "deletePast",
    historyCount: "historyCount",
    historyPager: "historyPager",
    historyPrevious: "historyPrevious",
    historyNext: "historyNext",
    historyRange: "historyRange",
    fixNote: "fixNote",
    moveBanner: "moveBanner",
    moveBannerText: "moveBannerText",
    redoBar: "redoBar",
    redoCount: "redoCount",
    redoCost: "redoCost",

    // Import modal
    importModal: "importModal",
    importTextarea: "importTextarea",
    closeModal: "closeModal",
    cancelImport: "cancelImport",
    confirmImport: "confirmImport"
  };

  const dom = {};
  for (const [key, id] of Object.entries(elements)) {
    dom[key] = document.getElementById(id);
  }

  return dom;
})();

const state = (() => {
  const stateData = {
    currentSongList: null,
    currentArtist: null,
    shouldShuffle: false,
    shouldMergeInsert: false,
    // Several open questions as rows; focus mode (the toggle) shows one at a time
    listView: true,
    useCleanPrefs: false,
    themeCache: {},
    currentThemeId: null,
    resizeTimer: null,
    refocusRow: null
  };

  const uiUpdaters = {
    listView: (value) => {
      DOM.focusModeToggle.checked = !value;
      DOM.sortFocusModeToggle.checked = !value;
      // The timer needs one question at a time
      if (value && timer.seconds > 0) setTimer(false);
      // Switched in the middle of a sort: show the open questions the new way
      if (!DOM.sortingInterface.hidden) showQuestionView();
    },
    useCleanPrefs: (value) => {
      DOM.cleanPrefsToggle.checked = value;
      DOM.resultsCleanPrefsToggle.checked = value;
    },
    currentSongList: () => {
      applySongCount();
      applyTheme();
      updateResumeBox();
      ownLists.render();
    },
    currentArtist: (artist) => {
      if (artist) {
        populateSongListSelectorByArtist(artist);
      }
    }
  };

  return new Proxy(stateData, {
    set(target, prop, value) {
      if (target[prop] !== value) {
        target[prop] = value;
        uiUpdaters[prop]?.(value);
      }
      return true;
    }
  });
})();

// Accent for the album name and progress bar: the button colour if it stands
// out from the page (ratio 3 or more), otherwise the text colour.
function pickAccent(buttonColor, backgroundColor, textColor) {
  try {
    return contrastRatio(buttonColor, backgroundColor) >= 3 ? buttonColor : textColor;
  } catch (e) {
    return buttonColor;
  }
}

// Sets the list's colours as CSS variables, worked out once per list
function applyTheme() {
  let songListId = state.currentSongList?.id;
  if (state.currentThemeId === songListId) return;
  if (!songListId) songListId = "bloodless";

  state.currentThemeId = songListId;

  if (!state.themeCache[songListId]) {
    const theme = state.currentSongList?.theme ?? DEFAULT_THEME;
    const {backgroundColor, textColor, buttonColor, buttonHoverColor, buttonTextColor} = theme;
    state.themeCache[songListId] = {
      '--background-color': backgroundColor,
      '--text-color': textColor,
      '--button-color': buttonColor,
      '--button-hover-color': buttonHoverColor,
      '--button-text-color': buttonTextColor,
    };
    let page = backgroundColor;
    try {
      meshColors(theme).forEach((c, i) => {
        state.themeCache[songListId][`--mesh-${i + 1}`] = c;
      });
      page = pageColor(theme);
    } catch (e) {
      // Bad theme data: use the plain theme fields so the last album's colours do not stay
      ['--button-color', '--button-hover-color', '--button-color', '--button-hover-color'].forEach((v, i) => {
        state.themeCache[songListId][`--mesh-${i + 1}`] = `var(${v})`;
      });
    }
    state.themeCache[songListId]['--page-color'] = page;
    try {
      state.themeCache[songListId]['--muted-text-color'] = mutedTextColor(theme);
      state.themeCache[songListId]['--tile-color'] =
        `color-mix(in srgb, ${tileColor(theme)} ${TILE_TINT * 100}%, transparent)`;
    } catch (e) {
      state.themeCache[songListId]['--muted-text-color'] = textColor;
      state.themeCache[songListId]['--tile-color'] = 'var(--line-color)';
    }
    const accent = pickAccent(buttonColor, page, textColor);
    state.themeCache[songListId]['--accent-color'] = accent;
    try {
      state.themeCache[songListId]['--accent-text-color'] = accentTextColor(theme, accent);
    } catch (e) {
      state.themeCache[songListId]['--accent-text-color'] = textColor;
    }
  }

  const root = document.documentElement.style;
  for (const [prop, val] of Object.entries(state.themeCache[songListId])) {
    root.setProperty(prop, val);
  }
  faviconManager.setFavicon(state.themeCache[songListId]['--background-color'], state.themeCache[songListId]['--button-color']);
}

// Font choice: serif titles and song names by default, sans-serif on request.
// The saved choice is applied by a small script in index.html before paint.
function setSansFont(useSans) {
  document.documentElement.classList.toggle('sans-font', useSans);
  DOM.sansFontToggle.checked = useSans;
  DOM.sortSansFontToggle.checked = useSans;
  try {
    localStorage.setItem('fontStyle', useSans ? 'sans' : 'serif');
  } catch (e) {
    // Storage can be blocked; the choice then lasts until the page closes
  }
}

function applySongCount() {
  if (state.currentSongList) {
    DOM.songCount.textContent = `${state.currentSongList.songCount} songs`;
  } else {
    DOM.songCount.textContent = '';
  }
}

function updateListName(name) {
  document.querySelectorAll('.list-name').forEach(el => {
    el.textContent = name;
  });
}

function updateTitles(interfaceType) {
  const defaultTitle = "Yet Another Song Sorter";

  if (interfaceType === "selection") {
    document.title = defaultTitle;
    DOM.appTitle.textContent = defaultTitle;
  } else if ((interfaceType === "sorting" || interfaceType === "results") && state.currentArtist) {
    const artistTitle = state.currentArtist === OWN_ARTIST ? defaultTitle : `${state.currentArtist} Song Sorter`;
    document.title = artistTitle;
    DOM.appTitle.textContent = artistTitle;
    updateListName(state.currentSongList.name);
  }
}

function populateArtistListSelector() {
  const fragment = document.createDocumentFragment();
  // Your own lists come last, after every artist
  const artists = songListRepo.getAllArtists().filter(a => a !== OWN_ARTIST);
  for (const artist of [...artists, OWN_ARTIST]) {
    const option = document.createElement("option");
    option.value = artist;
    option.textContent = artist;
    fragment.appendChild(option);
  }
  DOM.artistSelector.appendChild(fragment);
}

function populateSongListSelectorByArtist(artist) {
  DOM.listSelector.innerHTML = '';

  const fragment = document.createDocumentFragment();

  if (artist === OWN_ARTIST) {
    ownLists.fillOptions(DOM.listSelector);
    state.currentSongList = null;
    return;
  }

  for (const list of songListRepo.getListsByArtist(artist)) {
    const option = document.createElement("option");
    option.value = list.id;
    option.textContent = list.name;
    fragment.appendChild(option);
  }

  DOM.listSelector.appendChild(fragment);

  state.currentSongList = null;
}

// Each "?" button shows its hint under the row. A tap or click toggles it.
// Keyboard focus opens it and leaving closes it, unless a click opened it.
// Escape closes it.
function setupHelpHints() {
  for (const button of document.querySelectorAll('.help-button')) {
    const hint = document.getElementById(button.getAttribute('aria-controls'));
    const show = (open) => {
      hint.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    };
    let pinned = false;
    button.addEventListener('click', () => {
      pinned = hint.hidden;
      show(hint.hidden);
    });
    button.addEventListener('focus', () => {
      if (button.matches(':focus-visible')) show(true);
    });
    button.addEventListener('blur', () => {
      if (!pinned) show(false);
    });
    button.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !hint.hidden) {
        pinned = false;
        show(false);
        e.stopPropagation();
      }
    });
  }
}

// The optional countdown on each question (QuickTimer.js). One clock cannot
// cover a list of questions, so it goes with focus mode. A redo is untimed.
// After a random pick the big buttons ignore presses for FRESH_ROW_MS, so a
// late press does not answer an unread question.
let guardUntil = 0;
let guardTimer = null;

const timer = new QuickTimer({
  onExpire: (id) => {
    guardUntil = performance.now() + FRESH_ROW_MS;
    clearTimeout(guardTimer);
    DOM.choices.classList.add('fresh');
    guardTimer = setTimeout(() => DOM.choices.classList.remove('fresh'), FRESH_ROW_MS);
    const focused = DOM.choices.contains(document.activeElement) || DOM.timerRow.contains(document.activeElement);
    songSorterFactory.pickAtRandom(id);
    // The buttons are now hidden: the keyboard carries on from Continue
    if (focused && timer.holds.has('stopped')) DOM.timerContinue.focus();
  },
  onChange: drawTimer
});

function drawTimer() {
  const on = timer.seconds > 0 && !state.listView && !timer.holds.has('redo');
  const stopped = on && timer.holds.has('stopped');
  DOM.choices.hidden = state.listView || stopped;
  DOM.timerStopped.hidden = !stopped;
  DOM.timerRow.hidden = !on || stopped;
  if (!on) return;
  DOM.timerBar.value = timer.left / (timer.seconds * 10);
  DOM.timerLeft.textContent = `${Math.ceil(timer.left / 1000)} s`;
  DOM.timerPause.textContent = timer.holds.has('paused') ? 'Resume' : 'Pause';
}

// Both screens' switches and times, kept in step
function setTimer(on, seconds = DOM.timerSeconds.value) {
  DOM.timerToggle.checked = DOM.sortTimerToggle.checked = on;
  DOM.timerSeconds.value = DOM.sortTimerSeconds.value = seconds;
  DOM.timerSeconds.hidden = DOM.sortTimerSeconds.hidden = !on;
  timer.setSeconds(on ? Number(seconds) : 0);
  if (on) state.listView = false;
}

function continueTimer(e) {
  timer.answered();
  // The question that waited behind the note gets the whole time
  songSorterFactory.setShowAll(false);
  if (e.detail === 0) DOM.btnA.focus();
}

function answerBig(selectedLeft, e) {
  if (performance.now() < guardUntil) return;
  timer.answered();
  songSorterFactory.answerShown(selectedLeft);
  // A tap or click drops focus; a keyboard press keeps it for the next question
  if (e.detail !== 0) (selectedLeft ? DOM.btnA : DOM.btnB).blur();
}

// Saving a sort, in progress or finished (SavedSort.js), so it survives a
// refresh or a closed tab. If storage is blocked, nothing is saved and the
// sorting screen says so.
const storage = (() => {
  try {
    return window.localStorage;
  } catch (e) {
    return null;
  }
})();
const savingWorks = storage !== null && canSave(storage);
// `runId` marks this run's saves, so two tabs on one list can be told apart
const saving = {listId: null, runId: null, timer: null};
const newRunId = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

// Many answers can land at once (several open questions, or a resume giving
// its saved answers again), so save once after them
function scheduleSave() {
  if (!savingWorks || saving.timer !== null) return;
  saving.timer = setTimeout(saveNow, 0);
}

// Returns false when the save failed (storage full or blocked mid-sort) or
// another tab's save is ahead
function saveNow() {
  clearTimeout(saving.timer);
  saving.timer = null;
  if (!savingWorks || saving.listId === null) return true;
  const snapshot = songSorterFactory.getSnapshot();
  if (!snapshot) return true;
  if (snapshot.decisions.length + snapshot.imports.length === 0) {
    clearOwnSort(storage, saving.listId, saving.runId);
    return true;
  }
  // Saving old songs over a changed list would have the two tabs undo each
  // other without end
  if (!ownLists.stillHolds(saving.listId, snapshot.order)) {
    showSaveState(false, false, true);
    return false;
  }
  const record = {...snapshot, runId: saving.runId};
  const saved = saveSort(storage, saving.listId, record);
  showSaveState(saved, !saved && isAheadElsewhere(storage, saving.listId, record));
  return saved;
}

// "Finish Later" is offered only when answers are being saved
function showSaveState(works, aheadElsewhere = false, listChanged = false) {
  DOM.saveNote.textContent = listChanged
    ? "This list was changed or deleted in another tab. Answers here aren't saved."
    : works
    ? 'Saved in this browser. Safe to close the tab.'
    : aheadElsewhere
    ? "Another tab saved this list too. Answers here aren't saved."
    : "Can't save in this browser. Refreshing loses your answers.";
  DOM.leaveButton.hidden = !works;
}

function cancelScheduledSave() {
  clearTimeout(saving.timer);
  saving.timer = null;
}

// Start Over: the old save goes, whichever run wrote it
function forgetSave(listId) {
  cancelScheduledSave();
  if (savingWorks) clearSort(storage, listId);
}

// Pick a list by artist and id; NEW_LIST is the empty paste form
function selectList(artist, listId) {
  DOM.artistSelector.value = artist;
  // Filled again each time: your own lists come and go
  state.currentArtist = artist;
  populateSongListSelectorByArtist(artist);
  DOM.listSelector.value = listId;
  state.currentSongList = listId === NEW_LIST ? null : songListRepo.getList(listId);
  refreshList();
}

// Draw the list screen for what is picked now
function refreshList() {
  applySongCount();
  updateResumeBox();
  ownLists.render();
}

const timeParts = {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'};
const savedTimeFormat = new Intl.DateTimeFormat(undefined, timeParts);
const savedYearFormat = new Intl.DateTimeFormat(undefined, {year: 'numeric', ...timeParts});

// The year only when it is not this one
function savedTime(time) {
  const thisYear = new Date(time).getFullYear() === new Date().getFullYear();
  return (thisYear ? savedTimeFormat : savedYearFormat).format(time);
}

const topSongs = (saved) => `Top ${Math.min(3, saved.ranking.length)}: ${saved.ranking.slice(0, 3).join(', ')}`;

// The resume box replaces Start when the chosen list has a saved sort. It
// offers to resume a sort in progress, or to show a finished ranking again.
function updateResumeBox() {
  const list = state.currentSongList;
  const saved = savingWorks && list ? loadSort(storage, list) : null;
  DOM.resumeBox.hidden = !saved;
  DOM.startButton.hidden = Boolean(saved);
  renderPast(list);
  if (!saved) return;

  const finished = saved.finished === true;
  DOM.resumeBox.dataset.finished = finished;
  DOM.resumeTitle.textContent = finished ? 'Ranking finished' : 'Sort in progress';
  DOM.resumeButton.textContent = finished ? 'See Ranking' : 'Resume';

  // Imported decisions are counted apart: the person did not answer them here
  const kept = finished ? saved.log.filter(e => !e.dropped) : null;
  const answers = finished ? kept.filter(e => e.type === 'decision').length : saved.decisions.length;
  const imported = finished ? kept.length - answers : saved.imports.length;
  let answerText = plural(answers, 'answer');
  if (imported > 0) answerText += ` plus ${imported} imported`;
  const name = document.createElement('i');
  name.textContent = list.name;
  const when = savedTime(saved.savedAt);
  if (finished) {
    DOM.resumeDetail.replaceChildren(name, `: ${answerText}, finished ${when}. ${topSongs(saved)}.`);
    DOM.startOverButton.textContent = 'Rank Again';
    return;
  }
  DOM.resumeDetail.replaceChildren(name,
    `: ${answerText}, about ${saved.percent}% done. Last answer ${when}. Same song order and sort type.`);
  DOM.startOverButton.textContent = imported > 0
    ? 'Start Over (Clears All)'
    : `Start Over (Clears ${plural(answers, 'Answer')})`;
}

// The list's earlier rankings, newest first: the first few, or all of them
const PAST_SHOWN = 5;
function renderPast(list, all = false) {
  const past = savingWorks && list ? loadPast(storage, list.id) : [];
  DOM.pastBox.hidden = past.length === 0;
  if (DOM.resumeBox.hidden) DOM.resumeBox.after(DOM.pastBox);
  else DOM.resumeBox.append(DOM.pastBox);
  DOM.pastMore.hidden = all || past.length <= PAST_SHOWN;
  DOM.pastMore.textContent = `Show All ${past.length}`;
  DOM.pastList.replaceChildren(...(all ? past : past.slice(0, PAST_SHOWN)).map(record => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'past-ranking';
    button.dataset.run = record.runId;
    const top = document.createElement('small');
    top.textContent = topSongs(record);
    button.append(savedTime(record.savedAt), top);
    item.append(button);
    return item;
  }));
}

function openPast(e) {
  const button = e.target.closest('.past-ranking');
  if (!button) return;
  const record = loadPast(storage, state.currentSongList.id).find(r => r.runId === button.dataset.run);
  // Deleted in another tab
  if (!record) return updateResumeBox();
  seeRanking(record, true);
}

function deletePast() {
  if (!fix.past || !window.confirm(`Delete the ranking from ${savedTime(fix.past.savedAt)}?`)) return;
  clearPast(storage, fix.listId, saving.runId);
  resetInterface();
}

// The save the box shows, or null after showing the box as it is now when the
// save has gone or another tab has finished or restarted it
function boxedSave() {
  const saved = state.currentSongList && savingWorks ? loadSort(storage, state.currentSongList) : null;
  if (saved && String(saved.finished === true) === DOM.resumeBox.dataset.finished) return saved;
  updateResumeBox();
  return null;
}

// The box's main button: resume the sort, or see the finished ranking
function resumeSort() {
  const saved = boxedSave();
  if (!saved) return;
  if (saved.finished) seeRanking(saved);
  else startSortingProcess(saved);
}

// A stored finished sort, back on the results screen as it was
function seeRanking(saved, isPast = false) {
  cancelScheduledSave();
  saving.listId = null;
  saving.runId = saved.runId;
  songSorterFactory.restoreSorter(saved.order, saved.mergeInsertion, saved.log.filter(e => !e.dropped));
  fix.listId = state.currentSongList.id;
  fix.past = isPast ? {savedAt: saved.savedAt} : null;
  fix.log = saved.log.map(logEntry);
  fix.marked.clear();
  fix.moved = new Map();
  DOM.fixNote.hidden = true;
  showResultsSaveState(true);
  showRanking([...saved.ranking]);
}

// "Start Over" clears a sort in progress; "Rank Again" moves the finished
// ranking to the past ones
function startOver() {
  const saved = boxedSave();
  if (!saved) return;
  const listId = state.currentSongList.id;
  if (!saved.finished) {
    forgetSave(listId);
  } else if (!archiveFinished(storage, listId)) {
    notificationManager.showNotification('No room to keep this ranking. Delete a past one first.', false);
    return;
  }
  startSortingProcess();
}

// "Finish Later": save now and go back to the list screen
function leaveSort() {
  // A save that fails now would lose the answers: stay, and say so
  if (!saveNow()) return;
  songSorterFactory.stop();
  saving.listId = null;
  state.refocusRow = null;
  DOM.pairList.replaceChildren();
  showListScreen();
  focusListScreen();
}

// Handlers by element id, for the delegated listeners in setupEventListeners
const eventHandlers = {
  click: {
    startButton: () => {
      // The paste form first becomes a list
      if (ownLists.formShown() && !ownLists.submit()) return;
      startSortingProcess();
    },
    resumeButton: resumeSort,
    startOverButton: startOver,
    undoButton: undoAnswer,
    leaveButton: leaveSort,
    // Each answers the question it shows; a second click before the next
    // question is drawn does nothing
    btnA: (e) => answerBig(true, e),
    btnB: (e) => answerBig(false, e),
    timerPause: () => timer.hold('paused', !timer.holds.has('paused')),
    timerContinue: continueTimer,
    tickRandom: tickAllRandom,
    restartButton: resetInterface,
    pastMore: () => {
      renderPast(state.currentSongList, true);
      DOM.pastList.children[PAST_SHOWN]?.firstElementChild.focus();
    },
    deletePast,
    historyPrevious: () => turnHistoryPage(-1),
    historyNext: () => turnHistoryPage(1),
    cancelMove: () => {
      const song = fix.moving;
      endMove();
      focusRankSong(song);
    },
    redoButton: () => redo([...fix.marked])
  },
  change: {
    artistSelector: (e) => {
      const selectedArtist = e.target.value;
      ownLists.leaveEdit();
      const first = songListRepo.getListsByArtist(selectedArtist)[0];
      selectList(selectedArtist, first?.id ?? NEW_LIST);
    },
    listSelector: (e) => {
      ownLists.leaveEdit();
      const selectedListId = e.target.value;
      state.currentSongList = selectedListId === NEW_LIST ? null : songListRepo.getList(selectedListId);
      refreshList();
    },
    compareSelect: (e) => {
      fix.compare = comparable().find(r => r.runId === e.target.value) ?? null;
      renderRanking();
    },
    shuffleToggle: (e) => state.shouldShuffle = e.target.checked,
    mergeTypeToggle: (e) => state.shouldMergeInsert = e.target.checked,
    focusModeToggle: (e) => state.listView = !e.target.checked,
    sansFontToggle: (e) => setSansFont(e.target.checked),
    sortFocusModeToggle: (e) => state.listView = !e.target.checked,
    sortSansFontToggle: (e) => setSansFont(e.target.checked),
    timerToggle: (e) => setTimer(e.target.checked),
    sortTimerToggle: (e) => setTimer(e.target.checked),
    timerSeconds: (e) => setTimer(true, e.target.value),
    sortTimerSeconds: (e) => setTimer(true, e.target.value),
    cleanPrefsToggle: (e) => state.useCleanPrefs = e.target.checked,
    resultsCleanPrefsToggle: (e) => state.useCleanPrefs = e.target.checked
  }
};

function setupEventListeners() {
  document.addEventListener('click', e => eventHandlers.click[e.target.id]?.(e));
  document.addEventListener('change', e => eventHandlers.change[e.target.id]?.(e));

  setupHelpHints();
  DOM.pairList.addEventListener('click', answerFromList);
  DOM.pastList.addEventListener('click', openPast);
  DOM.resultList.addEventListener('click', clickInRanking);
  DOM.resultsInterface.addEventListener('change', tickAnswer);
  DOM.resultsInterface.addEventListener('keydown', e => {
    if (e.key === 'Escape' && fix.moving !== null) {
      const song = fix.moving;
      endMove();
      focusRankSong(song);
    }
  });
}

const interfaces = {
  selection: 'selectionInterface', sorting: 'sortingInterface', results: 'resultsInterface'
};

function showInterface(type) {
  for (const [name, elementKey] of Object.entries(interfaces)) {
    DOM[elementKey].hidden = name !== type;
  }

  if (type !== 'sorting') timer.reset();
  updateTitles(type);
  matchHistory(type);
}

// The browser's Back button. The sorting and results screens sit on one
// history entry above the list screen, so Back returns to the list. Leaving
// them by a button takes that entry off again (`goingBack` until it is off).
const trail = {url: '', goingBack: false};
const onAwayEntry = () => window.history.state?.away === true;

function matchHistory(type) {
  if (trail.goingBack || onAwayEntry() === (type !== 'selection')) return;
  if (type === 'selection') {
    trail.goingBack = true;
    window.history.back();
    return;
  }
  trail.url = window.location.href;
  try {
    window.history.pushState({away: true}, '');
  } catch (e) {
    // Refused (Safari limits how often): Back then leaves the page, as before
  }
}

const shownInterface = () => Object.keys(interfaces).find(name => !DOM[interfaces[name]].hidden);

function onPopState() {
  const own = trail.goingBack;
  trail.goingBack = false;
  // Our own step back, or a Forward press: the entry must fit the screen,
  // which may have changed since
  if (own || onAwayEntry() || !DOM.selectionInterface.hidden) return matchHistory(shownInterface());
  // The address was edited (a pasted list link), not a step back
  if (window.location.href !== trail.url) return;
  if (!DOM.importModal.hidden) DOM.closeModal.click();
  const loss = unsavedWork();
  if (loss && !window.confirm(`Leave and lose ${loss}?`)) return matchHistory(shownInterface());
  resetInterface();
}

// What going back to the list would lose, or null
function unsavedWork() {
  if (!DOM.resultsInterface.hidden) return fix.saved ? null : 'this ranking';
  if (run.isRedo) return fix.saved ? 'these fixes' : 'this ranking';
  if (!songSorterFactory.canUndo() && songSorterFactory.getDecisionHistory().length === 0) return null;
  return savingWorks && saveNow() ? null : 'your answers';
}

// List view: every question that doesn't wait on another answer, up to this many
const LIST_VIEW_MAX = 10;
// How long a row that just appeared or moved in the list ignores taps
const FRESH_ROW_MS = 400;
const freshTimers = new WeakMap();

function renderOpenQuestions(shown, openCount) {
  if (!state.listView) return;

  // Open rows stay put. A new question takes an answered row's place, so
  // nothing moves under the pointer; any left over join at the end. A row
  // that is new in its place, or moved up to close a gap, ignores taps for
  // FRESH_ROW_MS so a fast second tap cannot answer an unread question.
  const keep = new Set(shown.map(q => String(q.id)));
  const before = [...DOM.pairList.children];
  const slots = before.map(row => keep.has(row.dataset.id) ? row : null);
  const present = new Set(slots.filter(Boolean).map(row => row.dataset.id));
  const fresh = [];
  for (const q of shown) {
    if (present.has(String(q.id))) continue;
    const row = document.createElement('li');
    row.className = 'pair-row';
    row.dataset.id = q.id;
    const or = document.createElement('span');
    or.className = 'or';
    or.textContent = 'or';
    row.append(pairButton(q.songA, true), or, pairButton(q.songB, false));
    const gap = slots.indexOf(null);
    if (gap >= 0) {
      slots[gap] = row;
      fresh.push(row);
    } else {
      slots.push(row);
    }
  }
  // Gaps no question filled close up: every row after the first one moves
  const firstGap = slots.indexOf(null);
  const rows = slots.filter(Boolean);
  if (firstGap >= 0) fresh.push(...rows.slice(firstGap));
  for (const row of before) {
    if (!rows.includes(row)) row.remove();
  }
  rows.forEach((row, i) => {
    if (DOM.pairList.children[i] !== row) DOM.pairList.insertBefore(row, DOM.pairList.children[i] ?? null);
  });
  if (run.redrawn) rows.forEach(markFresh);
  else if (before.length > 0) fresh.forEach(markFresh);
  run.redrawn = false;

  if (state.refocusRow !== null) {
    const open = [...DOM.pairList.children].filter(row => !row.classList.contains('answered'));
    const next = open[Math.min(state.refocusRow, open.length - 1)];
    next?.querySelector('.pair-button').focus();
    state.refocusRow = null;
  }

  const waiting = openCount - shown.length;
  let note;
  if (shown.length === 1) {
    note = waiting > 0 ? `${waiting} more waiting.` : 'Next question depends on this one.';
  } else {
    note = 'Any order.';
    if (waiting > 0) note += ` ${waiting} more waiting.`;
  }
  DOM.batchNote.textContent = note;
}

// The sort or redo on screen: how to draw it and what follows its last
// answer. `redrawn`: an undo cleared the rows, so the new ones may land
// where the pointer is.
const run = {view: null, done: null, isRedo: false, redrawn: false};

function follow(sorting, view, done, isRedo = false) {
  Object.assign(run, {view, done, isRedo, redrawn: false});
  timer.reset();
  timer.hold('redo', isRedo);
  DOM.sortTimerToggle.closest('.toggle-row').hidden = isRedo;
  DOM.undoButton.disabled = !songSorterFactory.canUndo();
  sorting.then(done);
}

function drawQuestions(shown, openCount) {
  renderOpenQuestions(shown, openCount);
  timer.show(shown[0].id);
  const canUndo = songSorterFactory.canUndo();
  // A disabled button drops the focus: hand it to the first question
  const refocus = !canUndo && document.activeElement === DOM.undoButton;
  DOM.undoButton.disabled = !canUndo;
  if (refocus) (state.listView ? DOM.pairList.querySelector('.pair-button') : DOM.btnA)?.focus();
}

function undoAnswer() {
  if (!songSorterFactory.canUndo()) return;
  state.refocusRow = null;
  DOM.pairList.replaceChildren();
  run.redrawn = true;
  timer.reset();
  songSorterFactory.undoLast({...run.view, showAll: state.listView}).then(run.done);
  // No answers left would not save by itself, and the old save must go
  if (!run.isRedo) scheduleSave();
}

// The row ignores taps for FRESH_ROW_MS; a row that moves again starts its wait again
function markFresh(row) {
  clearTimeout(freshTimers.get(row));
  row.classList.add('fresh');
  freshTimers.set(row, setTimeout(() => row.classList.remove('fresh'), FRESH_ROW_MS));
}

function pairButton(song, isLeft) {
  const button = document.createElement('button');
  button.className = 'button choice-button pair-button';
  button.dataset.left = isLeft;
  button.textContent = song;
  return button;
}

function answerFromList(e) {
  const button = e.target.closest('.pair-button');
  if (!button) return;
  const row = button.closest('.pair-row');
  if (row.classList.contains('answered')) return;
  row.classList.add('answered');
  button.classList.add('picked');
  if (e.detail === 0) {
    // Answered by keyboard: focus moves to the question that takes this row's place
    state.refocusRow = [...DOM.pairList.children].indexOf(row);
  } else {
    button.blur();
  }
  songSorterFactory.handleOption(button.dataset.left === 'true', Number(row.dataset.id));
}

// The two big buttons (focus mode) or the list of open questions. With
// `redraw`, the running sort draws its open questions again the new way.
function showQuestionView(redraw = true) {
  DOM.choices.hidden = state.listView;
  DOM.pairList.hidden = !state.listView;
  DOM.batchNote.hidden = !state.listView;
  DOM.pairList.replaceChildren();
  drawTimer();
  state.refocusRow = null;
  if (!redraw) return;
  songSorterFactory.setShowAll(state.listView);
  // Switched to the list mid-sort: the rows land where the pointer may be,
  // so every one waits like a new row
  if (state.listView) [...DOM.pairList.children].forEach(markFresh);
}

function startSortingProcess(saved = null) {
  if (!state.currentSongList) {
    alert('Pick an artist and list first.');
    return;
  }
  const listId = state.currentSongList.id;
  // A save still waiting belongs to the run this one replaces
  cancelScheduledSave();
  saving.listId = savingWorks ? listId : null;
  saving.runId = newRunId();
  // A resume takes over its save at once. If that cannot be written, the run
  // keeps the save's own id, so it can still replace and delete it.
  if (saved && !claimSort(storage, listId, saved, saving.runId)) saving.runId = saved.runId;
  showSaveState(savingWorks);

  showInterface("sorting");
  document.getElementById("progressBar").value = 0;
  showQuestionView(false);
  const view = {
    showAll: state.listView, maxShown: LIST_VIEW_MAX, onQueueChange: drawQuestions, onSaveNeeded: scheduleSave
  };
  const sorting = saved
    ? songSorterFactory.resumeSorting(saved, view)
    : songSorterFactory.startSorting(state.currentSongList.songs, state.shouldShuffle, state.shouldMergeInsert, view);
  follow(sorting, view, ranking => {
    // Finished: the stored sort in progress gives way to the ranking
    cancelScheduledSave();
    saving.listId = null;
    showResult(listId, ranking);
  });
}

// Fixing mistakes after a sort (sorter/FixMistakes.js). `log` holds every
// answer in the history, in order, dropped ones included; the sorter holds
// only the kept ones.
const fix = {
  listId: null,
  // Set for a past ranking: {savedAt}, when it was finished
  past: null,
  // The other ranking this one is compared with (a stored record), or null
  compare: null,
  historyPage: 0,
  // Whether the ranking on screen is stored
  saved: false,
  log: [],
  marked: new Set(),
  ranking: [],
  moved: new Map(),
  moving: null,
  target: null,
  estimate: 0
};

const nameOf = (entry) => entry.type === 'import' ? 'an imported answer' : `#${entry.comparison}`;
const keptAnswers = () => fix.log.filter(e => !e.dropped);

function lastNumber() {
  return Math.max(0, ...fix.log.map(e => Number(e.comparison)).filter(Number.isFinite));
}

function answerFrom(entry) {
  return {
    comparison: entry.comparison, chosen: entry.chosen, rejected: entry.rejected,
    elapsedTime: entry.elapsedTime ?? null, type: entry.type, ...(entry.random && {random: true})
  };
}

// A row of the log as it is stored
function logEntry(entry) {
  return {...answerFrom(entry), ...(entry.dropped && {dropped: true}), ...(entry.isNew && {isNew: true})};
}

function showResultsSaveState(works) {
  fix.saved = works;
  DOM.resultsSaveNote.textContent = works
    ? 'Saved in this browser. Safe to close the tab.'
    : "Can't save in this browser. Refreshing loses this ranking.";
}

// Another tab may have ranked this list again since
function checkResultStored() {
  if (!savingWorks) return;
  if (!fix.past && isPastStored(storage, fix.listId, saving.runId)) {
    // Another tab ranked the list again, so this is a past ranking now
    const record = loadPast(storage, fix.listId).find(r => r.runId === saving.runId);
    if (record) fix.past = {savedAt: record.savedAt};
    showPastState();
  }
  // Redrawn only when the compared ranking went, so focus and an open panel stay
  if (fillCompare()) renderRanking();
  if (fix.past ? isPastStored(storage, fix.listId, saving.runId) : isStored(storage, fix.listId, saving.runId)) {
    showResultsSaveState(true);
    return;
  }
  if (!fix.saved) return;
  fix.saved = false;
  DOM.resultsSaveNote.textContent = 'Another tab cleared or replaced this ranking. Refreshing loses it.';
}

// Store the finished ranking and say whether that worked. `replaces` is the
// run whose ranking a redo fixed.
function saveResult(ranking, replaces = null) {
  // A resume that could not claim an old save can be without an id
  saving.runId ??= newRunId();
  const order = songSorterFactory.getOrder();
  const result = {
    order,
    mergeInsertion: songSorterFactory.isMergeInsertion(),
    ranking,
    log: fix.log.map(logEntry),
    runId: saving.runId
  };
  if (replaces !== null && !fix.past) {
    // Another tab set the ranking being fixed aside in the meantime
    const record = savingWorks ? loadPast(storage, fix.listId).find(r => r.runId === replaces) : null;
    if (record) fix.past = {savedAt: record.savedAt};
  }
  // A past ranking can hold other songs than its list does now
  const songs = fix.past ? state.currentSongList.songs : order;
  if (!savingWorks || !ownLists.stillHolds(fix.listId, songs)) return showResultsSaveState(false);
  if (fix.past) return showResultsSaveState(savePast(storage, fix.listId, result, fix.past.savedAt, replaces));
  // Another tab finished this list too: its ranking becomes a past one. With
  // no room for that, it stays and this one is the one not saved.
  if (!isStored(storage, fix.listId, replaces) && !archiveFinished(storage, fix.listId)) {
    return showResultsSaveState(false);
  }
  showResultsSaveState(saveFinished(storage, fix.listId, result));
}

// A finished first sort: start a fresh log from its answers
function showResult(listId, ranking) {
  fix.listId = listId;
  fix.past = null;
  fix.log = songSorterFactory.getDecisionHistory().filter(d => d.type !== 'infer').map(answerFrom);
  fix.marked.clear();
  fix.moved = new Map();
  DOM.fixNote.hidden = true;
  saveResult(ranking);
  showRanking(ranking);
}

function showRanking(ranking) {
  fix.ranking = ranking;
  fix.moving = null;
  fix.target = null;
  fix.compare = null;
  showPastState();
  fillCompare();
  renderRanking();
  // Open on the answers a redo added
  fix.historyPage = Math.floor(Math.max(0, fix.log.findIndex(e => e.isNew)) / HISTORY_PAGE);
  renderHistory();
  updateRedoBar();
  showInterface("results");
}

function showPastState() {
  DOM.pastDate.hidden = !fix.past;
  if (fix.past) DOM.pastDate.textContent = `Finished ${savedTime(fix.past.savedAt)}`;
  DOM.deletePast.hidden = !fix.past;
}

// The list's other finished rankings, newest first
function comparable() {
  if (!savingWorks) return [];
  const current = readFinished(storage, fix.listId);
  return [...(current ? [current] : []), ...loadPast(storage, fix.listId)]
    .filter(r => r.runId !== saving.runId);
}

// Returns whether the ranking compared with is gone
function fillCompare() {
  const others = comparable();
  const gone = fix.compare !== null && !others.some(r => r.runId === fix.compare.runId);
  if (gone) fix.compare = null;
  DOM.compareRow.hidden = others.length === 0;
  const shown = [...DOM.compareSelect.options].slice(1).map(o => o.value);
  if (shown.join() === others.map(r => r.runId).join()) {
    DOM.compareSelect.value = fix.compare?.runId ?? '';
    return gone;
  }
  DOM.compareSelect.replaceChildren(new Option('None', ''),
    ...others.map(r => new Option(savedTime(r.savedAt), r.runId)));
  DOM.compareSelect.value = fix.compare?.runId ?? '';
  return gone;
}

// Where `song`, now in place `place`, is in the compared ranking. "was" for
// an earlier ranking, "later" when a past one is compared with a newer one.
function compareTag(song, place) {
  const other = fix.compare.ranking.indexOf(song) + 1;
  const tag = document.createElement('span');
  tag.className = 'compared';
  if (other === 0) {
    tag.textContent = 'not in it';
  } else if (other === place) {
    tag.textContent = 'same';
  } else {
    const newer = fix.past !== null && fix.compare.savedAt > fix.past.savedAt;
    const up = newer ? other < place : place < other;
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = up ? '\u25B2 ' : '\u25BC ';
    tag.append(arrow, `${newer ? 'later' : 'was'} ${other}`);
  }
  return tag;
}

const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function renderRanking() {
  const moving = fix.moving;
  const movingAt = fix.ranking.indexOf(moving);
  const items = [];
  fix.ranking.forEach((song, i) => {
    const li = document.createElement('li');
    if (i < 3) li.classList.add('top');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rank-song';
    button.dataset.song = song;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = song;
    button.append(name);
    if (fix.compare) {
      button.append(compareTag(song, i + 1));
    } else if (fix.moved.has(song)) {
      const places = fix.moved.get(song);
      const tag = document.createElement('span');
      tag.className = 'move';
      tag.textContent = `${places > 0 ? '\u25B2' : '\u25BC'} ${Math.abs(places)}`;
      tag.setAttribute('aria-label', `moved ${places > 0 ? 'up' : 'down'} ${plural(Math.abs(places), 'place')}`);
      button.append(tag);
    }
    if (moving !== null) {
      if (song === moving) {
        li.classList.add('moving');
        button.setAttribute('aria-pressed', 'true');
      } else if (i < movingAt) {
        li.classList.add(song === fix.target ? 'picked' : 'target');
      } else {
        li.classList.add('dim');
        button.disabled = true;
      }
    }
    li.append(button);
    items.push(li);
    if (song === moving && fix.target !== null) items.push(whyPanel(fix.target, moving));
  });
  DOM.resultList.replaceChildren(...items);

  DOM.moveBanner.hidden = moving === null || fix.target !== null;
  if (moving !== null) {
    DOM.moveBannerText.replaceChildren();
    const b = document.createElement('b');
    b.textContent = moving;
    DOM.moveBannerText.append(...(movingAt === 0
      ? [b, ' is already first.']
      : ['Move ', b, ' above which song?']));
  }
}

function focusRankSong(song) {
  DOM.resultList.querySelector(`.rank-song[data-song="${CSS.escape(song ?? '')}"]`)?.focus();
}

function clickInRanking(e) {
  const pick = e.target.closest('.why-pick');
  if (pick) {
    if (pick.dataset.song === fix.target) {
      // Kept as it was
      const song = fix.moving;
      endMove();
      focusRankSong(song);
    } else {
      chooseInstead(fix.target, fix.moving);
    }
    return;
  }
  if (e.target.closest('.why-redo')) {
    redo([...fix.marked]);
    return;
  }
  if (e.target.closest('.why-cancel')) {
    const song = fix.moving;
    endMove();
    focusRankSong(song);
    return;
  }
  const button = e.target.closest('.rank-song');
  if (!button || button.disabled) return;
  const song = button.dataset.song;
  if (fix.moving === null || song === fix.moving) {
    // Start moving this song, or tap it again to stop
    fix.moving = fix.moving === song ? null : song;
    fix.target = null;
    renderRanking();
    focusRankSong(song);
    return;
  }
  fix.target = song;
  renderRanking();
  updateRedoBar();
  DOM.resultList.querySelector('.why h3')?.focus();
}

function endMove() {
  fix.moving = null;
  fix.target = null;
  renderRanking();
}

// Why `above` ranks over `below`, with a Wrong tick per answer and the
// choice between the two songs
function whyPanel(above, below) {
  const kept = keptAnswers();
  const chain = answerChain(kept, above, below);
  const li = document.createElement('li');
  li.className = 'why';

  const h3 = document.createElement('h3');
  h3.tabIndex = -1;
  h3.textContent = `Why ${above} is above ${below}`;
  const intro = document.createElement('p');
  intro.className = 'muted';
  intro.textContent = chain.length === 1
    ? `You ${chain[0].type === 'import' ? 'imported' : 'picked'} ${above} over ${below}:`
    : `Never compared directly. Follows from ${plural(chain.length, 'answer')}:`;

  const list = document.createElement('ul');
  list.className = 'chain';
  for (const entry of chain) {
    const row = document.createElement('li');
    if (fix.marked.has(entry)) row.classList.add('marked');
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = entry.type === 'import' ? 'Imported' : nameOf(entry);
    const txt = document.createElement('span');
    txt.className = 'txt';
    const b = document.createElement('b');
    b.textContent = entry.chosen;
    txt.append(b, ` over ${entry.rejected}`);
    row.append(n, txt, wrongTick(entry));
    list.append(row);
  }

  const cut = fewestToDrop(kept, above, below);
  const others = cut.length > 1 || cut.some(e => !chain.includes(e));
  const othersNote = document.createElement('p');
  othersNote.className = 'muted';
  othersNote.hidden = !others;
  othersNote.textContent = `Other answers also put ${above} above ${below}, so this redo may not move it. ` +
    'Picking below drops enough answers to move it.';

  const actions = document.createElement('div');
  actions.className = 'actions';
  const redoButton = document.createElement('button');
  redoButton.type = 'button';
  redoButton.className = 'button small-button why-redo';
  redoButton.textContent = fix.marked.size > 0 ? `Redo ${plural(fix.marked.size, 'Answer')}` : 'Tick Answers to Redo';
  redoButton.disabled = fix.marked.size === 0;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'link-button why-cancel';
  cancel.textContent = 'Cancel';
  actions.append(redoButton, cancel);

  const cost = document.createElement('p');
  cost.className = 'muted redo-cost';

  const or = document.createElement('p');
  or.className = 'muted';
  or.textContent = 'Not sure which? Pick again:';
  const pair = document.createElement('div');
  pair.className = 'pair-row';
  const pickButton = (song) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button choice-button pair-button why-pick';
    button.dataset.song = song;
    button.textContent = song;
    return button;
  };
  const orWord = document.createElement('span');
  orWord.className = 'or';
  orWord.textContent = 'or';
  pair.append(pickButton(above), orWord, pickButton(below));
  const pickCost = document.createElement('p');
  pickCost.className = 'muted pick-cost';

  li.append(h3, intro, list, othersNote, actions, cost, or, pair, pickCost);
  estimateChoice(above, below, pickCost);
  return li;
}

function wrongTick(entry) {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'wrong-tick';
  box.dataset.index = fix.log.indexOf(entry);
  box.checked = fix.marked.has(entry);
  box.setAttribute('aria-label', `${entry.type === 'import' ? 'Imported answer' : `Answer ${nameOf(entry)}`}, ${entry.chosen} over ${entry.rejected}, was wrong`);
  const text = document.createElement('span');
  text.textContent = 'Wrong';
  label.append(box, text);
  return label;
}

function tickAnswer(e) {
  if (!e.target.classList.contains('wrong-tick')) return;
  const entry = fix.log[Number(e.target.dataset.index)];
  if (!entry) return;
  if (e.target.checked) fix.marked.add(entry);
  else fix.marked.delete(entry);
  const index = e.target.dataset.index;
  // Keep the other copy of this tick (panel or table) in step
  for (const box of DOM.resultsInterface.querySelectorAll(`.wrong-tick[data-index="${index}"]`)) {
    box.checked = e.target.checked;
    box.closest('li, tr')?.classList.toggle('marked', e.target.checked);
  }
  updateWhyPanel();
  updateRedoBar();
}

function updateWhyPanel() {
  const panel = DOM.resultList.querySelector('.why');
  if (!panel) return;
  const button = panel.querySelector('.why-redo');
  button.disabled = fix.marked.size === 0;
  button.textContent = fix.marked.size > 0 ? `Redo ${plural(fix.marked.size, 'Answer')}` : 'Tick Answers to Redo';
  // Picking now drops the ticked answers too, so its count changes
  estimateChoice(fix.target, fix.moving, panel.querySelector('.pick-cost'));
}

const HISTORY_PAGE = 50;

function turnHistoryPage(by) {
  fix.historyPage += by;
  renderHistory();
  // At either end the button pressed is disabled and drops the focus
  if (DOM.historyPrevious.disabled) DOM.historyNext.focus();
  else if (DOM.historyNext.disabled) DOM.historyPrevious.focus();
}

function renderHistory() {
  const from = fix.historyPage * HISTORY_PAGE;
  const to = Math.min(from + HISTORY_PAGE, fix.log.length);
  DOM.historyCount.textContent = plural(fix.log.length, 'answer');
  DOM.historyPager.hidden = fix.log.length <= HISTORY_PAGE;
  DOM.historyRange.textContent = `${from + 1} to ${to} of ${fix.log.length}`;
  DOM.historyPrevious.disabled = from === 0;
  DOM.historyNext.disabled = to === fix.log.length;
  const rows = fix.log.slice(from, to).map((entry, i) => {
    const index = from + i;
    const row = document.createElement('tr');
    if (entry.dropped) row.classList.add('dropped');
    if (entry.isNew) row.classList.add('new');
    if (fix.marked.has(entry)) row.classList.add('marked');
    for (const [text, className] of [[entry.comparison, 'number'], [entry.chosen, 'chosen'], [entry.rejected, 'rejected']]) {
      const td = document.createElement('td');
      td.textContent = text;
      td.className = className;
      row.append(td);
    }
    if (entry.random) {
      const tag = document.createElement('span');
      tag.className = 'random-tag';
      tag.textContent = 'random';
      row.querySelector('.chosen').append(' ', tag);
    }
    const td = document.createElement('td');
    td.className = 'wrong';
    if (entry.dropped) {
      td.textContent = 'dropped';
    } else {
      const tick = wrongTick(entry);
      tick.querySelector('span').hidden = true;
      td.append(tick);
    }
    row.append(td);
    row.dataset.index = index;
    return row;
  });
  DOM.decisionHistoryBody.replaceChildren(...rows);
  const random = randomAnswers().length;
  DOM.randomRow.hidden = random === 0;
  DOM.randomCount.textContent = `${random} picked at random`;
}

// The timer's picks still standing
const randomAnswers = () => fix.log.filter(e => e.random && !e.dropped);

function tickAllRandom() {
  for (const entry of randomAnswers()) fix.marked.add(entry);
  for (const box of DOM.resultsInterface.querySelectorAll('.wrong-tick')) {
    box.checked = fix.marked.has(fix.log[Number(box.dataset.index)]);
    box.closest('li, tr')?.classList.toggle('marked', box.checked);
  }
  renderHistory();
  updateWhyPanel();
  updateRedoBar();
}

// Questions a redo would ask, from a few likely ways of answering it
async function estimate(drop, added = []) {
  const keep = keptAnswers().filter(e => !drop.includes(e)).concat(added).map(answerFrom);
  return await songSorterFactory.estimateRedo(keep, answerModels(fix.ranking, drop, added));
}

function questionsText({min, max}) {
  if (max === 0) return 'no questions';
  return min === max ? `about ${plural(max, 'question')}` : `about ${min} to ${max} questions`;
}

async function updateRedoBar() {
  const marked = fix.log.filter(e => fix.marked.has(e));
  DOM.redoBar.hidden = marked.length === 0;
  const panelCost = DOM.resultList.querySelector('.redo-cost');
  if (marked.length === 0) {
    ++fix.estimate;
    if (panelCost) panelCost.textContent = '';
    return;
  }
  DOM.redoCount.textContent = `${plural(marked.length, 'answer')} marked wrong`;
  const token = ++fix.estimate;
  DOM.redoCost.textContent = 'Counting questions...';
  const result = await estimate(marked);
  if (token !== fix.estimate) return;
  const text = result.max === 0
    ? 'No questions needed.'
    : `${capitalize(questionsText(result))}.`;
  DOM.redoCost.textContent = text;
  const cost = DOM.resultList.querySelector('.redo-cost');
  if (cost) cost.textContent = `Drops ${marked.map(nameOf).join(', ')}. ${text}`;
}

async function estimateChoice(above, below, target) {
  const token = target.dataset.token = String(Number(target.dataset.token ?? 0) + 1);
  const drop = fewestToDrop(keptAnswers().filter(e => !fix.marked.has(e)), above, below);
  const all = fix.log.filter(e => fix.marked.has(e) || drop.includes(e));
  const added = {comparison: lastNumber() + 1, chosen: below, rejected: above, type: 'decision'};
  const result = await estimate(all, [added]);
  if (!target.isConnected || target.dataset.token !== token) return;
  const dropped = all.map(nameOf).join(', ');
  target.textContent = `Picking ${below} drops ${dropped}` +
    (result.max === 0 ? '. No other questions.' : `, then ${questionsText(result)}.`);
}

// "Pick again" chose `below`: drop the fewest answers that put `above` over
// it, record the new answer, then redo.
function chooseInstead(above, below) {
  const drop = fewestToDrop(keptAnswers().filter(e => !fix.marked.has(e)), above, below);
  const added = {comparison: lastNumber() + 1, chosen: below, rejected: above, type: 'decision', elapsedTime: null};
  redo([...fix.marked, ...drop], added);
}

// Drop `drop` (log entries), add `added` if given, and sort again asking
// only what the kept answers leave open. Nothing is saved part-way: the
// stored ranking stays as it was until the redo ends.
function redo(drop, added = null) {
  if (drop.length === 0 && !added) return;
  for (const entry of fix.log) entry.isNew = false;
  for (const entry of drop) entry.dropped = true;
  if (added) {
    added.isNew = true;
    fix.log.push(added);
  }
  fix.marked.clear();
  const kept = keptAnswers().map(answerFrom);
  const numberFrom = lastNumber();
  const before = fix.ranking;
  const droppedCount = drop.length;

  showInterface("sorting");
  document.getElementById("progressBar").value = 0;
  showQuestionView(false);
  DOM.leaveButton.hidden = true;
  DOM.saveNote.textContent = fix.saved
    ? 'Fixes are saved when you finish.'
    : "Fixes aren't saved. Finish before closing the tab.";
  const view = {showAll: state.listView, maxShown: LIST_VIEW_MAX, onQueueChange: drawQuestions};
  follow(songSorterFactory.redoSorting(kept, numberFrom, view), view, ranking => {
    // A ranking of its own, apart from the one another tab may be showing
    const replaces = saving.runId;
    saving.runId = newRunId();
    const keys = new Set(kept.map(k => `${k.comparison}\u0000${k.chosen}\u0000${k.rejected}`));
    const fresh = songSorterFactory.getDecisionHistory()
      .filter(d => d.type !== 'infer' && !keys.has(`${d.comparison}\u0000${d.chosen}\u0000${d.rejected}`));
    for (const d of fresh) fix.log.push({...answerFrom(d), isNew: true});
    fix.moved = movedSongs(before, ranking);
    const newCount = fresh.length + (added ? 1 : 0);
    DOM.fixNote.textContent = `Fixed: ${plural(droppedCount, 'answer')} dropped, ${plural(newCount, 'new answer')}. ` +
      (fix.moved.size === 0 ? 'No songs moved.' : `${plural(fix.moved.size, 'song')} moved.`);
    DOM.fixNote.hidden = false;
    saveResult(ranking, replaces);
    showRanking(ranking);
    DOM.fixNote.scrollIntoView?.({block: 'nearest'});
  }, true);
}

function resetInterface() {
  songSorterFactory.stop();
  saving.listId = null;
  state.refocusRow = null;
  DOM.pairList.replaceChildren();
  showListScreen();
  focusListScreen();
}

// The control just used is hidden: the keyboard carries on from here
function focusListScreen() {
  (DOM.resumeBox.hidden ? DOM.startButton : DOM.resumeButton).focus();
}

// Back from sorting or results. One of your own lists is picked again, since
// another tab may have changed or deleted it in the meantime.
function showListScreen() {
  showInterface("selection");
  if (state.currentArtist !== OWN_ARTIST) return updateResumeBox();
  const id = state.currentSongList?.id;
  selectList(OWN_ARTIST, id && songListRepo.getList(id) ? id : NEW_LIST);
}

const ownLists = createOwnListScreen({
  storage: savingWorks ? storage : null,
  current: () => state.currentSongList,
  pick: (listId) => selectList(OWN_ARTIST, listId),
  refresh: refreshList
});

// Another tab added, changed or deleted a list
function reloadOwnLists() {
  ownLists.reload();
  // The sorting and results screens keep the list they started with
  if (DOM.selectionInterface.hidden || DOM.artistSelector.value !== OWN_ARTIST) return;
  if (ownLists.formShown()) return;
  const id = state.currentSongList.id;
  selectList(OWN_ARTIST, songListRepo.getList(id) ? id : NEW_LIST);
}

function initializeApp() {
  state.shouldShuffle = DOM.shuffleToggle.checked;
  state.shouldMergeInsert = DOM.mergeTypeToggle.checked;
  state.listView = !DOM.focusModeToggle.checked;
  DOM.sansFontToggle.checked = document.documentElement.classList.contains('sans-font');
  DOM.sortSansFontToggle.checked = DOM.sansFontToggle.checked;
  DOM.sortFocusModeToggle.checked = DOM.focusModeToggle.checked;
  state.useCleanPrefs = DOM.cleanPrefsToggle.checked;

  showInterface("selection");
  ownLists.reload();
  ownLists.setup();
  populateArtistListSelector();

  // Default: the first artist and its first list
  const firstArtist = songListRepo.getAllArtists()[0];
  if (firstArtist) {
    DOM.artistSelector.value = firstArtist;
    state.currentArtist = firstArtist;
    const firstList = songListRepo.getListsByArtist(firstArtist)[0];
    if (firstList) {
      DOM.listSelector.value = firstList.id;
      state.currentSongList = songListRepo.getList(firstList.id);
    }
  }

  // Before the link below, which may have something to say
  notificationManager.initialize(DOM.copyStatus);
  // A shared link to someone's list, read before the saves so it wins
  const linkedId = ownLists.openLink();

  // A saved sort, part-way or finished: open on its list so the box shows
  const savedListId = savingWorks ? latestSavedListId(storage, songListRepo.getAllLists().map(l => songListRepo.getList(l.id))) : null;
  if (savedListId) selectList(songListRepo.getList(savedListId).artist, savedListId);

  // A link that names a list (index.html?list=honey, as the local add page
  // opens) starts on that list
  const askedId = new URLSearchParams(window.location.search).get('list');
  const asked = askedId && songListRepo.getAllLists().some(l => l.id === askedId) ? songListRepo.getList(askedId) : null;
  if (asked) selectList(asked.artist, asked.id);
  if (linkedId) selectList(OWN_ARTIST, linkedId);

  showSaveState(savingWorks);

  // The browser may keep the switches' state over a reload
  setTimer(DOM.timerToggle.checked);
  // No countdown while nobody can see the question, or behind the import box
  const holdHidden = () => timer.hold('hidden', document.hidden);
  document.addEventListener('visibilitychange', holdHidden);
  new MutationObserver(() => timer.hold('import', !DOM.importModal.hidden))
    .observe(DOM.importModal, {attributeFilter: ['hidden']});

  setupEventListeners();
  setupBackup({
    storage: savingWorks ? storage : null,
    songsOf: id => songListRepo.getList(id)?.songs ?? null,
    listName: id => songListRepo.getList(id)?.name,
    formatTime: savedTime,
    restored: () => {
      // As after another tab changed the lists and saves
      reloadOwnLists();
      // With the paste form open the menu is left alone there: fill it here
      if (state.currentArtist === OWN_ARTIST && ownLists.formShown()) {
        const list = state.currentSongList;
        populateSongListSelectorByArtist(OWN_ARTIST);
        DOM.listSelector.value = list?.id ?? NEW_LIST;
        state.currentSongList = list;
      }
      updateResumeBox();
      ownLists.render();
    }
  });
  // Another tab wrote or deleted a save: show it now, not at the next answer
  window.addEventListener('storage', (e) => {
    if (e.key === ownLists.STORE_KEY) reloadOwnLists();
    if (!DOM.selectionInterface.hidden) {
      updateResumeBox();
      ownLists.render();
    }
    else if (!DOM.resultsInterface.hidden) checkResultStored();
    else if (saving.listId !== null) saveNow();
  });
  window.addEventListener('popstate', onPopState);
  // A list link pasted into this tab changes only the address after "#"
  window.addEventListener('hashchange', () => {
    if (DOM.selectionInterface.hidden) return;
    // Any other change after the "#" leaves an edit in progress alone
    const id = ownLists.openLink();
    if (!id) return;
    ownLists.leaveEdit();
    selectList(OWN_ARTIST, id);
  });
  // Tells index.html the lists loaded, so it shows no load error
  window.appStarted = true;

  // Loaded late: it imports DOM and state from this module
  import('./ImportExportManager.js').then(({importExportManager}) => {
    importExportManager.initialize();
  });
}

document.addEventListener("DOMContentLoaded", initializeApp);

// DOM and state are used by ImportExportManager.js
export {
  DOM, state, initializeApp, showInterface, resetInterface
};