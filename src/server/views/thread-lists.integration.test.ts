import { AsyncLocalStorage } from "node:async_hooks";

import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { setup } from "@/server/app/testing/workspace.ts";

// Ada's space with threads made straight in the store, titled as given, each newer than the last
// unless `at` gives them the same time; Ada and Grace follow each.
async function space() {
  const workspace = setup();
  const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
  const grace = await workspace.join(
    await workspace.signUp("Grace Hopper", "grace@example.com"),
    (await workspace.yourSpace(ada.cookie)).id,
    "messager",
  );
  const { id: spaceId } = await workspace.yourSpace(ada.cookie);
  let clock = Date.parse("2026-10-01T00:00:00Z");
  async function thread(title: string, { at = 0 } = {}) {
    const made = await workspace.threadStore.create({
      spaceId,
      model: null,
      createdBy: ada.userId,
    });
    await workspace.threadStore.update(made.id, { title });
    for (const reader of [ada, grace])
      await workspace.followStore.set(reader.userId, made.id, true);
    clock += 1000;
    await workspace.db.execute(
      sql`update thread set updated_at = ${new Date(at || clock)} where id = ${made.id}`,
    );
    return made.id;
  }
  async function said(threadId: string, userId: string, text: string) {
    const event = await workspace.threadStore.append(threadId, {
      type: "message",
      actor: { kind: "user", userId },
      data: { parts: [{ type: "text", text }], quiet: true, mode: "steer" },
    });
    await workspace.queue.fromLog(threadId);
    clock += 1000;
    await workspace.db.execute(
      sql`update thread set updated_at = ${new Date(clock)} where id = ${threadId}`,
    );
    return event.seq;
  }
  async function failed(threadId: string) {
    const created = await workspace.threadStore.append(threadId, {
      type: "run.created",
      actor: { kind: "agent" },
      data: { runId: `r-${threadId}`, reason: null, continuesRunId: null },
    });
    await workspace.threadStore.append(threadId, {
      type: "run.failed",
      actor: { kind: "agent" },
      data: { runId: `r-${threadId}`, error: "No" },
    });
    clock += 1000;
    await workspace.db.execute(
      sql`update thread set updated_at = ${new Date(clock)} where id = ${threadId}`,
    );
    return created.seq;
  }
  async function titles(
    reader: string,
    filter: Parameters<typeof workspace.threadStore.listed>[2] = {},
    window?: { limit: number; offset: number },
  ) {
    const { rows, total } = await workspace.threadStore.listed(reader, spaceId, filter, window);
    const byId = new Map(
      (
        await workspace.db.execute<{ id: string; title: string }>(sql`select id, title from thread`)
      ).rows.map((row) => [row.id, row.title]),
    );
    return { titles: rows.map((row) => byId.get(row.thread.id)), total };
  }
  return { ...workspace, ada, grace, spaceId, thread, said, failed, titles };
}

describe("a space's threads listed in the database", () => {
  it("pages by offset, newest first, counting every match", async () => {
    const { ada, thread, titles } = await space();
    for (const title of ["One", "Two", "Three", "Four", "Five"]) await thread(title);

    expect(await titles(ada.userId, {}, { limit: 2, offset: 0 })).toEqual({
      titles: ["Five", "Four"],
      total: 5,
    });
    expect(await titles(ada.userId, {}, { limit: 2, offset: 4 })).toEqual({
      titles: ["One"],
      total: 5,
    });
    expect(await titles(ada.userId, {}, { limit: 2, offset: 6 })).toEqual({ titles: [], total: 5 });
  });

  it("keeps threads active at the same moment in one order, by id", async () => {
    const { ada, thread, titles } = await space();
    const at = Date.parse("2026-10-02T00:00:00Z");
    const ids = await Promise.all(
      ["A", "B", "C", "D"].map(async (title) => [await thread(title, { at }), title] as const),
    );
    const expected = ids.toSorted(([a], [b]) => b.localeCompare(a)).map(([, title]) => title);

    const pages = (
      await Promise.all(
        [0, 2].map(async (offset) => (await titles(ada.userId, {}, { limit: 2, offset })).titles),
      )
    ).flat();
    expect(pages).toEqual(expected);
  });

  it("finds threads by title or by the text of their newest message only", async () => {
    const { ada, thread, said, titles } = await space();
    const looms = await thread("Looms");
    await said(looms, ada.userId, "About **engines**\n\nand  cards");
    const gears = await thread("Gears");
    await said(gears, ada.userId, "Old engines talk");
    await said(gears, ada.userId, "Newer words");
    await thread("Engine notes");

    expect((await titles(ada.userId, { text: "ENGINES AND" })).titles).toEqual(["Looms"]);
    expect((await titles(ada.userId, { text: "engine" })).titles).toEqual([
      "Engine notes",
      "Looms",
    ]);
    expect((await titles(ada.userId, { text: "untitled" })).titles).toEqual([]);
    expect((await titles(ada.userId, { text: "100%" })).titles).toEqual([]);
  });

  it("narrows by text and status together", async () => {
    const { ada, grace, thread, said, failed, titles } = await space();
    const inside = await thread("Alpha inside");
    await said(inside, grace.userId, "Hello");
    const quiet = await thread("Alpha quiet");
    await said(quiet, ada.userId, "Mine");
    const outside = await thread("Alpha outside");
    await said(outside, grace.userId, "Hello");
    const broken = await thread("Beta broken");
    await failed(broken);

    expect(await titles(ada.userId, { text: "alpha" }, { limit: 10, offset: 0 })).toEqual({
      titles: ["Alpha outside", "Alpha quiet", "Alpha inside"],
      total: 3,
    });
    expect(
      await titles(ada.userId, { text: "alpha", show: "unread" }, { limit: 10, offset: 0 }),
    ).toEqual({ titles: ["Alpha outside", "Alpha inside"], total: 2 });
    expect((await titles(ada.userId, { show: "unread" })).titles).toEqual([
      "Alpha outside",
      "Alpha inside",
    ]);
    // Grace wrote two of them; only Ada's message is news to her.
    expect((await titles(grace.userId, { show: "unread" })).titles).toEqual(["Alpha quiet"]);
    expect((await titles(ada.userId, { show: "maybe-needs-you" })).titles).toEqual(["Beta broken"]);
  });

  it("drops a failure the reader has seen, or one another run followed", async () => {
    const { ada, thread, failed, titles, threadStore, ...workspace } = await space();
    const broken = await thread("Broken");
    await failed(broken);
    const retried = await thread("Retried");
    await failed(retried);
    await threadStore.append(retried, {
      type: "run.created",
      actor: { kind: "agent" },
      data: { runId: "again", reason: "retry", continuesRunId: null },
    });
    expect((await titles(ada.userId, { show: "maybe-needs-you" })).titles).toEqual(["Broken"]);

    const seen = (await threadStore.find(broken))!.lastEventSeq;
    await workspace.api("PUT", `/threads/${broken}/read`, ada.cookie, { seq: seen });
    expect((await titles(ada.userId, { show: "maybe-needs-you" })).titles).toEqual([]);
  });

  it("lists a run waiting on a decision as one that may need the reader", async () => {
    const { ada, thread, titles, runStore, callStore, log, db } = await space();
    await thread("Idle");
    const asking = await thread("Asking");
    const run = await runStore.create({ threadId: asking, wokenBySeq: 0, createdBy: ada.userId });
    await db.execute(sql`update run set status = 'waiting' where id = ${run.id}`);
    // What it waits on.
    await log.write(asking, async (append) => {
      const call = { runId: run.id, callId: "ask", toolId: "probe.guarded", input: {} };
      const data = { ...call, messageId: "", risk: "ask" as const, waits: true };
      const requested = await append({ type: "tool.requested", actor: { kind: "agent" }, data });
      await callStore.insert([
        {
          threadId: asking,
          id: "ask",
          branchId: run.branchId,
          seq: requested.seq,
          runId: run.id,
          toolId: call.toolId,
          risk: "ask",
          status: "waiting",
          waitsFor: "decision",
          background: false,
        },
      ]);
    });

    expect((await titles(ada.userId, { show: "maybe-needs-you" })).titles).toEqual(["Asking"]);
    expect((await titles(ada.userId, { show: "unread" })).titles).toEqual([]);
  });
});

describe("a space's sidebar threads", () => {
  it("takes the newest few, with the count and what says something", async () => {
    const { ada, grace, thread, said, failed, threadStore, spaceId } = await space();
    const unread = await thread("Old news");
    await said(unread, grace.userId, "Hello");
    const broken = await thread("Old failure");
    await failed(broken);
    for (let n = 1; n <= 3; n++) await thread(`Top ${n}`);

    const { rows, total, failed: failures } = await threadStore.sidebar(ada.userId, spaceId, 2);
    expect(
      await Promise.all(rows.map(async (row) => (await threadStore.find(row.thread.id))?.title)),
    ).toEqual(["Top 3", "Top 2", "Old failure", "Old news"]);
    expect(total).toBe(5);
    expect(failures).toBe(1);
  });
});

describe("a list feed", () => {
  it("tells a thread its beat found once a read of it that failed works again", async () => {
    const t = await agentThread();
    const told: string[] = [];
    const feed = await t.views.lists.feed(t.ada, (item) => {
      if (item.kind === "thread") told.push(item.thread.id);
    });
    // Changed with nothing heard of it, the thread is found at the beat alone.
    await t.db.execute(sql`update thread set updated_at = now() where id = ${t.thread.id}`);
    const failing = vi.spyOn(t.runStore, "activeIn").mockRejectedValueOnce(new Error("reset"));
    await feed.recheck();
    await vi.waitFor(() => expect(failing).toHaveBeenCalled());
    expect(told).toEqual([]);
    failing.mockClear();
    await feed.recheck();
    await vi.waitFor(() => expect(told).toEqual([t.thread.id]));
    feed.stop();
  });

  it("reads a thread as of one moment, though its run ends between the reads", async () => {
    const t = await agentThread();
    const runId = (
      await t.runStore.create({ threadId: t.thread.id, wokenBySeq: 0, createdBy: null })
    ).id;
    await t.db.execute(sql`update run set status = 'running' where id = ${runId}`);
    await t.threadStore.append(t.thread.id, {
      type: "run.created",
      actor: { kind: "agent" },
      data: { runId, reason: null, continuesRunId: null },
    });
    // Outside whatever transaction the read is in, as another instance's write would be.
    const elsewhere = AsyncLocalStorage.snapshot();
    // The run fails as soon as its row has been read: its row and its failure in one commit.
    const ended = Promise.withResolvers<void>();
    const activeIn = t.runStore.activeIn.bind(t.runStore);
    vi.spyOn(t.runStore, "activeIn").mockImplementationOnce(async (ids) => {
      const active = await activeIn(ids);
      const failing = elsewhere(async () =>
        t.transact(async () => {
          await t.db.execute(sql`update run set status = 'failed' where id = ${runId}`);
          await t.threadStore.append(t.thread.id, {
            type: "run.failed",
            actor: { kind: "agent" },
            data: { runId, error: "No" },
          });
        }),
      );
      failing.then(() => ended.resolve(), ended.reject);
      // Where the read holds the database to itself, as one connection does, the failure waits
      // for it to end.
      await Promise.race([failing, new Promise((resolve) => setTimeout(resolve, 300))]);
      return active;
    });
    const told: { run: boolean; failed: boolean }[] = [];
    const feed = await t.views.lists.feed(t.ada, (item) => {
      if (item.kind === "thread") {
        told.push({ run: !!item.thread.standing.run, failed: !!item.thread.standing.failed });
      }
    });
    t.signals.changed({ threadId: t.thread.id });
    await ended.promise;
    await vi.waitFor(() => expect(told.length).toBeGreaterThan(0));
    // Running and not failed yet, or failed and over: never both.
    expect(told[0]).toEqual({ run: true, failed: false });
    feed.stop();
  });

  it("tells more threads than one flush reads over several, each once and in order", async () => {
    const t = await agentThread();
    const ids: string[] = [];
    for (let made = 0; made < 250; made += 1) {
      ids.push(
        (
          await t.threadStore.create({
            spaceId: t.space.id,
            model: null,
            createdBy: t.ada.userId,
          })
        ).id,
      );
    }
    const read = vi.spyOn(t.runStore, "activeIn");
    const told: string[] = [];
    const feed = await t.views.lists.feed(t.ada, (item) => {
      if (item.kind === "thread") told.push(item.thread.id);
    });
    await t.transact(async () => {
      for (const threadId of ids) t.signals.changed({ threadId });
    });
    await vi.waitFor(() => expect(told.length).toBeGreaterThanOrEqual(ids.length), {
      timeout: 10_000,
    });
    expect(told).toEqual(ids);
    expect(Math.max(...read.mock.calls.map(([asked]) => asked.length))).toBe(200);
    feed.stop();
  });
});
