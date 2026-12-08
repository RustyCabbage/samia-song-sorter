import MergeSorter from './MergeSorter.js';
import MergeInsertionSorter from './MergeInsertionSorter.js';

/**
 * Factory class for creating sorting instances and managing the public API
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
   * The current sort as SavedSort.js stores it
   */
  getSnapshot() {
    if (!this.currentSorter) return null;
    return {
      ...this.currentSorter.getSnapshot(),
      mergeInsertion: this.currentSorter instanceof MergeInsertionSorter
    };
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

// Create and export singleton instance
export const songSorterFactory = new SongSorterFactory();

// Named exports used by ImportExportManager.js
export const getDecisionHistory = () => songSorterFactory.getDecisionHistory();
export const addImportedDecision = (decision) => songSorterFactory.addImportedDecision(decision);
export const checkCurrentComparison = () => songSorterFactory.checkCurrentComparison();

// Default export of the singleton instance
export default songSorterFactory;