import {pairKey} from '../GraphUtils.js';
import notificationManager from '../NotificationManager.js';

/**
 * Shuffle an array using the Fisher-Yates algorithm
 * @param {Array} array - Array to shuffle
 * @returns {Array} - Shuffled array
 */
function shuffleArray(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/**
 * Abstract base class for sorting algorithms
 * Handles shared functionality like comparisons, state management, and caching
 */
export default class BaseSorter {
  constructor() {
    this.sortState = {
      comparisons: {completed: 0, worstCase: 0, bestCase: 0},
      decisionHistory: [],
      compareQueue: [],
      nextQuestionId: 0,
      lastDecisionTimestamp: null,
      inferCount: 0
    };

    // Show every open question at once (up to maxShown) instead of one
    this.showAll = false;
    this.maxShown = 10;
    this.showPending = false;
    this.detached = false;
    this.onQueueChange = null;
    // Called after each answer or import, so the page can save the sort
    this.onSaveNeeded = null;
    // Saved answers still to give again on resume, pairKey(a, b) -> winner
    this.replay = new Map();
    // True from the start of a resume until the person's first answer or import
    this.resuming = false;
    // Set during a redo (startRedo): new answers are numbered from here on
    this.redoFrom = null;
    this.redoAnswers = 0;
    this.importedDuringRedo = false;

    // Id of the question on the two big buttons (one-question mode)
    this.shownId = null;

    // Known answers per pair, kept in step with decisionHistory:
    // `direct` for every entry, `beats` (song -> songs it beat) for the
    // entries that add information (not those worked out from the others)
    this.cache = {preferences: new Map(), direct: new Map(), beats: new Map()};

    this.DOM = {
      progress: document.getElementById("progress"),
      progressBar: document.getElementById("progressBar"),
      comparison: document.getElementById("comparison"),
      btnA: document.getElementById("btnA"),
      btnB: document.getElementById("btnB")
    };
  }

  /**
   * Abstract method - must be implemented by subclasses
   */
  async sort(songs) {
    throw new Error("sort() method must be implemented by subclass");
  }

  /**
   * Abstract method - must be implemented by subclasses
   */
  calculateWorstCase(n) {
    throw new Error("calculateWorstCase() method must be implemented by subclass");
  }

  /**
   * Abstract method - must be implemented by subclasses
   */
  calculateBestCase(n) {
    throw new Error("calculateBestCase() method must be implemented by subclass");
  }

  /**
   * Main sorting entry point
   */
  async startSorting(songs, shuffle = false, saved = null) {
    this.resetState();

    let songsToSort = [...songs];
    if (saved) {
      // Resume: same song order, earlier imports first, then each saved
      // answer is given again as its question comes up
      songsToSort = [...saved.order];
      this.resuming = true;
      for (const [chosen, rejected] of saved.imports) this.pushImport({chosen, rejected});
      for (const [chosen, rejected] of saved.decisions) this.replay.set(pairKey(chosen, rejected), chosen);
      this.sortState.lastAnswerAt = saved.savedAt;
    } else if (shuffle) {
      songsToSort = shuffleArray(songsToSort);
    }
    this.sortState.order = [...songsToSort];

    this.sortState.comparisons.worstCase = this.calculateWorstCase(songsToSort.length);
    this.sortState.comparisons.bestCase = this.calculateBestCase(songsToSort.length);

    return await this.sort(songsToSort);
  }

  /**
   * Sort again after some answers were dropped (FixMistakes.js). `redo.kept`
   * are the answers still trusted, given back as they were (number, type),
   * so only what they no longer settle is asked. New answers are numbered
   * after `redo.numberFrom`. The song order is the one the first sort used.
   */
  async startRedo(redo) {
    this.resetState();
    const order = [...redo.order];
    this.sortState.order = [...order];
    for (const d of redo.kept) {
      // Answers the sorter worked out are not kept: after a drop they may
      // no longer follow from the rest, and the redo works them out again
      if (d.type === 'infer') continue;
      this.sortState.decisionHistory.push({
        comparison: d.comparison, chosen: d.chosen, rejected: d.rejected, elapsedTime: d.elapsedTime ?? null, type: d.type
      });
    }
    this.invalidateCaches();
    this.redoFrom = redo.numberFrom;
    this.redoAnswers = 0;

    this.sortState.comparisons.worstCase = this.calculateWorstCase(order.length);
    this.sortState.comparisons.bestCase = this.calculateBestCase(order.length);

    return await this.sort(order);
  }

  /**
   * Handle comparison between two songs
   */
  async doComparison(songA, songB) {
    // A resumed sort gives its saved answers again without asking. They are
    // used before any inference: they were asked because nothing settled
    // them then, and imports that contradict them were refused.
    const key = pairKey(songA, songB);
    if (this.replay.has(key)) {
      const chosen = this.replay.get(key);
      this.replay.delete(key);
      this.sortState.inferCount = 0;
      return {selectedLeft: chosen === songA, chosen, rejected: chosen === songA ? songB : songA, type: 'decision'};
    }

    let pref = this.getKnownPreference(songA, songB);

    if (pref.selectedLeft === null) {
      this.sortState.inferCount = 0;
      pref = await this.requestUserComparison(songA, songB);
    } else {
      this.sortState.inferCount++;
    }

    // This specifically handles the current comparison after importing
    if (pref.selectedLeft === null && pref.type === 'import') {
      pref = this.getKnownPreference(songA, songB);
      this.sortState.inferCount++;
    }

    const chosen = pref.selectedLeft ? songA : songB;
    const rejected = pref.selectedLeft ? songB : songA;

    // Only when this answer came from imports: with several questions open,
    // other comparisons can add to the count while this one waits for the user
    // Not while a resume gives back its saved answers: those toasts were shown
    // the first time
    // Nor during a redo, where they come from the person's own kept answers,
    // unless something was imported during it
    if (pref.type !== 'decision' && this.sortState.inferCount > 0 && !this.resuming &&
      (this.redoFrom === null || this.importedDuringRedo)) {
      notificationManager.showNotification(`Inferred ${this.sortState.inferCount} comparisons from imported decisions`);
    }

    return {
      selectedLeft: pref.selectedLeft, chosen: chosen, rejected: rejected, type: pref.type
    };
  }

  /**
   * Request user comparison between two songs. Several can be open at once:
   * every question that does not wait on another answer is in the queue.
   */
  requestUserComparison(songA, songB) {
    // A detached sorter's questions are never shown or answered
    if (this.detached) return new Promise(() => {});
    return new Promise(resolve => {
      this.sortState.compareQueue.push({
        id: ++this.sortState.nextQuestionId, songA: songA, songB: songB, resolve: resolve
      });
      this.scheduleShow();
    });
  }

  /**
   * Show the queue on the next frame, once for any number of changes
   */
  scheduleShow() {
    if (this.showPending || this.detached) return;
    this.showPending = true;
    requestAnimationFrame(() => {
      this.showPending = false;
      this.showComparison();
    });
  }

  /**
   * The open questions to show: the first one, or the first `maxShown` when
   * showing all open questions at once
   */
  getShownComparisons() {
    const limit = this.showAll ? this.maxShown : 1;
    return this.sortState.compareQueue.slice(0, limit);
  }

  /**
   * Display the open comparisons for the user
   */
  showComparison() {
    if (this.sortState.compareQueue.length === 0) return;

    const comparison = this.sortState.compareQueue[0];
    this.shownId = comparison.id;
    this.DOM.btnA.textContent = comparison.songA;
    this.DOM.btnB.textContent = comparison.songB;
    this.onQueueChange?.(this.getShownComparisons(), this.sortState.compareQueue.length);
    this.updateProgressDisplay();
  }

  /**
   * Handle user option selection for the question with `id`, or the first
   * open question when no id is given
   */
  handleOption(selectedLeft, id = null) {
    const queue = this.sortState.compareQueue;
    const index = id === null ? 0 : queue.findIndex(c => c.id === id);
    if (index < 0 || index >= queue.length) return;

    const [comparison] = queue.splice(index, 1);
    // The person's first answer ends a resume's catching up
    this.resuming = false;
    this.sortState.lastAnswerAt = Date.now();
    comparison.resolve({selectedLeft: selectedLeft, type: 'decision'});
    this.scheduleShow();
  }

  /**
   * Answer the question on the two big buttons. Until the next question is
   * drawn they still show the one just answered, so a second click then
   * does nothing.
   */
  answerShown(selectedLeft) {
    if (this.shownId !== null) this.handleOption(selectedLeft, this.shownId);
  }

  /**
   * Record a preference decision
   */
  recordPreference(chosen, rejected, type = 'decision') {
    this.sortState.comparisons.completed++;

    const now = new Date();
    let elapsedTimeFormatted = " N/A  ";

    if (type === 'decision' && this.sortState.lastDecisionTimestamp) {
      const elapsedTime = now - this.sortState.lastDecisionTimestamp;
      const totalSeconds = Math.floor(elapsedTime / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      elapsedTimeFormatted = `${minutes}m:${seconds.toString().padStart(2, '0')}s`;
    }

    this.sortState.lastDecisionTimestamp = now;

    // A redo numbers its new answers after the last answer of the earlier rounds
    const number = this.redoFrom !== null && type === 'decision'
      ? this.redoFrom + ++this.redoAnswers
      : this.sortState.comparisons.completed;

    this.addToHistory({
      comparison: number,
      chosen: chosen,
      rejected: rejected,
      elapsedTime: elapsedTimeFormatted,
      type: type
    });
    if (type === 'decision') this.onSaveNeeded?.();
  }

  /**
   * Update the progress display
   */
  updateProgressDisplay() {
    // Floor, so 100% only shows once the last answer is in
    // A list of 0 or 1 songs has no questions (bestCase 0)
    const {completed: done, bestCase: best} = this.sortState.comparisons;
    const progressPercentage = best > 0 ? Math.floor((done / best) * 100) : 0;
    this.DOM.progress.textContent = `Progress: ${progressPercentage}% sorted`;
    if (this.DOM.progressBar) this.DOM.progressBar.value = progressPercentage;

    const {completed, bestCase, worstCase} = this.sortState.comparisons;
    const total = bestCase === worstCase ? `${bestCase}` : `${bestCase} to ${worstCase}`;
    // A redo counts its own questions, so the number matches the history,
    // where its answers follow the last answer of the earlier rounds
    const comparisonText = this.redoFrom !== null
      ? (this.showAll ? `Redo: ${this.redoAnswers} answered` : `Redo: question ${this.redoAnswers + 1}`)
      : this.showAll
      ? `${completed} done of ${total}`
      : `Comparison #${completed + 1} of ${total}`;

    if (this.DOM.comparison.textContent !== comparisonText) {
      this.DOM.comparison.textContent = comparisonText;
    }
  }

  /**
   * Get known preference between two songs
   */
  getKnownPreference(songA, songB) {
    const key = pairKey(songA, songB);
    const isReversed = songA >= songB;

    // The cache holds whether the first song of the key won, so the answer
    // is right whichever way round the pair is asked
    const answer = (firstWins) => ({selectedLeft: isReversed ? !firstWins : firstWins, type: 'infer'});

    if (this.cache.preferences.has(key)) {
      return answer(this.cache.preferences.get(key));
    }

    const directPrefs = this.getDirectPreferences();
    if (directPrefs.has(key)) {
      const firstWins = directPrefs.get(key).selectedLeft;
      this.cache.preferences.set(key, firstWins);
      return answer(firstWins);
    }

    const transitivePref = this.checkTransitivePreference(songA, songB);
    if (transitivePref.selectedLeft !== null) {
      const firstWins = isReversed ? !transitivePref.selectedLeft : transitivePref.selectedLeft;
      this.cache.preferences.set(key, firstWins);
      return answer(firstWins);
    }

    return {selectedLeft: null, type: null};
  }

  /**
   * Direct preferences as a Map, pairKey -> {selectedLeft: whether the first
   * song of the key won}. Kept in step with the history, not rebuilt.
   */
  getDirectPreferences() {
    return this.cache.direct;
  }

  /**
   * Add an entry to the history and to the known answers. An inferred entry
   * follows from the others, so it adds no path to the graph.
   */
  addToHistory(entry) {
    const {chosen, rejected, type} = entry;
    this.sortState.decisionHistory.push(entry);
    this.cache.direct.set(pairKey(chosen, rejected), {selectedLeft: chosen < rejected, type: 'direct'});
    if (type === 'infer') return;
    if (!this.cache.beats.has(chosen)) this.cache.beats.set(chosen, new Set());
    this.cache.beats.get(chosen).add(rejected);
    // A new decision or import can only add known answers, but cleared as
    // before in case one contradicts earlier answers
    this.cache.preferences.clear();
  }

  /**
   * Whether a chain of decisions leads from `winner` down to `loser`
   */
  beatsByChain(winner, loser) {
    const beats = this.cache.beats;
    const seen = new Set([winner]);
    const stack = [winner];
    while (stack.length > 0) {
      for (const next of beats.get(stack.pop()) ?? []) {
        if (next === loser) return true;
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return false;
  }

  /**
   * Check transitive preferences: a chain of decisions from one song to the other
   */
  checkTransitivePreference(songA, songB) {
    if (this.beatsByChain(songA, songB)) return {selectedLeft: true, type: 'infer'};
    if (this.beatsByChain(songB, songA)) return {selectedLeft: false, type: 'infer'};
    return {selectedLeft: null, type: null};
  }

  /**
   * Stop showing this sorter's questions, for a restart mid-sort
   */
  detach() {
    this.detached = true;
    this.onQueueChange = null;
    this.onSaveNeeded = null;
    this.sortState.compareQueue = [];
    this.shownId = null;
  }

  /**
   * Reset sorting state
   */
  resetState() {
    this.sortState.comparisons.completed = 0;
    this.sortState.order = [];
    this.sortState.lastAnswerAt = null;
    this.resuming = false;
    this.redoFrom = null;
    this.redoAnswers = 0;
    this.importedDuringRedo = false;
    this.replay.clear();
    this.sortState.decisionHistory = [];
    this.sortState.compareQueue = [];
    this.sortState.lastDecisionTimestamp = null;
    this.shownId = null;
    this.invalidateCaches();
  }

  /**
   * Rebuild the known answers from the history
   */
  invalidateCaches() {
    this.cache.preferences.clear();
    this.cache.direct.clear();
    this.cache.beats.clear();
    const history = this.sortState.decisionHistory;
    this.sortState.decisionHistory = [];
    for (const entry of history) this.addToHistory(entry);
  }

  /**
   * Add imported decision
   */
  addImportedDecision(decision) {
    this.pushImport(decision);
    if (this.redoFrom !== null) this.importedDuringRedo = true;
    this.resuming = false;
    this.sortState.lastAnswerAt = Date.now();
    this.onSaveNeeded?.();
  }

  pushImport(decision) {
    this.addToHistory({
      comparison: "X", chosen: decision.chosen, rejected: decision.rejected, elapsedTime: null, type: 'import'
    });
  }

  /**
   * What a later visit needs to carry on: the song order, the imported
   * decisions and the person's own answers. Answers worked out from those
   * are left out, since the sort works them out again.
   */
  getSnapshot() {
    const history = this.sortState.decisionHistory;
    const {completed, bestCase} = this.sortState.comparisons;
    return {
      order: [...this.sortState.order],
      imports: history.filter(d => d.comparison === 'X').map(d => [d.chosen, d.rejected]),
      decisions: history.filter(d => d.type === 'decision').map(d => [d.chosen, d.rejected]),
      // When the person last answered or imported, not when this was saved
      lastAnswerAt: this.sortState.lastAnswerAt ?? Date.now(),
      percent: bestCase > 0 ? Math.min(99, Math.floor(completed / bestCase * 100)) : 0
    };
  }

  /**
   * After an import, answer every open question the imported decisions settle
   */
  checkCurrentComparison() {
    const queue = this.sortState.compareQueue;
    if (!queue || queue.length === 0) return;

    for (const comparison of [...queue]) {
      const pref = this.getKnownPreference(comparison.songA, comparison.songB);
      if (pref.selectedLeft === null) continue;

      queue.splice(queue.indexOf(comparison), 1);
      comparison.resolve({selectedLeft: null, type: 'import'});
    }
    this.scheduleShow();
  }

  /**
   * Get decision history
   */
  getDecisionHistory() {
    return this.sortState.decisionHistory;
  }
}