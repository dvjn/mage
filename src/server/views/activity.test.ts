import { describe, expect, it } from "vite-plus/test";

import type { WaitingCall } from "@/server/runtime/calls/calls.ts";
import type { Work } from "@/shared/jobs.ts";
import type { Task } from "@/shared/tasks.ts";
import type { TranscriptRow } from "@/shared/transcript.ts";

import { type TrayLoaded, titledIn, trayOf } from "./activity.ts";

const at = new Date("2026-11-12T10:00:00Z");

function tool(id: string, toolId = "web.fetch"): TranscriptRow {
  return {
    kind: "tool",
    id,
    seq: 1,
    runId: "r",
    messageId: "m",
    toolId,
    input: {},
    risk: "low",
    waits: false,
    requestedAt: "2026-11-12T09:00:00Z",
    state: "running",
    decision: null,
  } as unknown as TranscriptRow;
}

function human(userId: string, name: string): TranscriptRow {
  return {
    kind: "human",
    id: `h-${userId}`,
    seq: 0,
    author: { userId, name },
    postedAt: "2026-11-12T08:00:00Z",
    text: "go",
    quiet: false,
  } as unknown as TranscriptRow;
}

function work(fields: Partial<Work>): Work {
  return {
    kind: "job",
    status: "running",
    startedAt: "2026-11-12T09:00:00Z",
    canCancel: false,
    ...fields,
  };
}

function waits(id: string, waitsFor: "decision" | "answer", canAct: boolean): WaitingCall {
  return { call: { id, background: false }, waitsFor, canAct } as unknown as WaitingCall;
}

function loaded(fields: Partial<TrayLoaded>): TrayLoaded {
  return {
    at,
    rows: [],
    seen: new Map(),
    present: () => ({}),
    waiting: new Map(),
    titles: new Map(),
    started: [],
    childThreads: new Map(),
    waitingIn: new Map(),
    tasks: [],
    mayPost: true,
    ...fields,
  };
}

function subagent(threadId: string, state: string, needs?: string): TrayLoaded["started"][number] {
  return {
    record: { threadId, name: `sub ${threadId}`, createdAt: new Date("2026-11-12T09:00:00Z") },
    summary: { threadId, name: `sub ${threadId}`, state, ...(needs && { needs }) },
  } as unknown as TrayLoaded["started"][number];
}

describe("the tray", () => {
  it("shows a call waiting for a decision, asking only those who may decide", () => {
    const rows = [tool("c1")];
    const titles = new Map([["c1", "Fetch"]]);
    const decide = trayOf(
      loaded({ rows, titles, waiting: new Map([["c1", waits("c1", "decision", true)]]) }),
    );
    expect(decide.items).toEqual([
      expect.objectContaining({
        rowId: "c1",
        title: "Fetch",
        attention: "approval",
        work: expect.objectContaining({ kind: "decision", canDecide: true }),
      }),
    ]);
    const watch = trayOf(
      loaded({ rows, titles, waiting: new Map([["c1", waits("c1", "decision", false)]]) }),
    );
    expect(watch.items[0]).not.toHaveProperty("attention");
  });

  it("shows a job with whose words steered it, and a schedule by its own name", () => {
    const rows = [human("u1", "Ada"), tool("j"), tool("s")];
    const present = (row: { id: string }) =>
      row.id === "j"
        ? { work: work({ kind: "job" }) }
        : {
            work: work({
              kind: "schedule",
              status: "scheduled",
              schedule: { id: "x", kind: "cron", fired: 0, name: "Nightly", canChange: true },
            }),
          };
    const list = trayOf(loaded({ rows, present, titles: new Map([["j", "Build"]]) }));
    expect(list.items.map((item) => [item.rowId, item.title, item.by])).toEqual([
      ["j", "Build", "Ada"],
      ["s", "Nightly", undefined],
    ]);
  });

  it("leaves out a stopped subagent once its kind was seen after it stopped", () => {
    const stopped = {
      started: [subagent("b", "stopped")],
      childThreads: new Map([["b", { id: "b", updatedAt: new Date("2026-11-12T09:30:00Z") }]]),
    };
    const seenAfter = new Map([["subagents", new Date("2026-11-12T09:31:00Z").getTime()]]);
    expect(trayOf(loaded(stopped)).items).toHaveLength(1);
    expect(trayOf(loaded({ ...stopped, seen: seenAfter })).items).toHaveLength(0);
  });

  it("shows started subagents with their tasks and what they wait on", () => {
    const task = (threadId: string, status: string) =>
      ({ assignee: { kind: "subagent", threadId, name: "s" }, status }) as unknown as Task;
    const list = trayOf(
      loaded({
        started: [
          subagent("a", "working", "decision"),
          subagent("b", "stopped"),
          subagent("gone", "idle"),
        ],
        childThreads: new Map([
          ["a", { id: "a", updatedAt: new Date("2026-11-12T09:10:00Z") }],
          ["b", { id: "b", updatedAt: new Date("2026-11-12T09:20:00Z") }],
        ]),
        waitingIn: new Map([["a", [waits("call-a", "decision", true)]]]),
        tasks: [task("a", "done"), task("a", "todo"), task("b", "todo")],
        mayPost: false,
      }),
    );
    expect(list.items.map((item) => item.rowId)).toEqual(["a", "b"]);
    const [a, b] = list.items;
    expect(a!.attention).toBe("approval");
    expect(a!.work).toMatchObject({
      status: "waiting",
      canDecide: true,
      canCancel: false,
      subagent: { tasks: { done: 1, total: 2 }, waitingRow: "call-a", needs: "decision" },
    });
    expect(b!.work).toMatchObject({ status: "cancelled", endedAt: "2026-11-12T09:20:00.000Z" });
  });

  it("lets a reader who may post stop a working subagent", () => {
    const list = trayOf(
      loaded({
        started: [subagent("a", "working")],
        childThreads: new Map([["a", { id: "a", updatedAt: at }]]),
      }),
    );
    expect(list.items[0]!.work).toMatchObject({ status: "running", canCancel: true });
  });
});

describe("the calls the tray names", () => {
  it("are those waiting for a decision, jobs, and work under way without a name of its own", () => {
    const rows = [
      human("u1", "Ada"),
      tool("d"),
      tool("j"),
      tool("s"),
      tool("w"),
      tool("done"),
      tool("idle"),
    ];
    const present = (row: { id: string }) => {
      if (row.id === "j") return { work: work({ status: "completed" }) };
      if (row.id === "s")
        return {
          work: work({
            kind: "schedule",
            status: "scheduled",
            schedule: { id: "x", kind: "cron", fired: 0, name: "Nightly", canChange: true },
          }),
        };
      if (row.id === "w") return { work: work({ kind: "webhook", status: "scheduled" }) };
      if (row.id === "done") return { work: work({ kind: "webhook", status: "completed" }) };
      return {};
    };
    const waiting = new Map([["d", waits("d", "decision", false)]]);
    expect(titledIn(rows, present, waiting).map((row) => row.id)).toEqual(["d", "j", "w"]);
  });
});
