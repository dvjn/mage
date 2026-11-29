import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { openStream } from "@/server/app/testing/sse.ts";
import type { ThreadDetail } from "@/shared/threads/detail.ts";
import type { RowsPage, ShownRow } from "@/shared/threads/rows.ts";

import type { ThreadFollowItem } from "./thread.ts";

// A thread of `count` quiet asides from Ada, which wake no agent.
async function asides(count: number) {
  const workspace = await agentThread();
  const { log, ada, thread } = workspace;
  // Written as the asides they are, in one write.
  await log.write(thread.id, async (append) => {
    for (let i = 1; i <= count; i++) {
      await append({
        type: "message",
        actor: { kind: "user", userId: ada.userId },
        data: { parts: [{ type: "text", text: `// Note ${i}` }], quiet: true, mode: "steer" },
      });
    }
  });
  await workspace.queue.fromLog(thread.id);
  async function detail(who: { cookie: string }) {
    return (await (
      await workspace.api("GET", `/threads/${thread.id}`, who.cookie)
    ).json()) as ThreadDetail;
  }
  async function page(
    who: { cookie: string },
    before: number,
    limit?: number,
    at?: string,
    unreadFrom?: string,
  ) {
    const query = `before=${before}${limit ? `&limit=${limit}` : ""}${at ? `&at=${at}` : ""}${unreadFrom ? `&unreadFrom=${unreadFrom}` : ""}`;
    const res = await workspace.api("GET", `/threads/${thread.id}/rows?${query}`, who.cookie);
    return { status: res.status, body: (await res.json()) as RowsPage };
  }
  return { ...workspace, detail, page };
}

const orders = (rows: { order: number }[]) => [rows[0]?.order, rows.at(-1)?.order, rows.length];

describe("a thread's rows", () => {
  it("come as the newest page, and the pages before it down to the start", async () => {
    const { ada, detail, page } = await asides(250);

    const newest = await detail(ada);
    expect(orders(newest.rows)).toEqual([190, 249, 60]);
    expect(newest.before).toBe(190);
    expect(newest.newFrom).toBeNull();
    expect(newest.rows[0]).toMatchObject({ kind: "human", text: "// Note 191", seq: 191 });

    const middle = await page(ada, 190);
    expect(orders(middle.body.rows)).toEqual([130, 189, 60]);
    expect(middle.body.before).toBe(130);
    const first = await page(ada, 50);
    expect(orders(first.body.rows)).toEqual([0, 49, 50]);
    expect(first.body.before).toBeNull();
    expect(orders((await page(ada, 20, 5)).body.rows)).toEqual([15, 19, 5]);
  });

  it("come as a page reaching back to a row, for a link to it", async () => {
    const { ada, page } = await asides(250);
    const target = (await page(ada, 50)).body.rows[20]!;

    const reaching = (await page(ada, 150, undefined, target.id)).body;
    expect(orders(reaching.rows)).toEqual([20, 149, 130]);
    expect(reaching.rows[0]!.id).toBe(target.id);
    expect(reaching.before).toBe(20);
    // A row within the usual page, past it, or none by the id, gives the usual page.
    expect(orders((await page(ada, 150, undefined, reaching.rows[90]!.id)).body.rows)).toEqual([
      90, 149, 60,
    ]);
    expect(orders((await page(ada, 10, undefined, target.id)).body.rows)).toEqual([0, 9, 10]);
    expect(orders((await page(ada, 150, undefined, "nothing")).body.rows)).toEqual([90, 149, 60]);
  });

  it("reach back to the first row a reader has not seen, by one page more at most", async () => {
    const { grace, api, thread, detail } = await asides(250);
    // Seen up to 200: the 50 rows not seen are within the usual page.
    expect(
      (await api("PUT", `/threads/${thread.id}/read`, grace.cookie, { seq: 200 })).status,
    ).toBe(200);
    const near = await detail(grace);
    expect(near.newFrom).toBe(near.rows[10]!.id);
    expect(orders(near.rows)).toEqual([190, 249, 60]);
    expect(near.earlierUnread).toBe(0);
  });

  it("stop reaching back for what a reader has not seen a page past the usual one, and count the rest", async () => {
    const { grace, api, thread, detail, page } = await asides(250);
    // Seen up to 30: 220 rows are new, and the read reaches back to 130, two pages in all.
    expect((await api("PUT", `/threads/${thread.id}/read`, grace.cookie, { seq: 30 })).status).toBe(
      200,
    );
    const opened = await detail(grace);
    expect(orders(opened.rows)).toEqual([130, 249, 120]);
    expect(opened.before).toBe(130);
    // The row new from is further back, with the 100 rows new before the rows given.
    expect(opened.newFrom).toBe((await page(grace, 50)).body.rows[30]!.id);
    expect(opened.earlierUnread).toBe(100);
    expect(opened.rows[0]).toMatchObject({ seq: 131 });

    // Reading back to it takes all, and a page before says how many are still to read.
    const partial = await page(grace, 130, 60, undefined, opened.newFrom!);
    expect(partial.body.earlierUnread).toBe(40);
    const rest = await page(grace, 130, undefined, opened.newFrom!, opened.newFrom!);
    expect(orders(rest.body.rows)).toEqual([30, 129, 100]);
    expect(rest.body.earlierUnread).toBe(0);
  });

  it("refuse a bad place, and a reader who cannot see the thread", async () => {
    const { ada, page, signUp } = await asides(3);
    const stranger = await signUp("Hedy Lamarr", "hedy@example.com");

    expect((await page(ada, -1)).status).toBe(400);
    expect((await page(ada, 3, 61)).status).toBe(400);
    expect((await page(stranger, 3)).status).toBe(404);
  });

  it("say who may try a failed run again, until a run starts", async () => {
    const workspace = await agentThread();
    const { ada, alan, models, db, thread, worker, post, start, threads, posts, access, views } =
      workspace;
    // With no model listed, nothing can reply in its place.
    await models.default(null);
    await models.set([]);
    await db.execute(sql`update thread set model = null where id = ${thread.id}`);
    await start();
    await post(ada, "Hello");
    await worker.idle();
    const items: ThreadFollowItem[] = [];
    const { stop } = await views.thread.follow(
      ada,
      thread.id,
      (await threads.visible(ada, thread.id)).lastEventSeq,
      (item) => item !== "ended" && items.push(item),
    );

    expect(
      (await views.thread.detail(await access.require(ada, thread.id))).rows.at(-1),
    ).toMatchObject({
      kind: "failure",
      canRetry: true,
    });
    expect(
      (await views.thread.detail(await access.require(alan, thread.id))).rows.at(-1),
    ).toMatchObject({ canRetry: false });
    // Followed from the newest event, the row that may be tried again still comes once.
    expect(items).toMatchObject([{ kind: "rows", update: { rows: [{ canRetry: true }] } }]);

    // A message starts a run, which takes the retry away from the row while it stays as it was.
    await worker.stop();
    await posts.message(await access.require(ada, thread.id, "post"), "Again");
    await vi.waitFor(() => expect(items.length).toBeGreaterThan(1));
    stop();
    const update = items.at(-1);
    // The message before may now be restored from, as one follows it.
    expect(update?.kind === "rows" && update.update).toMatchObject({
      rows: [
        { kind: "human", text: "Hello", can: ["edit", "restore", "fork", "aside"] },
        { kind: "failure", seq: 4, canRetry: false },
        { kind: "human", text: "Again" },
      ],
      run: { waiting: null },
    });
  });
});

describe("following a thread's rows", () => {
  it("sends each row's turn again when a later row changes it", async () => {
    const workspace = await agentThread();
    const { ada, thread, model, worker, post, start, app } = workspace;
    await start();
    const stream = await openStream(app, ada.cookie, thread.id);
    await post(ada, "Hello");
    const call = await model.next();
    call.startStep();
    call.toolCall("call-1", "thread.info", {});
    call.endStep();
    call.end();
    const sent: ShownRow[] = [];
    // The call is sent before the reply after it has begun.
    const answer = await model.next();
    while (!sent.some((row) => row.kind === "tool" && row.state === "completed")) {
      const next = await stream.nextRows();
      if (next.sseEvent === "rows") sent.push(...next.rows);
    }
    answer.reply("Done.");
    await worker.idle();
    const done = (row: ShownRow) => row.kind === "agent" && !!row.text;
    while (!sent.some((row) => done(row))) {
      const next = await stream.nextRows();
      if (next.sseEvent === "rows") sent.push(...next.rows);
    }
    await stream.close();

    // The call opened the turn before the reply that names its model began.
    const tool = sent.filter((row) => row.kind === "tool");
    expect(tool[0]).toMatchObject({ turn: { continued: false, model: null } });
    expect(tool.at(-1)).toMatchObject({ turn: { continued: false, model: "codex/gpt-big" } });
    expect(tool.at(-1)!.seq).toBeGreaterThan(tool[0]!.seq);
  });
});
