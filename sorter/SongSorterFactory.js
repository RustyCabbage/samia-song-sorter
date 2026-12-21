import MergeSorter from './MergeSorter.js';
import MergeInsertionSorter from './MergeInsertionSorter.js';
import {countRedoQuestions} from './FixMistakes.js';

/**
 * Makes the sorter for each sort; the page reaches the sorter only through this
 */
export class SongSorterFactory {
  constructor() {
    this.currentSorter = null;
  }

  createSorter(useMergeInsertion = false) {
    this.currentSorter?.detach();
    if (useMergeInsertion) {
      this.currentSorter = new MergeInsertionSorter();
    } else {
      this.currentSorter = new MergeSorter();
    }
    return this.currentSorter;
  }

  /**
   * `view.showAll` shows every open question (up to `view.maxShown`) at once;
   * `view.onQueueChange(shown, openCount)` is called whenever they change.
   */
  async startSorting(songs, shuffle = false, useMergeInsertion = false, view = {}, saved = null) {
    const sorter = this.createSorter(useMergeInsertion);
    sorter.showAll = Boolean(view.showAll);
    if (view.maxShown) sorter.maxShown = view.maxShown;
    sorter.onQueueChange = view.onQueueChange ?? null;
    sorter.onSaveNeeded = view.onSaveNeeded ?? null;
    return await sorter.startSorting(songs, shuffle, saved);
  }

  /**
   * Carry on a saved sort (see SavedSort.js) with the sorter it started with
   */
  async resumeSorting(saved, view = {}) {
    return await this.startSorting(saved.order, false, saved.mergeInsertion, view, saved);
  }

  /**
   * Bring back the sorter of a finished, stored sort (see SavedSort.js) with
   * its song order and kept answers, so the history can be copied and fixed
   */
  restoreSorter(order, useMergeInsertion, kept) {
    this.createSorter(useMergeInsertion).keepAnswers(order, kept);
  }

  /**
   * Sort again with only the answers in `kept` (see FixMistakes.js), using
   * the same sorter and song order as the finished sort. Not saved part-way:
   * the page stores the ranking when the redo ends.
   */
  async redoSorting(kept, numberFrom, view = {}) {
    const previous = this.currentSorter;
    const order = previous.sortState.order;
    const sorter = this.createSorter(previous instanceof MergeInsertionSorter);
    sorter.showAll = Boolean(view.showAll);
    if (view.maxShown) sorter.maxShown = view.maxShown;
    sorter.onQueueChange = view.onQueueChange ?? null;
    return await sorter.startRedo({order, kept, numberFrom});
  }

  /**
   * {min, max} questions a redo with `kept` asks, answered from each model
   * ranking. Runs on spare sorters, so the current one is untouched.
   */
  async estimateRedo(kept, models) {
    const SorterClass = this.currentSorter.constructor;
    return await countRedoQuestions(() => new SorterClass(), this.getOrder(), kept, models);
  }

  isMergeInsertion() {
    return this.currentSorter instanceof MergeInsertionSorter;
  }

  getOrder() {
    return this.currentSorter ? [...this.currentSorter.sortState.order] : [];
  }

  /**
   * The current sort as SavedSort.js stores it
   */
  getSnapshot() {
    if (!this.currentSorter) return null;
    return {
      ...this.currentSorter.getSnapshot(),
      mergeInsertion: this.currentSorter instanceof MergeInsertionSorter
    };
  }

  /**
   * Switch between one question at a time and the list of open questions
   * while a sort runs. The answers and the queue stay as they are.
   */
  setShowAll(showAll) {
    const sorter = this.currentSorter;
    if (!sorter || sorter.detached) return;
    sorter.showAll = Boolean(showAll);
    sorter.showComparison();
  }

  stop() {
    this.currentSorter?.detach();
  }

  handleOption(selectedLeft, id = null) {
    if (this.currentSorter) {
      this.currentSorter.handleOption(selectedLeft, id);
    }
  }

  /**
   * Answer the question on the two big buttons (one-question mode)
   */
  answerShown(selectedLeft) {
    this.currentSorter?.answerShown(selectedLeft);
  }

  getDecisionHistory() {
    return this.currentSorter ? this.currentSorter.getDecisionHistory() : [];
  }

  addImportedDecision(decision) {
    if (this.currentSorter) {
      this.currentSorter.addImportedDecision(decision);
    }
  }

  checkCurrentComparison() {
    if (this.currentSorter) {
      this.currentSorter.checkCurrentComparison();
    }
  }
}

export const songSorterFactory = new SongSorterFactory();

// Named exports used by ImportExportManager.js
export const getDecisionHistory = () => songSorterFactory.getDecisionHistory();
export const addImportedDecision = (decision) => songSorterFactory.addImportedDecision(decision);
export const checkCurrentComparison = () => songSorterFactory.checkCurrentComparison();

export default songSorterFactory;