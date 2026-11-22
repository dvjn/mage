// The one status a thread shows a reader in its list, from what it holds for them, highest first:
// the agent waits for a decision they may make in a thread they follow; its last run failed after
// they last looked, in a thread they follow; the agent is working, or waits for a decision
// (paused); something new came from someone else, in a thread they follow; or nothing new. The
// server works it out for each reader of its lists. A list of threads can show all of them, those
// that need the reader, or those with something new for them.

import * as z from "zod";

import { tableQuerySchema } from "@/shared/paging.ts";
import type { ThreadStanding, threadStatusSchema } from "@/shared/threads/list.ts";

export type ThreadStatus = z.infer<typeof threadStatusSchema>;

export function statusOf(standing: ThreadStanding, me: string): ThreadStatus {
  const { run, failed, lastSeenSeq, following } = standing;
  if (run?.status === "waiting" && standing.needsYou && following) return "waiting";
  if (following && failed && failed.seq > lastSeenSeq) return "failed";
  if (run) return run.status === "waiting" ? "paused" : "working";
  if (following && standing.lastNotableSeq > lastSeenSeq && standing.lastNotableBy !== me) {
    return "unread";
  }
  return "read";
}

// Statuses that ask the reader to act.
export function needsYou(status: ThreadStatus) {
  return status === "waiting" || status === "failed";
}

export const threadShowSchema = z.enum(["needs-you", "unread"]);

export type ThreadShow = z.infer<typeof threadShowSchema>;

// Whether a list showing `show` lists a thread with the status; all of them when unset.
export function shows(show: ThreadShow | undefined, status: ThreadStatus) {
  if (show === "needs-you") return needsYou(status);
  if (show === "unread") return status === "unread";
  return true;
}

// A table of threads' page: its text and which threads it shows.
export const threadPageQuerySchema = tableQuerySchema.extend({ show: threadShowSchema.optional() });
