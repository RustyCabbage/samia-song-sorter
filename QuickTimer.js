// The optional countdown on each question: when it runs out, one of the two
// songs is picked at random. No DOM, so tests run it in Node.

export const STREAK_LIMIT = 3;
const TICK_MS = 100;
// The most one tick takes off, so a computer waking from sleep does not
// count the time asleep
const MAX_STEP_MS = 1000;

export class QuickTimer {
  /**
   * `onExpire(id)` picks for question `id`; `onChange()` redraws. `clock`
   * replaces the real time in tests.
   */
  constructor({onExpire, onChange = () => {}, clock = {}}) {
    this.onExpire = onExpire;
    this.onChange = onChange;
    this.clock = {
      now: () => performance.now(),
      start: (fn, ms) => setInterval(fn, ms),
      stop: (handle) => clearInterval(handle),
      ...clock
    };
    this.seconds = 0;
    this.questionId = null;
    this.left = 0;
    // Why the countdown stands still: 'paused' (the button), 'stopped' (too
    // many random picks in a row), or anything the page passes to hold()
    this.holds = new Set();
    this.streak = 0;
    this.handle = null;
    this.last = 0;
  }

  get running() {
    return this.seconds > 0 && this.questionId !== null && this.holds.size === 0;
  }

  /** 0 turns the timer off. The open question gets the whole time. */
  setSeconds(seconds) {
    this.seconds = seconds;
    this.left = seconds * 1000;
    if (seconds === 0) {
      this.holds.delete('paused');
      this.holds.delete('stopped');
      this.streak = 0;
    }
    this.update();
  }

  /** The question on screen. A new one starts with the whole time. */
  show(id) {
    if (id !== this.questionId) {
      this.questionId = id;
      this.left = this.seconds * 1000;
    }
    this.update();
  }

  /** The person answered: the run of random picks is over */
  answered() {
    this.streak = 0;
    this.questionId = null;
    this.holds.delete('paused');
    this.holds.delete('stopped');
    this.update();
  }

  hold(reason, on) {
    // Time up to now counts before the countdown stops
    if (on && this.running) this.tick();
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.update();
  }

  /** A new sort, an undo or leaving the screen. Holds set by the page stay. */
  reset() {
    this.questionId = null;
    this.streak = 0;
    this.holds.delete('paused');
    this.holds.delete('stopped');
    this.update();
  }

  /** Start or stop ticking to match the state, then redraw */
  update() {
    if (this.running && this.handle === null) {
      this.last = this.clock.now();
      this.handle = this.clock.start(() => this.tick(), TICK_MS);
    } else if (!this.running && this.handle !== null) {
      this.clock.stop(this.handle);
      this.handle = null;
    }
    this.onChange();
  }

  tick() {
    if (!this.running) return;
    const now = this.clock.now();
    this.left -= Math.min(now - this.last, MAX_STEP_MS);
    this.last = now;
    if (this.left > 0) {
      this.onChange();
      return;
    }
    const id = this.questionId;
    this.questionId = null;
    this.left = 0;
    if (++this.streak >= STREAK_LIMIT) this.holds.add('stopped');
    this.update();
    this.onExpire(id);
  }
}
