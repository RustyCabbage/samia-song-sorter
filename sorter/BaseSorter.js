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
 * Shared by both sorters: the question queue, known answers, history and
 * progress text. Subclasses supply sort() and the best and worst cases.
 */
export default class BaseSorter {
  constructor() {
    this.sortState = {
      comparisons: {completed: 0, worstCase: 0, bestCase: 0},
      decisionHistory: [],
      compareQueue: [],
      // The person's own answers, [chosen, rejected], in the order given. The
      // history can differ: a resume gives answers again in question order
      answers: [],
      // pairKey of the answers the timer picked at random
      random: new Set(),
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
    // The answers a redo started from, for an undo part-way through it
    this.redoKept = [];
    // pairKey of the answer just undone: its question is shown first
    this.firstKey = null;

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

  async sort(songs) {
    throw new Error("sort() method must be implemented by subclass");
  }

  calculateWorstCase(n) {
    throw new Error("calculateWorstCase() method must be implemented by subclass");
  }

  calculateBestCase(n) {
    throw new Error("calculateBestCase() method must be implemented by subclass");
  }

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
      this.sortState.answers = [...saved.decisions];
      this.markRandom(saved.random);
      if (saved.first) this.firstKey = pairKey(...saved.first);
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
   * An undo also passes `redo.imports` and `redo.answers`, the imports and
   * the answers this redo already has, and `redo.first`, the undone one.
   */
  async startRedo(redo) {
    this.resetState();
    const order = [...redo.order];
    this.keepAnswers(order, redo.kept);
    this.redoKept = redo.kept;
    this.redoFrom = redo.numberFrom;
    this.redoAnswers = 0;
    if (redo.answers) {
      this.resuming = true;
      for (const [chosen, rejected] of redo.imports) this.pushImport({chosen, rejected});
      this.importedDuringRedo = redo.imports.length > 0;
      for (const [chosen, rejected] of redo.answers) this.replay.set(pairKey(chosen, rejected), chosen);
      this.sortState.answers = [...redo.answers];
      this.markRandom(redo.random);
      if (redo.first) this.firstKey = pairKey(...redo.first);
    }

    this.sortState.comparisons.worstCase = this.calculateWorstCase(order.length);
    this.sortState.comparisons.bestCase = this.calculateBestCase(order.length);

    return await this.sort(order);
  }

  /**
   * Take up a finished sort's song order and the answers still trusted,
   * without sorting: what the results screen needs after a reload
   * (restoreSorter), and where a redo starts from
   */
  keepAnswers(order, kept) {
    this.sortState.order = [...order];
    for (const d of kept) {
      // Answers the sorter worked out are not kept: after a drop they may
      // no longer follow from the rest, and a redo works them out again
      if (d.type === 'infer') continue;
      this.addToHistory({
        comparison: d.comparison, chosen: d.chosen, rejected: d.rejected, elapsedTime: d.elapsedTime ?? null, type: d.type,
        ...(d.random && {random: true})
      });
    }
  }

  markRandom(pairs = []) {
    for (const [chosen, rejected] of pairs) this.sortState.random.add(pairKey(chosen, rejected));
  }

  /**
   * The answer for one pair: a saved one on resume, a known one, or the
   * person's own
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

    // An import settled this open question (checkCurrentComparison)
    if (pref.selectedLeft === null && pref.type === 'import') {
      pref = this.getKnownPreference(songA, songB);
      this.sortState.inferCount++;
    }

    const chosen = pref.selectedLeft ? songA : songB;
    const rejected = pref.selectedLeft ? songB : songA;

    // Toast only answers worked out after an import (with several questions
    // open, others can add to the count while this one waits). Not while a
    // resume gives back saved answers: those toasts were shown the first
    // time. Not in a redo, where they come from kept answers, unless
    // something was imported during it.
    if (pref.type !== 'decision' && this.sortState.inferCount > 0 && !this.resuming &&
      (this.redoFrom === null || this.importedDuringRedo)) {
      notificationManager.showNotification(`Inferred ${this.sortState.inferCount} comparison${this.sortState.inferCount === 1 ? '' : 's'} from import.`);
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
      const question = {id: ++this.sortState.nextQuestionId, songA: songA, songB: songB, resolve: resolve};
      if (this.firstKey !== null && pairKey(songA, songB) === this.firstKey) {
        this.firstKey = null;
        this.sortState.compareQueue.unshift(question);
      } else {
        this.sortState.compareQueue.push(question);
      }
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
   * Show the open questions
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
  handleOption(selectedLeft, id = null, random = false) {
    const queue = this.sortState.compareQueue;
    const index = id === null ? 0 : queue.findIndex(c => c.id === id);
    if (index < 0 || index >= queue.length) return;

    const [comparison] = queue.splice(index, 1);
    // The person's first answer ends a resume's catching up
    this.resuming = false;
    this.sortState.lastAnswerAt = Date.now();
    const {songA, songB} = comparison;
    this.sortState.answers.push(selectedLeft ? [songA, songB] : [songB, songA]);
    // Asked again after an undo, an answer given by hand loses the mark
    if (random) this.sortState.random.add(pairKey(songA, songB));
    else this.sortState.random.delete(pairKey(songA, songB));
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
      type: type,
      ...(type === 'decision' && this.sortState.random.has(pairKey(chosen, rejected)) && {random: true})
    });
    if (type === 'decision') this.onSaveNeeded?.();
  }

  updateProgressDisplay() {
    // Floor, so 100% only shows once the last answer is in
    // A list of 0 or 1 songs has no questions (bestCase 0)
    const {completed: done, bestCase: best} = this.sortState.comparisons;
    const progressPercentage = best > 0 ? Math.floor((done / best) * 100) : 0;
    this.DOM.progress.textContent = `${progressPercentage}% sorted`;
    if (this.DOM.progressBar) this.DOM.progressBar.value = progressPercentage;

    const {completed, bestCase, worstCase} = this.sortState.comparisons;
    const total = bestCase === worstCase ? `${bestCase}` : `${bestCase} to ${worstCase}`;
    // A redo counts its own questions, so the number matches the history,
    // where its answers follow the last answer of the earlier rounds
    const comparisonText = this.redoFrom !== null
      ? (this.showAll ? `Redo: ${this.redoAnswers} answered` : `Redo: question ${this.redoAnswers + 1}`)
      : this.showAll
      ? `${completed} of ${total} done`
      : `Comparison #${completed + 1} of ${total}`;

    if (this.DOM.comparison.textContent !== comparisonText) {
      this.DOM.comparison.textContent = comparisonText;
    }
  }

  /**
   * The answer the history already gives for a pair, or selectedLeft null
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

  resetState() {
    this.sortState.comparisons.completed = 0;
    this.sortState.order = [];
    this.sortState.lastAnswerAt = null;
    this.resuming = false;
    this.redoFrom = null;
    this.redoAnswers = 0;
    this.importedDuringRedo = false;
    this.redoKept = [];
    this.firstKey = null;
    this.sortState.answers = [];
    this.sortState.random.clear();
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
   * The person's answers that are in the history, in the order given
   */
  getAnswers() {
    const recorded = new Set(this.sortState.decisionHistory
      .filter(d => d.type === 'decision').map(d => pairKey(d.chosen, d.rejected)));
    return this.sortState.answers.filter(([chosen, rejected]) => recorded.has(pairKey(chosen, rejected)));
  }

  /**
   * What a later visit needs to carry on: the song order, the imported
   * decisions and the person's own answers. Answers worked out from those
   * are left out, since the sort works them out again.
   */
  getSnapshot() {
    const history = this.sortState.decisionHistory;
    const {completed, bestCase} = this.sortState.comparisons;
    const random = history.filter(d => d.random).map(d => [d.chosen, d.rejected]);
    return {
      order: [...this.sortState.order],
      imports: history.filter(d => d.comparison === 'X').map(d => [d.chosen, d.rejected]),
      decisions: this.getAnswers(),
      ...(random.length > 0 && {random}),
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

  getDecisionHistory() {
    return this.sortState.decisionHistory;
  }
}