// ES6 Module: interface.js
import {songListRepo} from './SongListFactory.js';
import {songSorterFactory} from './sorter/SongSorterFactory.js';
import notificationManager from './NotificationManager.js';
import {faviconManager} from './FaviconManager.js';
import {contrastRatio, meshColors, mutedTextColor, pageColor, tileColor, TILE_TINT} from './MeshColors.js';
import {canSave, clearSort, latestSavedListId, loadSort, saveSort} from './SavedSort.js';

// Cache DOM elements with error handling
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
    resumeDetail: "resumeDetail",
    resumeButton: "resumeButton",
    startOverButton: "startOverButton",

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
    leaveButton: "leaveButton",
    copyDecisionsButton: "copyDecisionsButton",
    importDecisionsButton: "importDecisionsButton",
    cleanPrefsToggle: "cleanPrefsToggle",

    // Results interface
    resultsInterface: "resultsInterface",
    resultList: "resultList",
    decisionHistoryBody: "decisionHistoryBody",
    copyButton: "copyButton",
    copyHistoryButton: "copyHistoryButton",
    copyStatus: "copyStatus",
    resultsCleanPrefsToggle: "resultsCleanPrefsToggle",
    restartButton: "restartButton",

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
    focusMode: true,
    useCleanPrefs: false,
    themeCache: {},
    currentThemeId: null,
    resizeTimer: null,
    refocusRow: null
  };

  const uiUpdaters = {
    useCleanPrefs: (value) => {
      DOM.cleanPrefsToggle.checked = value;
      DOM.resultsCleanPrefsToggle.checked = value;
    },
    currentSongList: () => {
      applySongCount();
      applyTheme();
      updateResumeBox();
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

// Theme management with caching
function applyTheme() {
  let songListId = state.currentSongList?.id;
  if (state.currentThemeId === songListId) return;
  if (!songListId) songListId = "bloodless";

  state.currentThemeId = songListId;

  if (!state.themeCache[songListId]) {
    const {backgroundColor, textColor, buttonColor, buttonHoverColor, buttonTextColor} = state.currentSongList._theme;
    state.themeCache[songListId] = {
      '--background-color': backgroundColor,
      '--text-color': textColor,
      '--button-color': buttonColor,
      '--button-hover-color': buttonHoverColor,
      '--button-text-color': buttonTextColor,
    };
    let page = backgroundColor;
    try {
      meshColors(state.currentSongList._theme).forEach((c, i) => {
        state.themeCache[songListId][`--mesh-${i + 1}`] = c;
      });
      page = pageColor(state.currentSongList._theme);
    } catch (e) {
      // Bad theme data: plain fields from the theme, so the last album's stay out
      ['--button-color', '--button-hover-color', '--button-color', '--button-hover-color'].forEach((v, i) => {
        state.themeCache[songListId][`--mesh-${i + 1}`] = `var(${v})`;
      });
    }
    state.themeCache[songListId]['--page-color'] = page;
    try {
      state.themeCache[songListId]['--muted-text-color'] = mutedTextColor(state.currentSongList._theme);
      state.themeCache[songListId]['--tile-color'] =
        `color-mix(in srgb, ${tileColor(state.currentSongList._theme)} ${TILE_TINT * 100}%, transparent)`;
    } catch (e) {
      state.themeCache[songListId]['--muted-text-color'] = textColor;
      state.themeCache[songListId]['--tile-color'] = 'var(--line-color)';
    }
    state.themeCache[songListId]['--accent-color'] = pickAccent(buttonColor, page, textColor);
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
    // Reset to default titles for selection interface
    document.title = defaultTitle;
    DOM.appTitle.textContent = defaultTitle;
  } else if ((interfaceType === "sorting" || interfaceType === "results") && state.currentArtist) {
    // Update titles with artist name for sorting and results interfaces
    const artistTitle = `${state.currentArtist} Song Sorter`;
    document.title = artistTitle;
    DOM.appTitle.textContent = artistTitle;
    updateListName(state.currentSongList.name);
  }
}

function populateArtistListSelector() {
  const fragment = document.createDocumentFragment();
  for (const artist of songListRepo.getAllArtists()) {
    const option = document.createElement("option");
    option.value = artist;
    option.textContent = artist;
    fragment.appendChild(option);
  }
  DOM.artistSelector.appendChild(fragment);
}

function populateSongListSelectorByArtist(artist) {
  // Clear existing options completely
  DOM.listSelector.innerHTML = '';

  const fragment = document.createDocumentFragment();

  // Add artist-specific lists
  for (const list of songListRepo.getListsByArtist(artist)) {
    const option = document.createElement("option");
    option.value = list.id;
    option.textContent = list.name;
    fragment.appendChild(option);
  }

  DOM.listSelector.appendChild(fragment);

  // Clear current song list when artist changes
  state.currentSongList = null;
}

// Help hints: each "?" button shows its hint under the row. A tap or click
// toggles it; keyboard focus opens it and moving focus away closes it again
// (unless it was opened by a click); Escape closes it.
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

// Saving a sort in progress (SavedSort.js), so it survives a refresh or a
// closed tab. Storage can be blocked, in which case nothing is saved and the
// sorting screen says so.
const storage = (() => {
  try {
    return window.localStorage;
  } catch (e) {
    return null;
  }
})();
const savingWorks = storage !== null && canSave(storage);
const saving = {listId: null, timer: null};

// Many answers can land in one moment (several open questions, or a resume
// giving its saved answers again), so save once after them
function scheduleSave() {
  if (!savingWorks || saving.timer !== null) return;
  saving.timer = setTimeout(saveNow, 0);
}

// Returns false when the save failed (storage full or blocked mid-sort)
function saveNow() {
  clearTimeout(saving.timer);
  saving.timer = null;
  if (!savingWorks || saving.listId === null) return true;
  const snapshot = songSorterFactory.getSnapshot();
  if (!snapshot) return true;
  if (snapshot.decisions.length + snapshot.imports.length === 0) {
    clearSort(storage, saving.listId);
    return true;
  }
  const saved = saveSort(storage, saving.listId, snapshot);
  showSaveState(saved);
  return saved;
}

// The sorting screen says whether answers are being saved, and offers to
// stop and finish later only when they are
function showSaveState(works) {
  DOM.saveNote.textContent = works
    ? 'Each answer is saved in this browser, so you can close the tab and come back.'
    : "This browser isn't letting the page save, so refreshing will lose your answers.";
  DOM.leaveButton.hidden = !works;
}

function forgetSave(listId) {
  clearTimeout(saving.timer);
  saving.timer = null;
  if (savingWorks) clearSort(storage, listId);
}

const savedTimeFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

// Show "You have a sort in progress" in place of Start Ranking when the
// chosen list has a saved sort
function updateResumeBox() {
  const list = state.currentSongList;
  const saved = savingWorks && list ? loadSort(storage, list) : null;
  DOM.resumeBox.hidden = !saved;
  DOM.startButton.hidden = Boolean(saved);
  if (!saved) return;

  // Imported decisions are counted apart: the person did not answer them here
  const answers = saved.decisions.length;
  const imported = saved.imports.length;
  let answerText = answers === 1 ? '1 answer' : `${answers} answers`;
  if (imported > 0) answerText += ` plus ${imported} imported`;
  const name = document.createElement('i');
  name.textContent = list.name;
  DOM.resumeDetail.replaceChildren(name,
    `: ${answerText} so far, about ${saved.percent}% done. Last answer ${savedTimeFormat.format(new Date(saved.savedAt))}. ` +
    'It keeps the song order and sort type it started with.');
  DOM.startOverButton.textContent = imported > 0 || answers !== 1
    ? `Start over (clears ${imported > 0 ? 'all of those' : `those ${answers} answers`})`
    : 'Start over (clears that answer)';
}

function resumeSort() {
  const saved = state.currentSongList && savingWorks ? loadSort(storage, state.currentSongList) : null;
  if (!saved) {
    updateResumeBox();
    return;
  }
  startSortingProcess(saved);
}

function startOver() {
  if (state.currentSongList) forgetSave(state.currentSongList.id);
  startSortingProcess();
}

// Stop here and finish later: save now and go back to the list screen
function leaveSort() {
  // A save that fails now would lose the answers: stay, and say so
  if (!saveNow()) return;
  songSorterFactory.stop();
  saving.listId = null;
  state.refocusRow = null;
  DOM.pairList.replaceChildren();
  showInterface("selection");
  updateResumeBox();
  (DOM.resumeBox.hidden ? DOM.startButton : DOM.resumeButton).focus();
}

// Event handlers map for delegation
const eventHandlers = {
  click: {
    startButton: () => startSortingProcess(),
    resumeButton: resumeSort,
    startOverButton: startOver,
    leaveButton: leaveSort,
    // A keyboard press (detail 0) keeps its focus for the next question; a
    // tap or click drops it so the button does not stay highlighted
    // Each answers the question it shows; a second click before the next
    // question is drawn does nothing
    btnA: (e) => {
      songSorterFactory.answerShown(true);
      if (e.detail !== 0) DOM.btnA.blur();
    },
    btnB: (e) => {
      songSorterFactory.answerShown(false);
      if (e.detail !== 0) DOM.btnB.blur();
    },
    restartButton: resetInterface
  },
  change: {
    artistSelector: (e) => {
      const selectedArtist = e.target.value;
      state.currentArtist = selectedArtist;
      state.currentSongList = songListRepo.getList(songListRepo.getListsByArtist(selectedArtist)[0].id);
    },
    listSelector: (e) => {
      const selectedListId = e.target.value;
      if (selectedListId) {
        state.currentSongList = songListRepo.getList(selectedListId);
      } else {
        state.currentSongList = null;
      }
    },
    shuffleToggle: (e) => state.shouldShuffle = e.target.checked,
    mergeTypeToggle: (e) => state.shouldMergeInsert = e.target.checked,
    focusModeToggle: (e) => state.focusMode = e.target.checked,
    sansFontToggle: (e) => setSansFont(e.target.checked),
    cleanPrefsToggle: (e) => state.useCleanPrefs = e.target.checked,
    resultsCleanPrefsToggle: (e) => state.useCleanPrefs = e.target.checked
  }
};

// Event setup
function setupEventListeners() {
  // Event delegation
  document.addEventListener('click', e => eventHandlers.click[e.target.id]?.(e));
  document.addEventListener('change', e => eventHandlers.change[e.target.id]?.(e));

  setupHelpHints();
  DOM.pairList.addEventListener('click', answerFromList);
}

// Interface management
const interfaces = {
  selection: 'selectionInterface', sorting: 'sortingInterface', results: 'resultsInterface'
};

function showInterface(type) {
  for (const [name, elementKey] of Object.entries(interfaces)) {
    DOM[elementKey].hidden = name !== type;
  }

  // Update titles based on interface type
  updateTitles(type);
}

// Focus mode: every question that doesn't wait on another answer, up to this many
const FOCUS_MODE_MAX = 10;

function renderOpenQuestions(shown, openCount) {
  if (!state.focusMode) return;

  // Keep rows that are still open so the list doesn't jump; add new ones at the end
  const keep = new Set(shown.map(q => String(q.id)));
  for (const row of [...DOM.pairList.children]) {
    if (!keep.has(row.dataset.id)) row.remove();
  }
  const present = new Set([...DOM.pairList.children].map(row => row.dataset.id));
  for (const q of shown) {
    if (present.has(String(q.id))) continue;
    const row = document.createElement('li');
    row.className = 'pair-row';
    row.dataset.id = q.id;
    const or = document.createElement('span');
    or.className = 'or';
    or.textContent = 'or';
    row.append(pairButton(q.songA, true), or, pairButton(q.songB, false));
    DOM.pairList.append(row);
  }

  if (state.refocusRow !== null) {
    const rows = [...DOM.pairList.children].filter(row => !row.classList.contains('answered'));
    const next = rows[Math.min(state.refocusRow, rows.length - 1)];
    next?.querySelector('.pair-button').focus();
    state.refocusRow = null;
  }

  const waiting = openCount - shown.length;
  let note;
  if (shown.length === 1) {
    note = waiting > 0 ? `1 question shown. ${waiting} more waiting.` : 'Your answer here decides the next question.';
  } else {
    note = `These ${shown.length} don't depend on each other. Answer in any order.`;
    if (waiting > 0) note += ` ${waiting} more ${waiting === 1 ? 'is' : 'are'} waiting.`;
  }
  DOM.batchNote.textContent = note;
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

function startSortingProcess(saved = null) {
  if (!state.currentSongList) {
    alert('Please select an artist and song list first.');
    return;
  }
  const listId = state.currentSongList.id;
  saving.listId = savingWorks ? listId : null;
  showSaveState(savingWorks);

  showInterface("sorting");
  document.getElementById("progressBar").value = 0;
  DOM.choices.hidden = state.focusMode;
  DOM.pairList.hidden = !state.focusMode;
  DOM.batchNote.hidden = !state.focusMode;
  DOM.pairList.replaceChildren();
  const view = {
    showAll: state.focusMode, maxShown: FOCUS_MODE_MAX, onQueueChange: renderOpenQuestions, onSaveNeeded: scheduleSave
  };
  const sorting = saved
    ? songSorterFactory.resumeSorting(saved, view)
    : songSorterFactory.startSorting(state.currentSongList.songs, state.shouldShuffle, state.shouldMergeInsert, view);
  sorting.then(ranking => {
    // Finished: the ranking is shown, so the save has done its job
    forgetSave(listId);
    saving.listId = null;
    showResult(ranking);
  });
}

function showResult(finalSorted) {
  // Create fragments for batch DOM updates
  const resultsFragment = document.createDocumentFragment();
  const historyFragment = document.createDocumentFragment();

  // Populate results
  for (const song of finalSorted) {
    const li = document.createElement("li");
    li.textContent = song;
    resultsFragment.appendChild(li);
  }

  // Populate history (filter once, iterate once)
  const decisions = songSorterFactory.getDecisionHistory().filter(d => d.type !== 'infer');
  for (const decision of decisions) {
    const row = document.createElement("tr");
    const cells = [
      { text: decision.comparison, className: "number" },
      { text: decision.chosen, className: "chosen" },
      { text: decision.rejected, className: "rejected" }
    ];

    for (const {text, className} of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      td.className = className;
      row.appendChild(td);
    }
    historyFragment.appendChild(row);
  }

  DOM.resultList.replaceChildren(resultsFragment);
  DOM.decisionHistoryBody.replaceChildren(historyFragment);

  showInterface("results");
}

function resetInterface() {
  songSorterFactory.stop();
  saving.listId = null;
  state.refocusRow = null;
  DOM.pairList.replaceChildren();
  showInterface("selection");
  updateResumeBox();
  faviconManager.reset();
}

// Initialize application
function initializeApp() {
  state.shouldShuffle = DOM.shuffleToggle.checked;
  state.shouldMergeInsert = DOM.mergeTypeToggle.checked;
  state.focusMode = DOM.focusModeToggle.checked;
  DOM.sansFontToggle.checked = document.documentElement.classList.contains('sans-font');
  state.useCleanPrefs = DOM.cleanPrefsToggle.checked;

  showInterface("selection");
  populateArtistListSelector();

  // Set default to first artist
  const firstArtist = songListRepo.getAllArtists()[0];
  if (firstArtist) {
    DOM.artistSelector.value = firstArtist;
    state.currentArtist = firstArtist;
    // Set default song list to first available for the artist
    const firstList = songListRepo.getListsByArtist(firstArtist)[0];
    if (firstList) {
      DOM.listSelector.value = firstList.id;
      state.currentSongList = songListRepo.getList(firstList.id);
    }
  }

  // A sort left part-way: open on its list so the resume box shows
  const savedListId = savingWorks ? latestSavedListId(storage, songListRepo.getAllLists().map(l => songListRepo.getList(l.id))) : null;
  if (savedListId) {
    const list = songListRepo.getList(savedListId);
    DOM.artistSelector.value = list.artist;
    state.currentArtist = list.artist;
    DOM.listSelector.value = list.id;
    state.currentSongList = list;
  }

  showSaveState(savingWorks);

  setupEventListeners();

  // Initialize ImportExportManager after interface is set up
  import('./ImportExportManager.js').then(({importExportManager}) => {
    importExportManager.initialize();
  });
  notificationManager.initialize(DOM.copyStatus);
}

// Initialize when DOM is ready
document.addEventListener("DOMContentLoaded", initializeApp);

// Export the main interface functions that might be needed by other modules
export {
  DOM, state, initializeApp, showInterface, resetInterface
};