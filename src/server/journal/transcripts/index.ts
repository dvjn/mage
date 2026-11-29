// What a thread reads as, as other subsystems reach it: its transcript folded from the log, the
// branch and row helpers its history is read with, and the words a failure is told in.

export { keptFrom, latestCompaction, readOf, tokensOf, wholeWhereRead } from "./compaction.ts";
export { connectionOf, failureSentence } from "./failure-text.ts";
export {
  changedSomething,
  cutBefore,
  cutThrough,
  dropped,
  othersPast,
  rowActions,
  versionsOf,
} from "./history.ts";
export type { Abilities, Source } from "./history.ts";
export { createTranscripts } from "./transcripts.ts";
export type { Transcripts } from "./transcripts.ts";
