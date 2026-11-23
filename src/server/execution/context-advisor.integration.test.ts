import { describe, expect, it, vi } from "vite-plus/test";

import { agentThread } from "@/server/testing/agent-thread.ts";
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
      compact: true,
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
