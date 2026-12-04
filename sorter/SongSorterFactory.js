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
  async startSorting(songs, shuffle = false, useMergeInsertion = false, view = {}) {
    const sorter = this.createSorter(useMergeInsertion);
    sorter.showAll = Boolean(view.showAll);
    if (view.maxShown) sorter.maxShown = view.maxShown;
    sorter.onQueueChange = view.onQueueChange ?? null;
    return await sorter.startSorting(songs, shuffle);
  }

  stop() {
    this.currentSorter?.detach();
  }

  handleOption(selectedLeft, id = null) {
    if (this.currentSorter) {
      this.currentSorter.handleOption(selectedLeft, id);
    }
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

// Named exports for individual methods (maintains backward compatibility)
export const createSorter = (useMergeInsertion = false) => songSorterFactory.createSorter(useMergeInsertion);
export const startSorting = (songs, shuffle = false, useMergeInsertion = false, view = {}) => songSorterFactory.startSorting(songs, shuffle, useMergeInsertion, view);
export const handleOption = (selectedLeft, id = null) => songSorterFactory.handleOption(selectedLeft, id);
export const getDecisionHistory = () => songSorterFactory.getDecisionHistory();
export const addImportedDecision = (decision) => songSorterFactory.addImportedDecision(decision);
export const checkCurrentComparison = () => songSorterFactory.checkCurrentComparison();

// Default export of the singleton instance
export default songSorterFactory;