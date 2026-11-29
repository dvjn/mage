// What running tool calls print while they run, and how far they have come, for the people watching
// them. The instance running a call gathers what it prints and stores it at most a few times a
// second, keeping the end of it up to a cap, and tells the thread's followers each piece stored, on
// every instance, as reply pieces are told. Someone who starts following later is given the end
// kept. The model is not given it; the call's result is the record of it, and what was kept goes
// in the write that records the result.

import type { AfterCommit, Sync, Transact } from "@/server/platform/sync/sync.ts";
import type { Signals } from "@/server/platform/sync/signals.ts";
import type { LiveChunk, LiveProgress } from "@/shared/threads/events.ts";

import type { LiveStore } from "./live-store.ts";

// How many characters of a call's output are kept, about 800 lines of 80 columns.
export const LIVE_CHARS = 64_000;
// The least time between two pieces of one call stored.
export const LIVE_FLUSH_MS = 100;

// What a tool reports while its call runs.
export interface LiveReporter {
  // Adds to what the call printed.
  output(text: string): void;
  // Says how far the call has come.
  progress(progress: LiveProgress): void;
}

export interface LiveOptions {
  store: LiveStore;
  signals: Pick<Signals, "publish">;
  transact: Transact;
  // What a write changes here waits for it to be kept, so a write run again changes it once.
  afterCommit: AfterCommit;
  ordered: Sync["ordered"];
  now?: () => number;
}

export type Live = ReturnType<typeof createLive>;

// A call reporting here, by the id it was opened with.
interface Reporting {
  callId: string;
  threadId: string;
  // Whether this instance still carries it out, in its run or as a job, read in the write that
  // stores a piece.
  here: () => Promise<boolean>;
  // How many characters were printed in all, and what of them is not stored yet.
  total: number;
  unsent: string;
  progress?: LiveProgress;
  changed: boolean;
  sentAt: number;
  timer?: ReturnType<typeof setTimeout>;
  // The storing of its pieces, one after another, so they are kept and told in order.
  storing: Promise<void>;
  // Nothing of it is stored yet, though what an earlier opening kept may be.
  fresh: boolean;
}

// The last characters of the text, up to the cap.
function capped(text: string) {
  return text.length > LIVE_CHARS ? text.slice(-LIVE_CHARS) : text;
}

// Where what is kept starts, of the total printed.
function keptFrom(total: number) {
  return Math.max(0, total - LIVE_CHARS);
}

export function createLive(options: LiveOptions) {
  const { store, signals, transact, afterCommit, ordered, now = Date.now } = options;
  // The calls reporting here, by their id now.
  const reporting = new Map<string, Reporting>();

  function forget(call: Reporting) {
    clearTimeout(call.timer);
    call.timer = undefined;
    if (reporting.get(call.callId) === call) reporting.delete(call.callId);
  }

  // Takes what is new and stores it, unless the call is no longer this instance's to carry out,
  // after the pieces taken before it, then tells the thread's followers.
  function flush(call: Reporting) {
    clearTimeout(call.timer);
    call.timer = undefined;
    if (!call.unsent && !call.changed) return call.storing;
    const piece = { offset: call.total - call.unsent.length, text: call.unsent };
    const report = { total: call.total, keepFrom: keptFrom(call.total), progress: call.progress };
    call.unsent = "";
    call.changed = false;
    call.sentAt = now();
    const stored = call.storing.then(() => store1(call, piece, report));
    // A piece that cannot be stored is lost to those watching; the next is tried all the same.
    call.storing = stored.catch(() => {});
    return stored;
  }

  async function store1(
    call: Reporting,
    piece: { offset: number; text: string },
    { total, keepFrom, progress }: { total: number; keepFrom: number; progress?: LiveProgress },
  ) {
    // Inside a hold on the thread, so a piece is stored before the write that ends the call or not
    // at all.
    const stored = await transact(async () => {
      await ordered("thread", [call.threadId], async ([id]) => store.lock(id!));
      if (reporting.get(call.callId) !== call || !(await call.here())) return false;
      // A call opened anew, as a paused script going on, replaces what was kept of it before.
      if (call.fresh) {
        await store.remove(call.callId);
        afterCommit(() => {
          call.fresh = false;
        });
      }
      await store.write(call.threadId, call.callId, {
        total,
        ...(progress && { progress }),
        piece,
        keepFrom,
      });
      signals.publish(call.threadId, { kind: "live", callId: call.callId });
      return true;
    });
    if (!stored) forget(call);
  }

  // Stores what is new at once when the call has been quiet, or else once the least time between
  // two pieces has passed.
  function schedule(call: Reporting) {
    if (call.timer) return;
    const wait = call.sentAt + LIVE_FLUSH_MS - now();
    if (wait <= 0) {
      void flush(call).catch(() => {});
      return;
    }
    call.timer = setTimeout(() => void flush(call).catch(() => {}), wait);
    call.timer.unref?.();
  }

  // All that is kept of what the call printed, as one piece, with its progress; none when it has
  // neither.
  async function tail(callId: string): Promise<LiveChunk | null> {
    const kept = await store.tail(callId, LIVE_CHARS);
    if (!kept || (!kept.text && !kept.progress)) return null;
    const { from, text, progress } = kept;
    return { callId, offset: from, text, from, ...(progress && { progress }) };
  }

  return {
    // What the call reports with until it ends, stored while `here` says this instance carries it
    // out. Nothing is stored for a call that reports nothing.
    // Resolves once every piece being stored is.
    async settled() {
      await Promise.all([...reporting.values()].map((call) => call.storing));
    },

    open(threadId: string, callId: string, here: () => Promise<boolean>): LiveReporter {
      const call: Reporting = {
        callId,
        threadId,
        here,
        total: 0,
        unsent: "",
        changed: false,
        sentAt: 0,
        storing: Promise.resolve(),
        fresh: true,
      };
      reporting.set(callId, call);
      const mine = () => reporting.get(call.callId) === call;
      return {
        output(text) {
          if (!text || !mine()) return;
          call.total += text.length;
          call.unsent = capped(call.unsent + text);
          schedule(call);
        },
        progress(progress) {
          if (!mine()) return;
          call.progress = progress;
          call.changed = true;
          schedule(call);
        },
      };
    },

    // Tells followers what was kept of a call that went on in the background, once that is written.
    async moved(threadId: string, callId: string) {
      if (await tail(callId)) signals.publish(threadId, { kind: "live", callId });
    },

    tail,

    // Stops taking what the call reports here, where it ended without this instance.
    close(callId: string) {
      const call = reporting.get(callId);
      if (call) forget(call);
    },

    // Keeps all the call printed as it pauses, in place of the pieces stored, which may lack the
    // last; inside the write that pauses it. Told to followers once written.
    async keep(threadId: string, callId: string, printed: string) {
      await store.remove(callId);
      if (printed) {
        const kept = capped(printed);
        await store.write(threadId, callId, {
          total: printed.length,
          piece: { offset: printed.length - kept.length, text: kept },
          keepFrom: keptFrom(printed.length),
        });
      }
      afterCommit(() => {
        const call = reporting.get(callId);
        if (call) forget(call);
        if (printed) signals.publish(threadId, { kind: "live", callId });
      });
    },

    // Drops what the call printed: inside the write that records its result, so it never shows
    // alongside it.
    async end(callId: string) {
      await store.remove(callId);
      afterCommit(() => {
        const call = reporting.get(callId);
        if (call) forget(call);
      });
    },

    // The end of what a running call printed so far and its progress, for the agent to check.
    async of(callId: string) {
      const tail = await store.tail(callId, LIVE_CHARS);
      return tail && { text: tail.text, ...(tail.progress && { progress: tail.progress }) };
    },

    // What each of the thread's running calls printed so far, as one piece each.
    async inThread(threadId: string): Promise<LiveChunk[]> {
      return store.inThread(threadId, LIVE_CHARS);
    },
  };
}
