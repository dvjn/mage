import { describe, expect, it } from "vite-plus/test";

import type { AnyThreadEvent } from "@/shared/threads/events.ts";
import { createFold } from "@/shared/transcript.ts";

let seq = 0;
function event(type: string, data: object): AnyThreadEvent {
  seq += 1;
  return {
    id: `e${seq}`,
    threadId: "t",
    seq,
    type,
    data,
    actor: { kind: "agent" },
    createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, seq)).toISOString(),
  };
}
const run = { runId: "r1" };

// A reply that took `input` tokens in and wrote 1000, to a model with the window when given.
function reply(input: number, contextWindow?: number) {
  const messageId = `m${seq + 1}`;
  return [
    event("message.started", { ...run, messageId }),
    event("message.completed", {
      ...run,
      messageId,
      parts: [{ type: "text", text: "Hi" }],
      status: "completed",
      usage: { inputTokens: input, outputTokens: 1000 },
      ...(contextWindow && { contextWindow }),
    }),
  ];
}

function fold(...events: AnyThreadEvent[]) {
  const made = createFold();
  for (const each of events) made.add(each);
  return made;
}

const compacted = (tokensBefore: number, tokensAfter: number) =>
  event("thread.compacted", { summary: "S", firstKeptSeq: 1, tokensBefore, tokensAfter });

describe("the context a fold keeps", () => {
  it("is the last request's tokens of its model's window", () => {
    const made = fold(...reply(50_000, 200_000), ...reply(99_000, 200_000));
    expect(made.transcript().context).toEqual({
      used: 100_000,
      window: 200_000,
      noticed: 0,
      full: false,
    });
  });

  it("is unknown before any reply, and has no window for a model whose window is not known", () => {
    expect(fold().transcript().context).toBeNull();
    expect(fold(...reply(50_000, 200_000), ...reply(9_000)).transcript().context).toEqual({
      used: 10_000,
      window: null,
      noticed: 0,
      full: false,
    });
  });

  it("is full once a run fails for a request too long, until a compaction or a reply", () => {
    const tooLong = event("run.failed", { ...run, error: "", kind: "context" });
    const made = fold(...reply(149_000, 200_000), tooLong);
    expect(made.transcript().context).toEqual({
      used: 200_000,
      window: 200_000,
      noticed: 0,
      full: true,
    });
    made.add(compacted(120_000, 10_000));
    expect(made.transcript().context).toMatchObject({ used: 90_000, full: false });
    made.add(tooLong);
    for (const each of reply(9_000, 200_000)) made.add(each);
    expect(made.transcript().context?.full).toBe(false);
  });

  it("is full with no window when the first request was too long", () => {
    const made = fold(event("run.failed", { ...run, error: "", kind: "context" }));
    expect(made.transcript().context).toEqual({ used: 0, window: null, noticed: 0, full: true });
    made.add(compacted(1_000, 100));
    expect(made.transcript().context).toBeNull();
  });

  it("is estimated after a compaction as the use less what the summary saved", () => {
    const made = fold(...reply(149_000, 200_000), compacted(120_000, 10_000));
    expect(made.transcript().context).toEqual({
      used: 40_000,
      window: 200_000,
      noticed: 0,
      full: false,
    });
    // Never below what the agent still reads.
    const small = fold(...reply(9_000, 200_000), compacted(120_000, 10_000));
    expect(small.transcript().context?.used).toBe(10_000);
  });

  it("keeps the highest level the agent was told of, until a compaction", () => {
    const notice = (level: number) =>
      event("notice", {
        kind: "context",
        source: { threadId: "t", name: "System", main: true },
        text: "Context",
        influence: [],
        wake: false,
        context: { level, used: 1, window: 2 },
      });
    const made = fold(...reply(149_000, 200_000), notice(75), notice(50));
    expect(made.transcript().context?.noticed).toBe(75);
    for (const each of reply(150_000, 200_000)) made.add(each);
    expect(made.transcript().context?.noticed).toBe(75);
    made.add(compacted(120_000, 10_000));
    expect(made.transcript().context?.noticed).toBe(0);
  });

  it("keeps what the agent was told across a reply whose window is not known", () => {
    const made = fold(...reply(149_000, 200_000));
    made.add(
      event("notice", {
        kind: "context",
        source: { threadId: "t", name: "System", main: true },
        text: "Context",
        influence: [],
        wake: false,
        context: { level: 75, used: 1, window: 2 },
      }),
    );
    for (const each of reply(9_000)) made.add(each);
    expect(made.transcript().context).toMatchObject({ window: null, noticed: 75 });
    for (const each of reply(150_000, 200_000)) made.add(each);
    expect(made.transcript().context).toMatchObject({ window: 200_000, noticed: 75 });
  });

  it("is each branch's own", () => {
    const made = fold(...reply(49_000, 200_000));
    const branch = made.fork();
    branch.add(event("branch.started", { kind: "retry", rowId: "m1" }));
    for (const each of reply(149_000, 200_000)) branch.add(each);
    expect(branch.transcript().context?.used).toBe(150_000);
    expect(made.transcript().context?.used).toBe(50_000);
  });

  it("is unknown once restored from a row, until the next reply", () => {
    const made = fold(
      ...reply(49_000, 200_000),
      event("branch.started", { kind: "restore", rowId: "m1" }),
    );
    expect(made.transcript().context).toBeNull();
    for (const each of reply(9_000, 200_000)) made.add(each);
    expect(made.transcript().context?.used).toBe(10_000);
  });
});
