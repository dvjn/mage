import { describe, expect, it } from "vite-plus/test";

import { ASK_TOOL } from "@/shared/ask.ts";
import type { ListedSubagent, ThreadListItem, ThreadStanding } from "@/shared/threads/list.ts";

import { heldByWork, isNewer, latest, marksOf, popupLine, popupTag, reached } from "./popups.ts";

const since = "2026-11-01T00:00:00.000Z";

function item(
  status: ThreadListItem["status"],
  standing: Partial<ThreadStanding> = {},
  subagents?: ListedSubagent[],
): ThreadListItem {
  return {
    id: "t1",
    spaceId: "s1",
    title: "Engines",
    untitled: false,
    model: null,
    effort: null,
    lastEventSeq: 9,
    createdAt: since,
    updatedAt: since,
    shownModel: null,
    participants: { people: [], total: 0 },
    standing: {
      run: null,
      lastNotableSeq: 7,
      lastNotableBy: null,
      failed: null,
      lastSeenSeq: 0,
      needsYou: false,
      following: true,
      muted: false,
      asNew: false,
      ...standing,
    },
    status,
    ...(subagents && { subagents }),
  } as ThreadListItem;
}

const asking = { status: "waiting" as const, since, toolId: ASK_TOOL };
const guarded = { status: "waiting" as const, since, toolId: "files.write" };

describe("a pop-up", () => {
  it.each([
    ["waiting on a question", item("waiting", { run: asking, needsYou: true }), `waiting:${since}`],
    ["failed", item("failed", { failed: { seq: 8, error: "No" } }), "failed:8"],
    ["unread", item("unread"), "unread:7"],
    ["working", item("working", { run: { status: "running", since } }), null],
    ["paused", item("paused", { run: guarded }), null],
    ["read", item("read"), null],
  ])("tells of the event for %s", (_name, thread, tag) => {
    const event = reached(thread);
    expect(event && popupTag(thread.id, event)).toBe(tag && `t1:${tag}`);
  });

  it("tells of a waiting subagent's run when the thread's own does not wait", () => {
    const later = "2026-11-02T00:00:00.000Z";
    const subagent = {
      status: "waiting",
      standing: { ...item("waiting").standing, run: { ...guarded, since: later }, needsYou: true },
    } as ListedSubagent;
    const thread = item("waiting", {}, [subagent]);
    expect(reached(thread)).toEqual({ kind: "waiting", mark: later });
    expect(marksOf(thread).waiting).toBe(later);
    expect(popupLine(thread, null)).toBe("Needs your approval");
  });

  it("marks a subagent's wait that needs the reader while the thread's own waits on another", () => {
    const later = "2026-11-02T00:00:00.000Z";
    const subagent = {
      status: "waiting",
      standing: { ...item("waiting").standing, run: { ...guarded, since: later }, needsYou: true },
    } as ListedSubagent;
    const thread = item("waiting", { run: guarded }, [subagent]);
    const event = reached(thread)!;
    expect(event).toEqual({ kind: "waiting", mark: later });
    expect(isNewer(event, marksOf(thread))).toBe(false);
  });

  it("marks what a thread names whether or not it reaches the reader", () => {
    const read = item("read", { failed: { seq: 3, error: "No" }, run: guarded });
    expect(marksOf(read)).toEqual({ unread: 7, failed: 3, waiting: since });
  });

  it.each([
    [
      "a reply under a run still going",
      item("working", { run: { status: "running", since } }),
      true,
    ],
    ["a reply under a run paused", item("paused", { run: guarded }), true],
    ["a reply that reaches them", item("unread"), false],
    ["a reply in a thread they do not follow", item("working", { following: false }), false],
    ["their own message", item("working", { lastNotableBy: "me" }), false],
    ["what they have seen", item("working", { lastSeenSeq: 7 }), false],
  ])("holds back %s, by the work alone", (_name, thread, held) => {
    expect(heldByWork(thread, "me")).toBe(held);
  });

  it("is newer only for an event past the one marked", () => {
    const marks = { unread: 7, failed: 3, waiting: since };
    expect(isNewer({ kind: "unread", mark: 7 }, marks)).toBe(false);
    expect(isNewer({ kind: "unread", mark: 9 }, marks)).toBe(true);
    expect(isNewer({ kind: "failed", mark: 3 }, marks)).toBe(false);
    expect(isNewer({ kind: "waiting", mark: since }, marks)).toBe(false);
    expect(isNewer({ kind: "waiting", mark: "2026-11-03T00:00:00.000Z" }, marks)).toBe(true);
    expect(latest(marks, { unread: 9, failed: 1, waiting: "" })).toEqual({ ...marks, unread: 9 });
  });

  it.each([
    [
      "a question",
      item("waiting", { run: asking, needsYou: true }),
      null,
      "Has a question for you",
    ],
    ["an approval", item("waiting", { run: guarded, needsYou: true }), null, "Needs your approval"],
    [
      "a failure, its first line",
      item("failed", { failed: { seq: 8, error: "The provider said no.\nDetails" } }),
      null,
      "Failed: The provider said no.",
    ],
    [
      "a failure without an error",
      item("failed", { failed: { seq: 8, error: "" } }),
      null,
      "Failed",
    ],
    ["a message, its first line", item("unread"), "  Hello there\nmore", "Hello there"],
    ["a message without text", item("unread"), null, ""],
  ])("says %s", (_name, thread, text, line) => {
    expect(popupLine(thread, text)).toBe(line);
  });

  it("cuts a long message to one short line", () => {
    const line = popupLine(item("unread"), "word ".repeat(100));
    expect(line.length).toBeLessThanOrEqual(140);
    expect(line.endsWith("…")).toBe(true);
  });
});
