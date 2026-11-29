// Writes to threads' event logs: appends events in one transaction, telling the thread's
// followers about each and people's feeds that the thread may read differently now as it commits,
// so nothing is announced that was not stored. Each append notifies the other instances in its
// own statement, of itself and what the write queued before it.

import type { SQL } from "drizzle-orm";

import type { Sync, Transact } from "@/server/platform/sync/sync.ts";
import type { Signals } from "@/server/platform/sync/signals.ts";
import type { ThreadEventSummary } from "@/shared/threads/events.ts";

import type { NewEvent, StoredEvent, ThreadStore } from "@/server/journal/thread/types.ts";

export interface ThreadLogOptions {
  threads: Pick<ThreadStore, "append" | "lock">;
  signals: Signals;
  transact: Transact;
  // Inside a transaction, its work with no savepoint of its own.
  join?: Transact;
  ordered: Sync["ordered"];
  holds?: Sync["holds"];
  // Without it, what the write tells is notified in a statement of its own as it commits.
  notifyIn?: Sync["notifyIn"];
}

export type ThreadLog = ReturnType<typeof createThreadLog>;

// Appends one event inside a write; `title` names the thread when it has no title yet, and
// `branchId` names the branch it goes to in place of the write's.
export type Append = (event: NewEvent, title?: string, branchId?: string) => Promise<StoredEvent>;

export function eventSummary(event: StoredEvent): ThreadEventSummary {
  const { id, threadId, seq, type, data, actor, actorName, actorHandle, actorFormer } = event;
  return {
    id,
    threadId,
    seq,
    type,
    data,
    actor:
      actor.kind === "user"
        ? {
            kind: "user",
            userId: actor.userId,
            name: actorName,
            ...(actorHandle && { handle: actorHandle }),
            former: actorFormer || actorName === null,
          }
        : actor,
    createdAt: event.createdAt.toISOString(),
  } as ThreadEventSummary;
}

export function createThreadLog(options: ThreadLogOptions) {
  const { threads, signals, transact, ordered, notifyIn } = options;
  // A write inside a transaction that already holds every thread it locks joins it; else it is a
  // transaction, or a savepoint, of its own.
  const held = (ids: string[]) =>
    !!options.holds && ids.every((id) => options.holds!("thread", id));

  return {
    // Runs `work` in one transaction with the events it appends, to the branch named or else the
    // thread's current one, then publishes them once it is kept. Returns what `work` returns and
    // the events. `also` names the other threads the work writes to, locked with this one in
    // order. `hold` checks whatever the write is made under, as a run's lease, before the work;
    // told `withThread`, it locks the thread too, so the write's lock costs no statement of its
    // own, and selects `notify` as the lock would.
    async write<T>(
      threadId: string,
      work: (append: Append) => Promise<T>,
      branchId?: string,
      also: string[] = [],
      hold?: (withThread: boolean, notify?: SQL) => Promise<unknown>,
    ) {
      let appended: StoredEvent[] = [];
      const run = options.join && held([threadId, ...also]) ? options.join : transact;
      const result = await run(async () => {
        appended = [];
        let checked = false;
        // Run changes made in the write, such as waiting for a decision, show too. Told as the
        // write commits, and only if it does, as each event is; queued first, so the write's lock,
        // or else its first append, notifies it.
        signals.changed({ threadId });
        // Writes to one thread take turns, so what one reads of it holds until it is done.
        await ordered("thread", [threadId, ...also], async (ids) => {
          const notify = notifyIn?.();
          if (!hold || ids.length !== 1 || ids[0] !== threadId) return threads.lock(ids, notify);
          await hold(true, notify);
          checked = true;
        });
        if (hold && !checked) await hold(false);
        return work(async (event, title, to) => {
          const notify = notifyIn && ((seq: SQL) => notifyIn(signals.eventNotice(threadId, seq)));
          const stored = await threads.append(threadId, event, title, to ?? branchId, notify);
          appended.push(stored);
          signals.publish(threadId, { kind: "event", seq: stored.seq }, !!notify);
          return stored;
        });
      });
      return { result, events: appended.map(eventSummary) };
    },
  };
}
