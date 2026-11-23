import { describe, expect, it } from "vite-plus/test";

import type { AnyThreadEvent } from "@/shared/threads/events.ts";
import { agentTurnOf, createFold, type TranscriptRow } from "@/shared/transcript.ts";

const row = (kind: string, extra: object = {}) => ({ kind, id: kind, ...extra }) as TranscriptRow;
const human = row("human");
const tool = row("tool");
const words = row("agent", { status: "completed", text: "Done", reasoning: null, model: "a/b" });
const thinking = row("agent", { status: "streaming", text: "", reasoning: "Hm", model: "a/c" });
const callsOnly = row("agent", { status: "completed", text: "", reasoning: null, model: "a/d" });

describe("agentTurnOf", () => {
  it("opens a turn with a call after a person's message or at the start", () => {
    expect(agentTurnOf([tool], 0)?.continued).toBe(false);
    expect(agentTurnOf([human, tool], 1)?.continued).toBe(false);
    expect(agentTurnOf([human, callsOnly, tool], 2)?.continued).toBe(false);
  });

  it("opens a turn with a reply after a person's message", () => {
    expect(agentTurnOf([human, words], 1)).toEqual({ continued: false, model: "a/b" });
    expect(agentTurnOf([human, thinking], 1)).toEqual({ continued: false, model: "a/c" });
  });

  it("continues a turn after the agent's words or a call, past a step that only called tools", () => {
    expect(agentTurnOf([human, words, tool], 2)?.continued).toBe(true);
    expect(agentTurnOf([human, tool, tool], 2)?.continued).toBe(true);
    expect(agentTurnOf([human, tool, callsOnly, tool], 3)?.continued).toBe(true);
    expect(agentTurnOf([human, tool, words], 2)?.continued).toBe(true);
  });

  it("starts a new agent turn after received messages and notices", () => {
    const rows = [human, words, row("notice"), tool, row("notice"), thinking];
    expect(rows.map((_, i) => agentTurnOf(rows, i)?.continued ?? null)).toEqual([
      null,
      false,
      null,
      false,
      null,
      false,
    ]);
    expect(agentTurnOf([row("notice"), words], 1)?.continued).toBe(false);
    expect(agentTurnOf([words, row("notice"), human, thinking], 3)?.continued).toBe(false);
  });

  it("names the model of the turn's reply from its first call", () => {
    expect(agentTurnOf([human, callsOnly, tool, tool, words], 2)?.model).toBe("a/b");
    expect(agentTurnOf([human, callsOnly, tool, tool, words], 3)?.model).toBe("a/b");
    expect(agentTurnOf([human, callsOnly, tool, thinking], 2)?.model).toBe("a/c");
  });

  it("has no model for a turn whose reply has not begun or that a person's message ends", () => {
    expect(agentTurnOf([human, callsOnly, tool], 2)?.model).toBeNull();
    expect(agentTurnOf([human, tool, human, words], 1)?.model).toBeNull();
    expect(agentTurnOf([human, tool, row("failure")], 1)?.model).toBeNull();
  });

  it("is null for a person's message, a step that only called tools, and the rest", () => {
    expect(agentTurnOf([human, words], 0)).toBeNull();
    expect(agentTurnOf([human, callsOnly, tool], 1)).toBeNull();
    expect(agentTurnOf([human, row("failure")], 1)).toBeNull();
    expect(agentTurnOf([human, row("stop")], 1)).toBeNull();
    expect(agentTurnOf([human], 1)).toBeNull();
  });
});

describe("createFold", () => {
  const ada = { kind: "user", userId: "ada", name: "Ada Lovelace", former: false };
  const agent = { kind: "agent" };
  let seq = 0;
  function event(type: string, data: object, actor: object = agent): AnyThreadEvent {
    seq += 1;
    return {
      id: `e${seq}`,
      threadId: "t",
      seq,
      type,
      data,
      actor: actor as AnyThreadEvent["actor"],
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, seq)).toISOString(),
    };
  }
  const message = (text: string, quiet = false) =>
    event("message", { parts: [{ type: "text", text }], quiet, mode: "steer" }, ada);
  const run = { runId: "r1" };

  // The fold of the events, and for each row its kind, place and the seq that last changed it.
  function folded(...events: AnyThreadEvent[]) {
    const fold = createFold();
    const changes: [string, number][][] = [];
    for (const each of events) {
      fold.add(each);
      changes.push(fold.transcript().rows.map((row, index) => [row.kind, fold.changedAt(index)]));
    }
    return { fold, changes };
  }

  it("keeps each row's place, and the last event that changed it", () => {
    seq = 0;
    const { fold, changes } = folded(
      message("// Aside", true),
      message("Hello"),
      event("run.created", { ...run, reason: null, continuesRunId: null }, ada),
      event("message.admitted", { ...run, messageIds: ["e2"] }),
      event("message.started", { ...run, messageId: "m1", model: "a/b" }),
      event("message.completed", {
        ...run,
        messageId: "m1",
        parts: [{ type: "text", text: "Hi" }],
        status: "completed",
      }),
      event("run.completed", run),
    );

    expect(changes).toEqual([
      [["human", 1]],
      // A message the agent has not taken in is no row yet.
      [["human", 1]],
      [["human", 1]],
      [
        ["human", 1],
        ["human", 4],
      ],
      [
        ["human", 1],
        ["human", 4],
        ["agent", 5],
      ],
      [
        ["human", 1],
        ["human", 4],
        ["agent", 6],
      ],
      [
        ["human", 1],
        ["human", 4],
        ["agent", 6],
      ],
    ]);
    expect(fold.last).toBe(7);
    expect(fold.turnAt(2)).toEqual({ continued: false, model: "a/b" });
    expect(fold.turnAt(0)).toBeNull();
  });

  it("carries a message's files while it waits, after its text changes, and once taken in", () => {
    seq = 0;
    const file = { type: "file", fileId: "f1", mediaType: "image/png", name: "a.png", size: 3 };
    const fold = createFold();
    fold.add(event("message", { parts: [file], quiet: false, mode: "steer" }, ada));
    expect(fold.waiting().messages[0]).toMatchObject({ text: "", files: [file] });
    fold.add(
      event("message.changed", { messageId: "e1", parts: [{ type: "text", text: "Look" }] }, ada),
    );
    expect(fold.waiting().messages[0]).toMatchObject({ text: "Look", files: [file] });
    fold.add(event("message.admitted", { ...run, messageIds: ["e1"] }));
    expect(fold.transcript().rows[0]).toMatchObject({ kind: "human", text: "Look", files: [file] });
    fold.add(message("Plain"));
    expect(fold.waiting().messages[0]).not.toHaveProperty("files");
  });

  it("carries the images a reply and a call's result give back, a reply of only images shown", () => {
    seq = 0;
    const file = { type: "file", fileId: "f1", mediaType: "image/png", size: 3 };
    const fold = createFold();
    fold.add(event("message.started", { ...run, messageId: "m1", model: "a/b" }));
    fold.add(
      event("message.completed", { ...run, messageId: "m1", parts: [file], status: "completed" }),
    );
    fold.add(
      event("tool.requested", {
        ...run,
        callId: "c1",
        messageId: "m1",
        toolId: "pics.draw",
        input: {},
        risk: "normal",
        waits: false,
      }),
    );
    fold.add(event("tool.ran", { ...run, callId: "c1", ok: true, ms: 3, files: [file] }));
    const [reply, call] = fold.transcript().rows;
    expect(reply).toMatchObject({ kind: "agent", text: "", files: [file] });
    expect(call).toMatchObject({ kind: "tool", files: [file] });
    expect(fold.turnAt(0)).toEqual({ continued: false, model: "a/b" });
  });

  it("changes a call as it is decided and runs, and the turn of the calls before a reply", () => {
    seq = 0;
    const requested = (callId: string) =>
      event("tool.requested", {
        ...run,
        callId,
        messageId: "m1",
        toolId: "thread.rename",
        input: { title: "Looms" },
        risk: "normal",
        waits: callId === "c1",
      });
    const { fold, changes } = folded(
      message("// Rename it", true),
      event("message.started", { ...run, messageId: "m1", model: "a/b" }),
      event("message.completed", { ...run, messageId: "m1", parts: [], status: "completed" }),
      requested("c1"),
      requested("c2"),
      event("tool.approved", { ...run, callId: "c1", scope: "once" }, ada),
      event("tool.ran", { ...run, callId: "c1", ok: true, ms: 3 }),
      event("message.started", { ...run, messageId: "m2", model: "a/c" }),
    );

    // The step that only called tools shows as its calls; the second call continues the turn.
    expect(fold.turnAt(1)).toBeNull();
    expect(changes[4]).toEqual([
      ["human", 1],
      ["agent", 3],
      ["tool", 4],
      ["tool", 5],
    ]);
    expect(changes[6]![2]).toEqual(["tool", 7]);
    // The reply names the turn's model, which changes the calls before it.
    expect(changes[7]).toEqual([
      ["human", 1],
      ["agent", 3],
      ["tool", 8],
      ["tool", 8],
      ["agent", 8],
    ]);
    expect([fold.turnAt(2), fold.turnAt(3), fold.turnAt(4)]).toEqual([
      { continued: false, model: "a/c" },
      { continued: true, model: "a/c" },
      { continued: true, model: "a/c" },
    ]);
  });

  it("keeps a call moved to the background as one row, settled by its job's result", () => {
    seq = 0;
    const { fold } = folded(
      event("message.started", { ...run, messageId: "m1", model: "a/b" }),
      event("tool.requested", {
        ...run,
        callId: "c1",
        messageId: "m1",
        toolId: "shell.run",
        input: {},
        risk: "normal",
        waits: false,
      }),
      event("tool.moved", { ...run, callId: "c1", ms: 40 }),
      event("tool.ran", { ...run, callId: "c1", ok: true, value: "done", ms: 90 }),
    );
    const tools = fold.transcript().rows.filter((row) => row.kind === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      id: "c1",
      messageId: "m1",
      background: true,
      moved: { seq: 3 },
      state: "completed",
      output: { ok: true, value: "done" },
    });
  });

  it("keeps an older log's move as two rows: the call and the job it became", () => {
    seq = 0;
    const { fold } = folded(
      event("tool.requested", {
        ...run,
        callId: "c1",
        messageId: "m1",
        toolId: "shell.run",
        input: {},
        risk: "normal",
        waits: false,
      }),
      event("tool.requested", {
        ...run,
        callId: "j1",
        messageId: "",
        toolId: "shell.run",
        input: {},
        risk: "normal",
        waits: false,
        background: true,
      }),
      event("tool.ran", {
        ...run,
        callId: "c1",
        ok: true,
        value: { movedToBackground: true, callId: "j1" },
        ms: 40,
      }),
    );
    const tools = fold.transcript().rows.filter((row) => row.kind === "tool");
    expect(tools.map((row) => [row.id, row.state, !!row.background, !!row.moved])).toEqual([
      ["c1", "completed", false, false],
      ["j1", "ready", true, false],
    ]);
  });

  it("starts a new turn when the agent resumes after a subagent notice", () => {
    const fold = createFold();
    const add = (type: string, data: object) => fold.add(event(type, data));
    add("message.started", { ...run, messageId: "first", model: "a/b" });
    add("message.completed", {
      ...run,
      messageId: "first",
      parts: [{ type: "text", text: "Checking" }],
      status: "completed",
    });
    add("notice", {
      kind: "agent.ended",
      source: { threadId: "child", name: "Reviewer", main: false },
      text: "Reviewer ended its run without reporting.",
      influence: [],
      wake: false,
    });
    add("message.started", { runId: "r2", messageId: "second", model: "a/b" });
    expect(fold.transcript().rows.map((_, i) => fold.turnAt(i)?.continued)).toEqual([
      false,
      undefined,
      false,
    ]);
    fold.transcript().rows.forEach((_, i) => {
      expect(fold.turnAt(i)).toEqual(agentTurnOf(fold.transcript().rows, i));
    });
    expect(fold.turnAt(2)).toEqual({ continued: false, model: "a/b" });
  });

  it("marks the replies a retry tries again as changed", () => {
    seq = 0;
    const { changes } = folded(
      event("message.started", { ...run, messageId: "m1" }),
      event("message.completed", { ...run, messageId: "m1", parts: [], status: "failed" }),
      event("run.failed", { ...run, error: "Down" }),
      event("run.created", { runId: "r2", reason: "retry", continuesRunId: "r1" }, ada),
    );

    expect(changes.at(-1)).toEqual([
      ["agent", 4],
      ["failure", 3],
    ]);
  });

  it("holds notices, other agents' messages among them, until taken in", () => {
    seq = 0;
    const fold = createFold();
    fold.add(
      event("notice", {
        kind: "message",
        source: { threadId: "h1", name: "Writer", main: false, callId: "c1" },
        text: "Draft one",
        influence: [],
        to: "agent",
      }),
    );
    fold.add(
      event("notice", {
        kind: "agent.ended",
        source: { threadId: "h2", name: "Critic", main: false, rowId: "r1" },
        text: "Critic ended its run without reporting.",
        influence: [{ userId: "ada", name: "Ada Lovelace", via: ["Agent", "Critic"] }],
      }),
    );
    expect(fold.waiting().notices).toHaveLength(2);
    fold.add(event("message.admitted", { ...run, messageIds: ["e1", "e2"] }));
    const { rows } = fold.transcript();
    expect(fold.waiting().notices).toEqual([]);
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "notice",
        type: "message",
        text: "Draft one",
        call: { threadId: "h1", callId: "c1" },
      }),
      expect.objectContaining({
        kind: "notice",
        type: "agent.ended",
        from: { threadId: "h2", name: "Critic", main: false },
        rowId: "r1",
        influence: [{ userId: "ada", name: "Ada Lovelace", via: ["Agent", "Critic"] }],
      }),
    ]);
  });
});
