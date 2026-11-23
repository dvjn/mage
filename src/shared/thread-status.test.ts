import { describe, expect, it } from "vite-plus/test";

import { statusOf } from "@/shared/thread-status.ts";
import type { ThreadStanding } from "@/shared/threads/list.ts";

const ME = "u-me";

function activity(facts: Partial<ThreadStanding> = {}): ThreadStanding {
  return {
    run: null,
    lastNotableSeq: 0,
    lastNotableBy: null,
    failed: null,
    lastSeenSeq: 0,
    needsYou: false,
    following: true,
    muted: false,
    asNew: false,
    ...facts,
  };
}

const since = new Date(0).toISOString();
const waiting = { status: "waiting" as const, since, toolId: "thread.rename" };
const running = { status: "running" as const, since };

describe("a thread's status", () => {
  const cases: [string, Partial<ThreadStanding>, ReturnType<typeof statusOf>][] = [
    ["nothing happened", {}, "read"],
    ["someone else wrote after I looked", { lastNotableSeq: 4, lastSeenSeq: 2 }, "unread"],
    ["I saw it all", { lastNotableSeq: 4, lastSeenSeq: 4 }, "read"],
    ["the newest is mine", { lastNotableSeq: 4, lastNotableBy: ME, lastSeenSeq: 2 }, "read"],
    ["working beats unread", { run: running, lastNotableSeq: 4 }, "working"],
    ["queued shows as working", { run: { status: "queued", since } }, "working"],
    ["waiting on me beats unread", { run: waiting, needsYou: true, lastNotableSeq: 4 }, "waiting"],
    ["waiting on someone else", { run: waiting, lastNotableSeq: 4 }, "paused"],
    ["failed after I looked", { failed: { seq: 5, error: "No" }, lastSeenSeq: 4 }, "failed"],
    [
      "failed beats unread",
      { failed: { seq: 5, error: "No" }, lastNotableSeq: 5, lastSeenSeq: 1 },
      "failed",
    ],
    [
      "a failure I saw is only read",
      { failed: { seq: 5, error: "No" }, lastNotableSeq: 5, lastSeenSeq: 5 },
      "read",
    ],
    [
      "waiting on me beats a failure",
      { run: waiting, needsYou: true, failed: { seq: 5, error: "No" } },
      "waiting",
    ],
  ];
  it.each(cases)("%s", (_name, facts, status) => {
    expect(statusOf(activity(facts), ME)).toBe(status);
  });

  // Only a thread the reader follows needs them or has something new for them.
  const unfollowed: [string, Partial<ThreadStanding>, ReturnType<typeof statusOf>][] = [
    ["someone else wrote after I looked", { lastNotableSeq: 4, lastSeenSeq: 2 }, "read"],
    ["working", { run: running, lastNotableSeq: 4 }, "working"],
    ["waiting on me is only paused", { run: waiting, needsYou: true }, "paused"],
    ["waiting on someone else", { run: waiting }, "paused"],
    ["failed after I looked", { failed: { seq: 5, error: "No" }, lastSeenSeq: 4 }, "read"],
  ];
  it.each(unfollowed)("unfollowed: %s", (_name, facts, status) => {
    expect(statusOf(activity({ ...facts, following: false }), ME)).toBe(status);
  });

  // A muted space silences even a thread the reader follows.
  const muted: [string, Partial<ThreadStanding>, ReturnType<typeof statusOf>][] = [
    ["someone else wrote after I looked", { lastNotableSeq: 4, lastSeenSeq: 2 }, "read"],
    ["working", { run: running, lastNotableSeq: 4 }, "working"],
    ["waiting on me is only paused", { run: waiting, needsYou: true }, "paused"],
    ["failed after I looked", { failed: { seq: 5, error: "No" }, lastSeenSeq: 4 }, "read"],
  ];
  it.each(muted)("muted: %s", (_name, facts, status) => {
    expect(statusOf(activity({ ...facts, muted: true }), ME)).toBe(status);
  });

  // A thread new to the reader is unread until they first open it, and needs them no more than an
  // unfollowed one.
  const asNew: [string, Partial<ThreadStanding>, ReturnType<typeof statusOf>][] = [
    ["never opened", { lastNotableSeq: 4 }, "unread"],
    ["the newest is mine", { lastNotableSeq: 4, lastNotableBy: ME }, "read"],
    ["opened before", { lastNotableSeq: 4, lastSeenSeq: 2 }, "read"],
    ["working", { run: running, lastNotableSeq: 4 }, "working"],
    ["waiting on me is only paused", { run: waiting, needsYou: true }, "paused"],
    ["failed", { failed: { seq: 5, error: "No" }, lastNotableSeq: 5 }, "unread"],
  ];
  it.each(asNew)("new to me: %s", (_name, facts, status) => {
    expect(statusOf(activity({ ...facts, following: false, asNew: true }), ME)).toBe(status);
  });
});
