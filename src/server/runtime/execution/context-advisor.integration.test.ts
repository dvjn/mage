import { describe, expect, it, vi } from "vite-plus/test";

import { APICallError } from "ai";

import { modelErrorOf } from "@/server/capabilities/models/hosts/ai-sdk-stream.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { threadDetailSchema } from "@/shared/threads/detail.ts";

import type { ThreadFollowItem } from "@/server/views/thread.ts";

// A thread whose model lists a context window of 200k tokens, unless told it lists none.
async function windowed(window: number | null = 200_000) {
  const workspace = await agentThread();
  if (window) await workspace.models.windows({ "codex/gpt-big": window });
  await workspace.start();
  // A reply of one step that took `input` tokens in and wrote 1000.
  async function replied(text: string, input: number) {
    await workspace.post(workspace.ada, text);
    const call = await workspace.model.next();
    call.startStep();
    call.delta("Done.");
    call.endStep({ inputTokens: input, outputTokens: 1000 });
    call.end();
    await workspace.worker.idle();
    return call;
  }
  async function detail(who = workspace.ada) {
    const res = await workspace.api("GET", `/threads/${workspace.thread.id}`, who.cookie);
    return threadDetailSchema.parse(await res.json());
  }
  return { ...workspace, replied, detail };
}

describe("the context a thread shows", () => {
  it("records each reply's model window, and shows the tokens left", async () => {
    const { replied, events, detail, alan } = await windowed();
    await replied("Hello", 149_000);

    const completed = (await events()).find((event) => event.type === "message.completed");
    expect(completed?.data).toMatchObject({ contextWindow: 200_000 });
    expect((await detail()).context).toEqual({
      used: 150_000,
      window: 200_000,
      free: 50_000,
      percent: 75,
      level: "warning",
      full: false,
      compact: true,
      offer: true,
    });
    // Someone who may not post sees it, without the compact.
    expect((await detail(alan)).context).toMatchObject({ free: 50_000, compact: false });
  });

  it("shows nothing for a model whose window is not known", async () => {
    const { replied, events, detail } = await windowed(null);
    await replied("Hello", 149_000);

    const completed = (await events()).find((event) => event.type === "message.completed");
    expect(completed?.data).not.toHaveProperty("contextWindow");
    expect((await detail()).context).toBeNull();
  });

  it("comes with each rows update as it now is", async () => {
    const { replied, views, ada, thread, threads } = await windowed();
    const items: ThreadFollowItem[] = [];
    const { stop } = await views.thread.follow(
      ada,
      thread.id,
      (await threads.visible(ada, thread.id)).lastEventSeq,
      (item) => item !== "ended" && items.push(item),
    );
    await replied("Hello", 49_000);
    await vi.waitFor(() =>
      expect(items.at(-1)).toMatchObject({ kind: "rows", update: { context: { free: 150_000 } } }),
    );
    stop();
  });
});

describe("the agent", () => {
  // The context notices in the thread, by level, and whether each is silent.
  async function told(events: () => Promise<{ type: string; data: unknown }[]>) {
    return (await events())
      .filter((event) => event.type === "notice")
      .map((event) => event.data as { kind: string; wake?: boolean; context?: { level?: number } })
      .filter((data) => data.kind === "context")
      .map((data) => [data.context?.level, data.wake]);
  }

  it("is told quietly as its context passes a level, and reads it at its next request", async () => {
    const { replied, events, runs, model, post, ada, worker } = await windowed();
    await replied("Hello", 149_000);

    expect(await told(events)).toEqual([[75, false]]);
    // The notice keeps no run going.
    expect((await runs()).map((run) => run.status)).toEqual(["completed"]);

    await post(ada, "Next");
    const next = await model.next();
    expect(next.texts.at(-1)).toContain("Context 75% used: 150k of 200k, 50k free.");
    next.startStep();
    next.endStep({ inputTokens: 151_000, outputTokens: 1000 });
    next.end();
    await worker.idle();
    // A level told already is not told again.
    expect(await told(events)).toEqual([[75, false]]);
  });

  it("is told between steps of one run, and again after a compaction", async () => {
    const { ada, api, thread, model, worker, post, events, replied } = await windowed();
    await post(ada, "Hello");
    const call = await model.next();
    call.startStep();
    call.toolCall("call-1", "thread.info", {});
    call.endStep({ inputTokens: 99_000, outputTokens: 1000 });
    call.end();
    // The next step reads what the step before passed.
    const after = await model.next();
    expect(after.texts.at(-1)).toContain("Context 50% used: 100k of 200k, 100k free.");
    after.startStep();
    after.delta("Two.");
    after.endStep({ inputTokens: 179_000, outputTokens: 1000 });
    after.end();
    await worker.idle();
    expect(await told(events)).toEqual([
      [50, false],
      [90, false],
    ]);

    await replied("Again", 10_000);
    const res = await api("POST", `/threads/${thread.id}/messages`, ada.cookie, {
      text: "/compact",
      command: { name: "compact", args: "" },
    });
    expect(res.status).toBe(202);
    (await model.next()).reply("Ada said hello.");
    await worker.idle();
    await replied("After", 149_000);
    expect((await told(events)).at(-1)).toEqual([75, false]);
  });

  it("is told nothing where its model's window is not known", async () => {
    const { replied, events } = await windowed(null);
    await replied("Hello", 189_000);
    expect(await told(events)).toEqual([]);
  });

  it("is not told of a level passed by the step that compacts", async () => {
    const { ada, model, worker, post, events } = await windowed();
    await post(ada, "Hello");
    const call = await model.next();
    call.startStep();
    call.toolCall("call-1", "thread.info", {});
    call.endStep({ inputTokens: 9_000, outputTokens: 1000 });
    call.end();
    const asking = await model.next();
    asking.startStep();
    asking.toolCall("call-2", "thread.compact", {});
    asking.endStep({ inputTokens: 149_000, outputTokens: 1000 });
    asking.end();
    (await model.next()).reply("Ada said hello.");
    const after = await model.next();
    expect(after.texts.join("\n")).not.toContain("Context 75% used");
    after.startStep();
    after.endStep({ inputTokens: 149_000, outputTokens: 1000 });
    after.end();
    await worker.idle();
    expect(await told(events)).toEqual([[75, false]]);
  });

  // The hints given in the thread, with the tokens each was counted at.
  async function hints(events: () => Promise<{ type: string; data: unknown }[]>) {
    return (await events())
      .filter((event) => event.type === "notice")
      .map((event) => event.data as { wake?: boolean; context?: { hint?: string; used: number } })
      .filter((data) => data.context?.hint)
      .map((data) => [data.context!.hint, data.context!.used, data.wake]);
  }

  it("is given a subagent hint with the level notice of the step that passed it, at its count", async () => {
    const { ada, model, worker, post, events } = await windowed();
    await post(ada, "Look around");
    const call = await model.next();
    call.startStep();
    for (let i = 0; i < 8; i++) call.toolCall(`call-${i}`, "thread.info", {});
    call.endStep({ inputTokens: 99_000, outputTokens: 1000 });
    call.end();
    const next = await model.next();
    const read = next.texts.at(-1);
    expect(read).toContain("Context 50% used: 100k of 200k");
    expect(read).toContain(
      "8 read-only calls in a row. Hand the reading still to do to a subagent",
    );
    next.reply("Done.");
    await worker.idle();
    expect(await hints(events)).toEqual([["subagent", 100_000, false]]);
  });

  it("is given a checkpoint hint after as many calls in its run, counted across its steps", async () => {
    const { ada, model, worker, post, events } = await windowed();
    await post(ada, "Rename it often");
    const step = async (calls: number, input: number) => {
      const call = await model.next();
      call.startStep();
      for (let i = 0; i < calls; i++) {
        call.toolCall(`call-${input}-${i}`, "thread.rename", { title: `T${i}` });
      }
      call.endStep({ inputTokens: input, outputTokens: 1000 });
      call.end();
    };
    await step(12, 99_000);
    await step(7, 110_000);
    await step(1, 120_000);
    const next = await model.next();
    expect(next.texts.at(-1)).toContain(
      "20 tool calls since the last checkpoint. Note what is done and what is left",
    );
    next.reply("Done.");
    await worker.idle();
    expect(await hints(events)).toEqual([["checkpoint", 121_000, false]]);
  });
});

describe("a thread too long for its model", () => {
  // The refusal Anthropic sends, sorted as its host sorts it.
  const tooLong = () =>
    modelErrorOf(
      new APICallError({
        message: "Bad request",
        url: "https://provider.example/v1/messages",
        requestBodyValues: {},
        statusCode: 400,
        responseHeaders: {},
        responseBody: JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "prompt is too long: 250000 tokens > 200000 maximum",
          },
        }),
      }),
      { explains: () => false },
    );

  it("fails as full, and recovers through compact, the plain summary taking over", async () => {
    const { ada, grace, alan, api, thread, model, worker, post, events, detail, replied } =
      await windowed();
    await replied("One", 100_000);
    await post(ada, "Two");
    (await model.next()).fail(tooLong());
    await worker.idle();

    const failed = (await events()).find((event) => event.type === "run.failed");
    expect(failed?.data).toMatchObject({ kind: "context" });
    expect((await detail()).context).toMatchObject({ full: true, free: 0, compact: true });
    expect((await detail(alan)).context).toMatchObject({ full: true, compact: false });

    // Nothing but a compaction is taken, from anyone who may post.
    const again = await api("POST", `/threads/${thread.id}/messages`, ada.cookie, { text: "Hi" });
    expect(again.status).toBe(409);
    const compact = { text: "/compact", command: { name: "compact", args: "" } };
    const viewer = await api("POST", `/threads/${thread.id}/messages`, alan.cookie, compact);
    expect(viewer.status).toBe(403);
    const res = await api("POST", `/threads/${thread.id}/messages`, grace.cookie, compact);
    expect(res.status).toBe(202);
    // The thread's own request is too long as well; the summary is asked for on its own.
    const own = await model.next();
    expect(own.request.sessionId).toBe(thread.id);
    own.fail(tooLong());
    const plain = await model.next();
    expect(plain.request.sessionId).toBe(`${thread.id}:compact`);
    plain.reply("Ada said one and two.");
    await worker.idle();
    expect((await detail()).context).toMatchObject({ full: false });

    await replied("Three", 20_000);
    expect((await detail()).context).toMatchObject({ full: false, free: 179_000 });
  });

  it("is full with no numbers when the window is not known", async () => {
    const { ada, model, worker, post, detail } = await windowed(null);
    await post(ada, "One");
    (await model.next()).fail(tooLong());
    await worker.idle();
    expect((await detail()).context).toEqual({
      level: "critical",
      full: true,
      compact: true,
      offer: true,
    });
  });
});
