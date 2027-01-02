// One tracker per stream. Finalize missing IDs after the reorder window.
class SequenceTracker {
  constructor(window = 64) {
    this.window = window;
    this.pending = new Map();
    this.seen = new Set();
    this.confirmed = this.late = this.duplicates = this.received = this.resets = 0;
  }
  get missing() { return this.confirmed + this.pending.size; }
  push(seq, time, bin = {}) {
    if (seq == null) return 'unknown';
    if (this.high != null && time != null && this.time != null && time < this.time - 1.5) {
      this.resets++;
      this.high = undefined;
      this.seen.clear();
      this.pending.clear();
    }
    if (this.high == null) {
      this.high = seq;
      this.time = time;
      this.seen.add(seq);
      return 'start';
    }
    const delta = (seq - this.high + 65536) % 65536;
    if (delta === 0 || this.seen.has(seq)) {
      this.duplicates++;
      return 'duplicate';
    }
    if (delta >= 32768 || (time != null && this.time != null && time <= this.time)) {
      const skipped = this.pending.get(seq);
      if (skipped) {
        skipped.skipped--;
        this.pending.delete(seq);
        this.seen.add(seq);
        this.received++;
      }
      this.late++;
      return skipped ? 'recovered' : 'late';
    }
    for (const k of this.pending.keys()) {
      if ((seq-k+65536)%65536 > this.window) {
        this.confirmed++;
        this.pending.delete(k);
      }
    }
    for (const k of this.seen) if ((seq-k+65536)%65536 > this.window) this.seen.delete(k);
    bin.skipped = delta-1;
    this.confirmed += Math.max(0, delta-1-this.window);
    for (let d=1; d<=Math.min(delta-1,this.window); d++) this.pending.set((seq-d+65536)%65536,bin);
    this.high = seq;
    this.time = time;
    this.seen.add(seq);
    this.received++;
    return delta > 1 ? 'gap' : 'received';
  }
}
export default SequenceTracker;
