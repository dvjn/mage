// What thread writes ask of the work above them: whether a run is under way, stopping and starting
// the agent's runs, a subagent's coming back, the calls a copied log holds and the summary a thread
// starts from. The app passes runtime's in.

import type {
  Effort,
  ModelUsage,
  OpenModel,
  ThreadRequest,
} from "@/server/capabilities/models/index.ts";
import type { Reader } from "@/server/policy/access/index.ts";
import type { QueuedInput } from "@/server/admission/queue/index.ts";
import type { ThreadEventSummary } from "@/shared/threads/events.ts";
import type { TranscriptRow } from "@/shared/transcript.ts";

// Whether a run is under way in the thread: what is under way, or null.
export interface ActiveRuns {
  active(threadId: string): Promise<unknown>;
}

export interface RunControl {
  // Stops the run under way in the branch, as the person asked.
  stop(target: { branchId: string }, by: string): Promise<unknown>;
  // Starts the run of a branch just made, inside the write that makes it: it takes in again the
  // messages kept from where it starts, then the edited message, if any.
  rewrite(
    threadId: string,
    branchId: string,
    input: {
      by: string;
      wokenBySeq: number;
      keep: readonly string[];
      message?: QueuedInput | null;
      asked?: { model: string; effort: Effort | null } | null;
    },
  ): Promise<unknown>;
  // A person's stop of the thread's run under way and its subagents'.
  stopBy(reader: Reader): Promise<void>;
  // Starts a run that tries the thread's last run again.
  retry(reader: Reader, runId: string): Promise<{ event: ThreadEventSummary }>;
}

// Brings a retired subagent back, by its thread.
export interface SubagentReturn {
  unarchive(threadId: string): Promise<unknown>;
}

// Takes up the tool calls of a thread's log copied in.
export interface CopiedCalls {
  fromLog(threadId: string): Promise<void>;
}

// A summary of the whole conversation the agent reads, for a thread to start from, with about how
// many tokens it read before and what writing it used.
export type Summarise = (input: {
  threadId: string;
  rows: readonly TranscriptRow[];
  model: OpenModel;
  request?: ThreadRequest;
  signal: AbortSignal;
}) => Promise<{ summary: string; usage: ModelUsage; tokensBefore: number }>;
