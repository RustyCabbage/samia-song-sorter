import BaseSorter from './BaseSorter.js';

const floorLog2 = (x) => 31 - Math.clz32(x);
const ceilLog2 = (x) => (x <= 1 ? 0 : 32 - Math.clz32(x - 1));

/**
 * Merge-Insertion Sort (Ford-Johnson algorithm) implementation extending BaseSorter
 */
export default class MergeInsertionSorter extends BaseSorter {
  constructor() {
    super();
    this.jacobsthalNumbers = [1, 1, 3, 5, 11, 21, 43, 85, 171];
    this.insertionGroups = [2, 2, 6, 10, 22, 42, 86, 170, 342];
  }

  /**
   * Main sort implementation for merge-insertion sort
   */
  async sort(songs) {
    const result = await this.mergeInsertionSort(songs);
    return result.reverse(); // Return in descending order
  }

  /**
   * Calculate worst case comparisons for merge-insertion sort
   */
  calculateWorstCase(n) {
    // 0 or 1 songs: nothing to ask (the formula gives NaN for 0)
    if (n < 2) return 0;
    const z = (3 * n) / 4;
    const term1 = n * Math.ceil(Math.log2(z));
    const term2 = Math.floor(2 ** Math.floor(Math.log2(8 * z)) / 3);
    const term3 = Math.floor(Math.log2(8 * z) / 2);
    return term1 - term2 + term3;
  }

  /**
   * Calculate best case comparisons for merge-insertion sort
   */
  calculateBestCase(n) {
    return this.F(n) + this.G(n);
  }

  /**
   * Main merge-insertion sort function.
   *
   * `arr` holds songs or promises of songs. A pair is asked as soon as both
   * of its songs are known, so every pairing question that does not wait on
   * another answer is open at once, including pairings of winners in the
   * deeper rounds. The questions asked are the same as in a one-at-a-time
   * run; only the order they can be answered in changes.
   */
  async mergeInsertionSort(arr, depth = 0) {
    if (arr.length <= 1) {
      return Promise.all(arr);
    }

    // Steps 1 and 2: pair the songs and compare each pair when both are known
    const pairTasks = [];
    for (let i = 0; i < arr.length - 1; i += 2) {
      pairTasks.push((async () => {
        const [songA, songB] = await Promise.all([arr[i], arr[i + 1]]);
        const pref = await this.doComparison(songA, songB);
        this.recordPreference(pref.chosen, pref.rejected, pref.type);
        return [pref.chosen, pref.rejected];
      })());
    }

    // Step 3: recursively sort the larger elements, starting on each as soon
    // as its pair is decided
    const largerElements = pairTasks.map(task => task.then(([chosen]) => chosen));
    const sortedLargerElements = await this.mergeInsertionSort(largerElements, depth + 1);

    const orderedPairs = new Map(await Promise.all(pairTasks));
    const unpaired = arr.length % 2 === 1 ? await arr[arr.length - 1] : null;

    // Prepare the result array with sorted larger elements
    const result = [...sortedLargerElements];

    // Step 4: Insert the element paired with the smallest element
    result.unshift(orderedPairs.get(result[0]));

    // Step 5: Insertion phase
    const remainingElements = [];
    for (let i = 1; i < sortedLargerElements.length; i++) {
      const smallerElement = orderedPairs.get(sortedLargerElements[i]);
      remainingElements.push(smallerElement);
    }

    if (unpaired !== null) {
      remainingElements.push(unpaired);
    }

    if (remainingElements.length === 0) {
      return result;
    }

    // Calculate insertion groups and reorder elements
    const insertionGroups = this.calculateInsertionGroups(remainingElements.length);
    const reorderedElements = this.reorderForInsertion(remainingElements, insertionGroups);

    // Create reverse map for finding larger elements
    const orderedPairsReversed = new Map();
    orderedPairs.forEach((value, key) => {
      orderedPairsReversed.set(value, key);
    });

    // Insert each element using binary search
    let groupIndex = 0;
    let currentGroupCount = 0;

    for (const elem of reorderedElements) {
      currentGroupCount++;
      const isFirstInGroup = currentGroupCount === 1;
      const isFullGroup = insertionGroups[groupIndex] === this.insertionGroups[groupIndex];
      const isLastInGroup = currentGroupCount === insertionGroups[groupIndex];

      let subsequenceOfS = [...result];
      const largerElement = orderedPairsReversed.get(elem);
      if (largerElement !== undefined) {
        const index = result.indexOf(largerElement);
        subsequenceOfS = result.slice(0, index);
      }

      // The starting estimates count an insertion in group g (from 0) as
      // g + 1 to g + 2 questions, or exactly g + 2 for the first insertion
      // of a full group (see G). getInsertionIndex narrows that range.
      const assumed = {
        min: groupIndex + 1 + (isFirstInGroup && isFullGroup ? 1 : 0),
        max: groupIndex + 2
      };
      const index = await this.getInsertionIndex(subsequenceOfS, elem, assumed);
      result.splice(index, 0, elem);

      if (isLastInGroup) {
        groupIndex++;
        currentGroupCount = 0;
      }
    }
    return result;
  }

  /**
   * Get insertion index through binary search.
   *
   * `assumed` is the question range the current estimates hold for this
   * insertion. Before each question, and once at the end, the range is
   * replaced by the exact range still possible, so that bestCase and
   * worstCase always bracket the final count and meet when sorting ends.
   */
  async getInsertionIndex(arr, elem, assumed) {
    let left = 0;
    let right = arr.length - 1;
    let asked = 0;
    let range = assumed;

    const narrow = () => {
      // A binary search over s items takes floor(log2(s + 1)) or
      // ceil(log2(s + 1)) more questions.
      const s = right - left + 1;
      const next = {min: asked + floorLog2(s + 1), max: asked + ceilLog2(s + 1)};
      this.sortState.comparisons.bestCase += next.min - range.min;
      this.sortState.comparisons.worstCase -= range.max - next.max;
      range = next;
    };

    while (left <= right) {
      narrow();
      const mid = Math.floor((left + right) / 2);
      const pref = await this.doComparison(arr[mid], elem);
      asked++;

      this.recordPreference(pref.chosen, pref.rejected, pref.type);

      if (pref.selectedLeft) {
        right = mid - 1;
      } else {
        left = mid + 1;
      }
    }
    narrow();
    return left;
  }

  /**
   * Get or compute Jacobsthal number at index n
   */
  getJacobsthalNumber(n) {
    while (this.jacobsthalNumbers.length <= n) {
      const len = this.jacobsthalNumbers.length;
      const next = this.jacobsthalNumbers[len - 1] + 2 * this.jacobsthalNumbers[len - 2];
      this.jacobsthalNumbers.push(next);
      this.insertionGroups.push(next * 2);
    }
    return this.jacobsthalNumbers[n];
  }

  /**
   * Calculate insertion groups using cached Jacobsthal numbers
   */
  calculateInsertionGroups(numElements) {
    const groups = [];
    let remainingElements = numElements;
    let insertionGroupIndex = 0;

    while (remainingElements > 0) {
      if (insertionGroupIndex > this.jacobsthalNumbers.length - 1) {
        this.getJacobsthalNumber(insertionGroupIndex);
      }

      const groupSize = Math.min(this.insertionGroups[insertionGroupIndex], remainingElements);
      groups.push(groupSize);
      remainingElements -= groupSize;
      insertionGroupIndex++;
    }
    return groups;
  }

  /**
   * Reorder elements for insertion according to the Ford-Johnson sequence
   */
  reorderForInsertion(elements, groups) {
    const result = [];
    let startIndex = 0;

    for (const groupSize of groups) {
      const group = elements.slice(startIndex, startIndex + groupSize);
      result.push(...group.reverse());
      startIndex += groupSize;
    }
    return result;
  }

  /**
   * Computes F(n) = F(⌊n/2⌋) + ⌊n/2⌋
   */
  F(n) {
    let total = 0;
    while (n > 1) {
      n = Math.floor(n / 2);
      total += n;
    }
    return total;
  }

  /**
   * Calculate the number of insertion comparisons in the best case
   */
  G(n) {
    if (n <= 2) {
      return 0;
    }

    const numInsertions = Math.floor((n - 1) / 2);
    const decomposition = this.calculateInsertionGroups(numInsertions);

    let numComparisons = 0;
    for (let i = 0; i < decomposition.length; i++) {
      numComparisons += decomposition[i] * (i + 1);
    }

    numComparisons += (decomposition.slice(-2).reduce((a, b) => a + b, 0) === 2 ** decomposition.length)
      ? decomposition.length
      : (decomposition.length - 1);

    return this.G(Math.floor(n / 2)) + numComparisons;
  }
}