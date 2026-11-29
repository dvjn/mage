// Threads' transcripts folded from their logs, one branch at a time. While a thread is held, as
// when someone follows it or its agent runs, the folds of its branches read stay in memory, so
// each new event is folded in once however many read it; every read brings a fold up to date from
// the log first, and a thread nobody holds is folded afresh each time. A fold once read never
// changes: newer events are folded into a fork of it, which is kept in its place, so a reader
// holding one sees one moment of the thread however long it takes. A read inside a write folds in
// the write's events too, on a fork kept for none but it, since no one else may see them yet;
// should a fold kept be of events since replaced, the next read finds the newest one gone and
// folds the branch afresh. A caller holding the thread's row passes it, and its stamp (the
// thread's newest event) says whether a kept fold is new enough without reading the log. Rows name their writers as they were when folded, so held folds are
// dropped when people leave an org, to show them as former.
// What a call gave back is not folded in when it is large: its row names it, and a reader that
// needs the results themselves, as the model does, asks for the rows whole.

import type { Signals } from "@/server/platform/sync/signals.ts";
import type { Hooks } from "@/server/platform/kernel/hooks.ts";
import { createFold, type TranscriptFold, type TranscriptRow } from "@/shared/transcript.ts";

import { eventSummary } from "@/server/journal/log/log.ts";
import type { Thread, ThreadStore } from "@/server/journal/thread/types.ts";

export type Transcripts = ReturnType<typeof createTranscripts>;

interface Held {
  fold: TranscriptFold;
  // The id of the newest event folded in.
  lastId: string | null;
  // The thread's newest event, of any branch, when it was folded: a thread row stamped no later
  // has nothing the fold lacks.
  stamp: number;
}

// A thread as read by the caller: its stamp is as new as the caller needs the transcript to be.
export type StampedThread = Pick<Thread, "id" | "currentBranchId" | "lastEventSeq">;

export function createTranscripts(
  threads: Pick<ThreadStore, "eventsAfter" | "find" | "results">,
  signals?: Pick<Signals, "peopleLeft" | "onPeopleLeft" | "onGap">,
  hooks?: Pick<Hooks, "on">,
  // Whether the caller is inside a write.
  writing: () => boolean = () => false,
) {
  const held = new Map<string, { folds: Map<string, Held>; holders: number }>();
  // Reads of held folds under way, each with the stamp it is at least as new as.
  const reading = new Map<string, { fold: Promise<TranscriptFold>; stamp: number }>();
  // Told through the signals, so every instance's folds go, whichever saw people leave.
  hooks?.on("org.membersSettled", ({ left }) => {
    if (left.length > 0) signals?.peopleLeft();
  });
  signals?.onPeopleLeft(() => {
    for (const entry of held.values()) entry.folds.clear();
  });
  // So are they after a gap in what this instance heard, which may have missed people leaving.
  signals?.onGap(() => {
    for (const entry of held.values()) entry.folds.clear();
  });

  async function refresh(
    threadId: string,
    branch: string,
    found: StampedThread | null | undefined,
    given: Held | undefined,
    folds: Map<string, Held> | undefined,
  ): Promise<TranscriptFold> {
    let entry = given;
    // From the newest event folded in, so one read both checks it is still there and brings
    // the fold up to date.
    let events = await threads.eventsAfter(
      threadId,
      Math.max(0, (entry?.fold.last ?? 0) - 1),
      branch,
    );
    if (entry && entry.fold.last > 0) {
      if (events[0]?.id === entry.lastId) events = events.slice(1);
      else {
        entry = undefined;
        events = await threads.eventsAfter(threadId, 0, branch);
      }
    }
    const stamp = Math.max(found?.lastEventSeq ?? 0, events.at(-1)?.seq ?? entry?.stamp ?? 0);
    if (entry && events.length === 0) {
      if (stamp > entry.stamp && folds?.get(branch) === entry)
        folds.set(branch, { ...entry, stamp });
      return entry.fold;
    }
    const fold = entry ? entry.fold.fork() : createFold();
    let lastId = entry?.lastId ?? null;
    for (const event of events) {
      fold.add(eventSummary(event));
      lastId = event.id;
    }
    // Kept for others, unless another read kept a newer one meanwhile.
    const kept = folds?.get(branch);
    if (folds && !writing() && (!kept || kept.fold.last <= fold.last)) {
      folds.set(branch, { fold, lastId, stamp });
    }
    return fold;
  }

  return {
    // The transcript of the branch, the thread's current one when none is named, up to its
    // newest event.
    async of(thread: string | StampedThread, branchId?: string): Promise<TranscriptFold> {
      const row = typeof thread === "string" ? undefined : thread;
      const threadId = row?.id ?? (thread as string);
      const found = row ?? (branchId ? undefined : await threads.find(threadId));
      const branch = branchId ?? found?.currentBranchId ?? threadId;
      const folds = held.get(threadId)?.folds;
      const entry = folds?.get(branch);
      if (entry && row && entry.stamp >= row.lastEventSeq) return entry.fold;
      if (!folds || writing()) return await refresh(threadId, branch, found, entry, folds);
      // Readers of one moment of a held thread, as each follower told of one event, share one
      // read of the log.
      const key = `${threadId}\u0000${branch}`;
      const pending = reading.get(key);
      if (pending && row && pending.stamp >= row.lastEventSeq) return await pending.fold;
      const fold = refresh(threadId, branch, found, entry, folds);
      const mine = { fold, stamp: row?.lastEventSeq ?? 0 };
      reading.set(key, mine);
      try {
        return await fold;
      } finally {
        if (reading.get(key) === mine) reading.delete(key);
      }
    },

    // The rows with the results kept apart from the log read back into them.
    async whole<Row extends TranscriptRow>(rows: readonly Row[]): Promise<readonly Row[]> {
      const large = rows.flatMap((row) =>
        row.kind === "tool" && row.output?.ok && row.output.large ? [row.output.large.id] : [],
      );
      if (large.length === 0) return rows;
      const results = await threads.results(large);
      return rows.map((row) =>
        row.kind === "tool" && row.output?.ok && row.output.large
          ? { ...row, output: { ok: true, value: results.get(row.output.large.id) ?? null } }
          : row,
      );
    },

    // Keeps the thread's folds in memory until the function returned is called.
    hold(threadId: string) {
      const entry = held.get(threadId) ?? { folds: new Map(), holders: 0 };
      entry.holders += 1;
      held.set(threadId, entry);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.holders -= 1;
        if (entry.holders === 0 && held.get(threadId) === entry) held.delete(threadId);
      };
    },
  };
}
