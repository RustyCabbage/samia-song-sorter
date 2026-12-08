import BaseSorter from './BaseSorter.js';

/**
 * Merge Sort implementation extending BaseSorter
 */
export default class MergeSorter extends BaseSorter {
  constructor() {
    super();
  }

  /**
   * Main sort implementation for merge sort
   */
  async sort(songs) {
    if (songs.length <= 1) return [...songs];
    const root = this.buildMergeTree(songs.map(song => SongStream.of(song)));
    const result = [];
    while (result.length < root.size) {
      await root.peek();
      result.push(root.take());
    }
    return result;
  }

  /**
   * Calculate worst case comparisons for merge sort
   */
  calculateWorstCase(n) {
    // 0 or 1 songs: nothing to ask (the formula gives NaN for 0)
    if (n < 2) return 0;
    return n * Math.ceil(Math.log2(n)) - 2 ** Math.ceil(Math.log2(n)) + 1;
  }

  /**
   * Calculate best case comparisons for merge sort
   */
  calculateBestCase(n) {
    let total = 0;
    for (let size = 1; size < n; size *= 2) {
      const fullMerges = Math.floor(n / (2 * size));
      const rem = n % (2 * size);
      const partial = Math.max(0, rem - size);
      total += size * fullMerges + partial;
    }
    return total;
  }

  /**
   * Build the same merge tree as a level-by-level merge sort (an odd list
   * left over in a level moves to the front of the next level) and start
   * every merge at once. Each merge passes its songs on as soon as it has
   * placed them, so a merge in the next level can ask about the top songs
   * of its two lists before the lists below are finished. The questions
   * asked are the same as merging one list at a time.
   */
  buildMergeTree(streams) {
    while (streams.length > 1) {
      const next = [];
      for (let i = 0; i < streams.length; i += 2) {
        if (i + 1 < streams.length) {
          const out = new SongStream(streams[i].size + streams[i + 1].size);
          this.merge(streams[i], streams[i + 1], out);
          next.push(out);
        } else {
          next.unshift(streams[i]);
        }
      }
      streams = next;
    }
    return streams[0];
  }

  /**
   * Merge two sorted streams into `out` with user input
   */
  async merge(left, right, out) {
    let leftIndex = 0;
    let rightIndex = 0;

    while (leftIndex < left.size && rightIndex < right.size) {
      const [songA, songB] = await Promise.all([left.peek(), right.peek()]);

      const pref = await this.doComparison(songA, songB);
      this.recordPreference(pref.chosen, pref.rejected, pref.type);
      this.updateMergeSortEstimates(pref.selectedLeft, left.size - (leftIndex + 1), right.size - (rightIndex + 1));

      if (pref.selectedLeft) {
        out.push(left.take());
        leftIndex++;
      } else {
        out.push(right.take());
        rightIndex++;
      }
    }

    for (const [stream, count] of [[left, left.size - leftIndex], [right, right.size - rightIndex]]) {
      for (let i = 0; i < count; i++) {
        await stream.peek();
        out.push(stream.take());
      }
    }
  }

  /**
   * Update the best and the worst case estimates based on user selection for merge sort
   */
  updateMergeSortEstimates(selectedLeft, leftIndexFromRight, rightIndexFromRight) {
    if (leftIndexFromRight === rightIndexFromRight) {
      return;
    }

    if (selectedLeft) {
      if (leftIndexFromRight > rightIndexFromRight) {
        this.sortState.comparisons.bestCase++;
      } else if (leftIndexFromRight === 0 && rightIndexFromRight > 0) {
        this.sortState.comparisons.worstCase -= rightIndexFromRight;
      }
    } else if (rightIndexFromRight > leftIndexFromRight) {
        this.sortState.comparisons.bestCase++;
    } else if (rightIndexFromRight === 0 && leftIndexFromRight > 0) {
        this.sortState.comparisons.worstCase -= leftIndexFromRight
    }
  }
}

/**
 * A sorted list that fills in over time. `size` is its final length.
 */
class SongStream {
  constructor(size) {
    this.size = size;
    this.items = [];
    this.position = 0;
    this.waiters = [];
  }

  static of(song) {
    const stream = new SongStream(1);
    stream.items.push(song);
    return stream;
  }

  push(song) {
    this.items.push(song);
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(resolve => resolve());
  }

  /** The next song not yet taken, once it is known */
  async peek() {
    while (this.position >= this.items.length) {
      await new Promise(resolve => this.waiters.push(resolve));
    }
    return this.items[this.position];
  }

  take() {
    return this.items[this.position++];
  }
}
