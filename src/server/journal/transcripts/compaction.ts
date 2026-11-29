// What the agent reads of a thread its compactions cut: where the latest cut falls and what is read
// from there, as plain reads of its rows. Writing the summary stays with the run that compacts.

import { asksToCompact, type CompactionRow, type TranscriptRow } from "@/shared/transcript.ts";

// About how many tokens the text is, at four characters to a token.
export function tokensOf(text: string) {
  return Math.ceil(text.length / 4);
}

// The thread's latest compaction, if any.
export function latestCompaction(rows: readonly TranscriptRow[]) {
  return rows.findLast((row): row is CompactionRow => row.kind === "compaction") ?? null;
}

// The index of the first row the agent reads word for word: the one its latest compaction kept
// from, or the first.
export function keptFrom(rows: readonly TranscriptRow[]) {
  const compaction = latestCompaction(rows);
  if (!compaction) return 0;
  const index = rows.findIndex((row) => row.seq >= compaction.firstKeptSeq);
  return index === -1 ? rows.length : index;
}

// The rows with those the agent reads word for word made whole by `whole`, which reads the results
// kept apart from the log back into the rows it is given; those before the latest compaction's cut
// are left as they are.
export async function wholeWhereRead<Row extends TranscriptRow>(
  rows: readonly Row[],
  whole: (rows: readonly Row[]) => Promise<readonly Row[]>,
): Promise<readonly Row[]> {
  const from = keptFrom(rows);
  return from === 0
    ? await whole(rows)
    : [...rows.slice(0, from), ...(await whole(rows.slice(from)))];
}

// What the agent reads of the thread: the summary of its latest compaction, if any, and the rows
// after that compaction's cut, compactions and requests for them left out.
export function readOf(rows: readonly TranscriptRow[]) {
  const compaction = latestCompaction(rows);
  const read = rows
    .slice(keptFrom(rows))
    .filter((row) => row.kind !== "compaction" && !(row.kind === "human" && asksToCompact(row)));
  return { summary: compaction?.summary ?? null, rows: read };
}
