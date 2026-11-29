// Images a call gives back, whoever makes it, a run, a script or a job: kept as files its thread
// holds and named on its result, for whoever reads the thread.

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import * as z from "zod";

import { createRunTraces } from "@/server/platform/kernel/tracing.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { PNG } from "@/server/app/testing/files.ts";
import { queries } from "@/server/app/testing/tracing.ts";
import type { ModelMessage } from "@/server/capabilities/models/gateway.ts";
import type { ToolSpec } from "@/server/capabilities/tools/registry.ts";
import type { ThreadDetail } from "@/shared/threads/detail.ts";
import { transcriptOf } from "@/shared/transcript.ts";

// A tool that draws as many pictures as asked.
const draw: ToolSpec<{ count: number }> = {
  name: "pics.draw",
  title: "Draw",
  description: "Draws pictures.",
  input: z.object({ count: z.number() }),
  risk: () => "normal",
  run: async ({ count }) =>
    Promise.resolve({
      ok: true,
      value: "Drawn.",
      files: Array.from({ length: count }, () => ({ data: new Uint8Array(PNG) })),
    }),
};

async function picThread(traced = false) {
  const t = await agentThread(
    {},
    {
      toolsets: [{ id: "pics", title: "Pics", source: "builtin", tools: [draw] }],
      ...(traced && { traces: createRunTraces() }),
    },
  );
  await t.start();
  let made = 0;
  // The model's next call, asking for the tool call.
  async function asks(toolId: string, input: unknown) {
    const call = await t.model.next();
    call.startStep();
    made += 1;
    call.toolCall(`c${made}`, toolId, input);
    call.endStep();
    call.end();
  }
  async function replies(text = "Done.") {
    (await t.model.next()).reply(text);
  }
  async function calls() {
    return transcriptOf(await t.events()).rows.flatMap((row) => (row.kind === "tool" ? [row] : []));
  }
  async function linked() {
    return (
      await t.db.execute<{ file_id: string }>(
        sql`select file_id from thread_file where thread_id = ${t.thread.id}`,
      )
    ).rows.map((row) => row.file_id);
  }
  const read = (cookie: string, fileId: string) =>
    t.api("GET", `/threads/${t.thread.id}/files/${fileId}`, cookie);
  return { ...t, asks, replies, calls, linked, read };
}

async function until(condition: () => boolean | Promise<boolean>) {
  for (let tries = 0; !(await condition()); tries++) {
    if (tries > 3000) throw new Error("never happened");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

describe("images a call gives back", () => {
  it("are kept as files named on its result, which whoever reads the thread may read", async () => {
    const t = await picThread();
    await t.post(t.ada, "Draw two");
    await t.asks("pics.draw", { count: 2 });
    await t.replies();
    await t.worker.idle();

    const [call] = await t.calls();
    expect(call!.files).toHaveLength(2);
    expect(call!.output).toEqual({ ok: true, value: "Drawn." });
    const ids = call!.files!.map((file) => file.fileId);
    expect((await t.linked()).toSorted()).toEqual(ids.toSorted());
    const detail = (await (
      await t.api("GET", `/threads/${t.thread.id}`, t.alan.cookie)
    ).json()) as ThreadDetail;
    expect(detail.rows.find((row) => row.id === call!.id)).toMatchObject({
      files: [{ fileId: ids[0] }, { fileId: ids[1] }],
    });
    expect((await t.read(t.alan.cookie, ids[0]!)).status).toBe(200);
    const joan = await t.signUp("Joan Clarke", "joan@example.com");
    expect((await t.read(joan.cookie, ids[0]!)).status).toBe(404);
  });

  it("from a script's call are kept the same way", async () => {
    const t = await picThread();
    await t.post(t.ada, "Script");
    await t.asks("scripts.run", { code: 'await call_tool("pics__draw", {"count": 1})\n"ok"' });
    await t.replies();
    await t.worker.idle();
    const made = (await t.calls()).find((call) => call.toolId === "pics.draw");
    expect(made?.within).toBeDefined();
    expect(made?.files).toHaveLength(1);
  });

  it("from a job are kept the same way", async () => {
    const t = await picThread();
    await t.post(t.ada, "Job");
    await t.asks("jobs.start", { tool: "pics.draw", input: { count: 1 } });
    await t.replies("Started.");
    await until(async () =>
      (await t.calls()).some((call) => call.background && call.files?.length === 1),
    );
    await t.worker.idle();
    expect(await t.linked()).toHaveLength(1);
  });

  it("go with a fork, with a reply's, and an image-only message lists as Image", async () => {
    const t = await picThread();
    await t.post(t.ada, "Draw");
    await t.asks("pics.draw", { count: 1 });
    const call = await t.model.next();
    call.startStep();
    call.file(new Uint8Array(PNG));
    call.endStep();
    call.end();
    await t.worker.idle();
    expect(await t.linked()).toHaveLength(2);
    const thread = async () =>
      (
        await t.db.execute<{ last_message_text: string }>(
          sql`select last_message_text from thread where id = ${t.thread.id}`,
        )
      ).rows[0]!.last_message_text;
    expect(await thread()).toBe("Image");

    const reply = transcriptOf(await t.events()).rows.findLast((row) => row.kind === "agent")!;
    const res = await t.api("POST", `/threads/${t.thread.id}/fork`, t.ada.cookie, {
      rowId: reply.id,
    });
    expect(res.status).toBe(200);
    const fork = (await res.json()) as { id: string };
    const held = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from thread_file where thread_id = ${fork.id}`,
    );
    expect(held.rows[0]!.n).toBe(2);
  });
});

describe("images given back, as the model next reads them", () => {
  it("follow their call's result, and a reply's follow it, bytes and all", async () => {
    const t = await picThread();
    await t.models.seeing(["codex/gpt-big"]);
    await t.post(t.ada, "Draw");
    await t.asks("pics.draw", { count: 1 });
    const after = await t.model.next();
    expect(after.request.messages.at(-1)).toEqual({
      role: "user",
      text: "[Images returned by pics__draw]",
      files: [expect.objectContaining({ mediaType: "image/png", data: PNG })],
    });
    after.startStep();
    after.file(new Uint8Array(PNG));
    after.endStep();
    after.end();
    await t.worker.idle();

    await t.post(t.ada, "And now?");
    const next = await t.model.next();
    const sent = next.request.messages.flatMap((message) =>
      message.role === "user" && message.files ? [message.text] : [],
    );
    expect(sent).toEqual(["[Images returned by pics__draw]", "[Images from your reply]"]);
    next.reply("Two pictures.");
    await t.worker.idle();
  });

  it("of a job go with the notice that it ended", async () => {
    const t = await picThread();
    await t.models.seeing(["codex/gpt-big"]);
    await t.post(t.ada, "Job");
    await t.asks("jobs.start", { tool: "pics.draw", input: { count: 1 } });
    // The notice is taken in by the run that started the job or wakes the next, as the job ends.
    let told: ModelMessage | undefined;
    while (!told) {
      const call = await t.model.next();
      told = call.request.messages.find(
        (message) => message.role === "user" && message.text.includes("finished"),
      );
      call.reply("Noted.");
    }
    expect(told).toMatchObject({
      files: [expect.objectContaining({ mediaType: "image/png", data: PNG })],
    });
    await t.worker.idle();
  });

  it("are left out for a model that takes none, their result naming them", async () => {
    const t = await picThread();
    await t.post(t.ada, "Draw");
    await t.asks("pics.draw", { count: 1 });
    const after = await t.model.next();
    expect(after.request.messages.at(-1)).toMatchObject({ role: "tool" });
    after.reply("Done.");
    await t.worker.idle();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("queries of images a call gives back", () => {
  it("are as many however many images it gives back, recorded and read", async () => {
    const drawn = async (count: number) => {
      const t = await picThread(true);
      const run = await queries(async () => {
        await t.post(t.ada, "Draw");
        await t.asks("pics.draw", { count });
        await t.replies();
        await t.worker.idle();
      }, "run");
      const page = await queries(async () => {
        const res = await t.api("GET", `/threads/${t.thread.id}`, t.ada.cookie);
        expect(res.status).toBe(200);
        await res.text();
      });
      return { run: run.count, page: page.count };
    };
    const one = await drawn(1);
    expect(one.run).toBeGreaterThan(0);
    expect(await drawn(5)).toEqual(one);
    expect((await drawn(10)).page).toBe(one.page);
  });
});
