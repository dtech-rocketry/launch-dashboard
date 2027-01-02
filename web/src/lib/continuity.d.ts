export default class SequenceTracker {
  pending: Map<number,unknown>;
  confirmed:number; late:number; duplicates:number; resets:number; received:number; missing:number;
  push(seq:number|undefined,time:number|null,bin:{skipped:number}):string;
}
