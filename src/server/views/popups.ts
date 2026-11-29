// What a browser pop-up says of a thread that reaches a reader, from the status their list gives
// it: which of its events it tells of (its newest notable event, its failure, or the decision its
// agent waits for), so the same event told again is known; and the line the pop-up shows under the
// thread's title.

import { ASK_TOOL } from "@/shared/ask.ts";
import { statusOf } from "@/shared/thread-status.ts";
import type { ThreadListItem } from "@/shared/threads/list.ts";

// How long a pop-up's line from a message may be.
const LINE_LIMIT = 140;

// The events a thread's list item names, whether or not they reach the reader: the seq of its
// newest notable event and of its failure, and since when its agent, or a subagent's, waits.
export interface PopupMarks {
  unread: number;
  failed: number;
  waiting: string;
}

export type PopupKind = keyof PopupMarks;

// The event a pop-up tells of: of which kind, and its mark.
export type Reached =
  | { kind: "unread" | "failed"; mark: number }
  | { kind: "waiting"; mark: string };

// The waiting run that needs the reader: the thread's own, or that of a subagent under it.
function waitingRun(item: ThreadListItem) {
  if (item.standing.run?.status === "waiting" && item.standing.needsYou) return item.standing.run;
  const subagent = item.subagents?.find((one) => one.status === "waiting");
  return subagent?.standing.run ?? item.standing.run;
}

// Since when the newest wait began, of the thread's agent or its subagents'; empty while none
// waits. The newest, so a subagent's wait that needs the reader is marked while the thread's own
// run waits on someone else.
function waitingSince(item: ThreadListItem) {
  const runs = [item.standing.run, ...(item.subagents ?? []).map((one) => one.standing.run)];
  return runs.reduce(
    (newest, run) => (run?.status === "waiting" && run.since > newest ? run.since : newest),
    "",
  );
}

export function marksOf(item: ThreadListItem): PopupMarks {
  return {
    unread: item.standing.lastNotableSeq,
    failed: item.standing.failed?.seq ?? 0,
    waiting: waitingSince(item),
  };
}

// Whether the thread's newest notable event reaches the reader only once the work under way in it
// ends, as a reply does that is read in the same moment as the run it ends, still running.
export function heldByWork(item: ThreadListItem, me: string) {
  return item.status !== "unread" && statusOf({ ...item.standing, run: null }, me) === "unread";
}

// The newer of each mark.
export function latest(one: PopupMarks, other: PopupMarks): PopupMarks {
  return {
    unread: Math.max(one.unread, other.unread),
    failed: Math.max(one.failed, other.failed),
    waiting: one.waiting > other.waiting ? one.waiting : other.waiting,
  };
}

// The event the thread reaches the reader with now, or null when none.
export function reached(item: ThreadListItem): Reached | null {
  switch (item.status) {
    case "waiting":
      return { kind: "waiting", mark: waitingRun(item)?.since ?? "" };
    case "failed":
      return { kind: "failed", mark: item.standing.failed?.seq ?? 0 };
    case "unread":
      return { kind: "unread", mark: item.standing.lastNotableSeq };
    default:
      return null;
  }
}

// Whether the event is newer than what was marked of its kind.
export function isNewer(event: Reached, marks: PopupMarks) {
  return event.kind === "waiting" ? event.mark > marks.waiting : event.mark > marks[event.kind];
}

// The tag every tab's pop-up of the event shares.
export function popupTag(threadId: string, event: Reached) {
  return `${threadId}:${event.kind}:${event.mark}`;
}

// The first line of the text, cut to the limit.
function oneLine(text: string) {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT - 1).trimEnd()}…` : line;
}

// The line under the title: what the thread needs, or the start of its newest message.
export function popupLine(item: ThreadListItem, lastText: string | null): string {
  if (item.status === "waiting") {
    return waitingRun(item)?.toolId === ASK_TOOL ? "Has a question for you" : "Needs your approval";
  }
  if (item.status === "failed") {
    const error = oneLine(item.standing.failed?.error ?? "");
    return error ? `Failed: ${error}` : "Failed";
  }
  return oneLine(lastText ?? "");
}
