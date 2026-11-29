import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { openFeed, openStream } from "@/server/app/testing/sse.ts";
import { setup } from "@/server/app/testing/workspace.ts";

// Posts quiet asides, which wake no agent, so the log holds only these messages.
async function withThread(messages: string[]) {
  const workspace = setup();
  const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
  const space = await workspace.yourSpace(ada.cookie);
  const thread = await workspace.createThread(ada.cookie, space.id);
  const post = (text: string) =>
    workspace.api("POST", `/threads/${thread.id}/messages`, ada.cookie, { text: `// ${text}` });
  for (const text of messages) await post(text);
  return { ...workspace, ada, thread, post };
}

describe("live thread events", () => {
  it("sends the rows changed after the cursor, then the rows each new event changes", async () => {
    const { app, ada, thread, post } = await withThread(["one", "two", "three"]);

    const stream = await openStream(app, ada.cookie, thread.id, { after: 1 });
    expect(stream.res.headers.get("content-type")).toContain("text/event-stream");
    const replayed = await stream.nextRows();
    await post("four");
    const four = await stream.nextRows();
    await stream.close();

    expect([replayed, four].map((update) => [update.sseId, update.seq, update.sseEvent])).toEqual([
      ["3", 3, "rows"],
      ["4", 4, "rows"],
    ]);
    expect(replayed.rows.map((row) => [row.order, row.seq])).toEqual([
      [1, 2],
      [2, 3],
    ]);
    // The message before may now be restored from, as one follows it.
    expect(four).toMatchObject({
      rows: [
        { kind: "human", text: "// three", can: ["edit", "restore", "fork", "aside"] },
        {
          kind: "human",
          order: 3,
          seq: 4,
          author: { kind: "user", name: "Ada Lovelace" },
          text: "// four",
          quiet: true,
          turn: null,
        },
      ],
      waiting: [],
      run: null,
    });
  });

  it("resumes after the Last-Event-ID a reconnecting browser sends", async () => {
    const { app, ada, thread } = await withThread(["one", "two", "three"]);

    const stream = await openStream(app, ada.cookie, thread.id, { lastEventId: "2" });
    const next = await stream.nextRows();
    await stream.close();

    expect(next.seq).toBe(3);
    expect(next.rows.map((row) => row.order)).toEqual([2]);
  });

  it("sends a heartbeat comment while nothing happens", async () => {
    const { app, ada, thread } = await withThread([]);

    const stream = await openStream(app, ada.cookie, thread.id);
    const frame = await stream.next();
    await stream.close();

    expect(frame).toEqual({ comment: "heartbeat" });
  });

  it("stops listening when the client goes away", async () => {
    const { app, ada, thread, listening } = await withThread(["one"]);

    const stream = await openStream(app, ada.cookie, thread.id);
    await stream.nextRows();
    expect(listening.count).toBe(1);
    await stream.close();

    await vi.waitFor(() => expect(listening.count).toBe(0));
  });

  it("ends the stream of a member who loses their place in the space", async () => {
    const { app, db, join, signUp, thread, listening } = await withThread(["one"]);
    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      thread.spaceId,
      "viewer",
    );

    const stream = await openStream(app, grace.cookie, thread.id);
    await stream.nextRows();
    await db.execute(sql`delete from space_member where subject_id = ${grace.userId}`);
    let frame = await stream.next();
    // Opened behind the log, the stream sent the thread itself after its rows.
    while (frame.comment === "heartbeat" || frame.event === "thread") frame = await stream.next();

    expect(frame.event).toBe("access-ended");
    await expect(stream.next()).rejects.toThrow("stream ended");
    expect(listening.count).toBe(0);
  });

  it("closes the stream untold when a read fails, so the browser connects again", async () => {
    const { app, ada, thread, listening, access, post } = await withThread(["one"]);

    const stream = await openStream(app, ada.cookie, thread.id);
    await stream.nextRows();
    vi.spyOn(access, "require").mockRejectedValue(new Error("connection terminated"));
    // A hint's read fails too, and is told by the next beat.
    await post("two");
    const frames: string[] = [];
    await expect(
      (async () => {
        for (;;) frames.push((await stream.next()).event ?? "comment");
      })(),
    ).rejects.toThrow("stream ended");

    expect(frames).not.toContain("access-ended");
    expect(listening.count).toBe(0);
  });

  it("ends the open streams when the server stops", async () => {
    const { app, ada, thread, listening, shutdown } = await withThread(["one"]);

    const stream = await openStream(app, ada.cookie, thread.id);
    const feed = await openFeed(app, ada.cookie);
    await Promise.all([stream.nextRows(), feed.next()]);
    // Opened behind the log, the stream sends the thread itself after its rows.
    expect((await stream.nextItem()).event).toBe("thread");
    shutdown.abort();

    await expect(stream.nextItem()).rejects.toThrow("stream ended");
    await expect(feed.nextItem()).rejects.toThrow("stream ended");
    expect(listening.count).toBe(0);
  });

  it("answers 404 for a thread the user cannot see and 400 for a bad cursor", async () => {
    const { app, ada, thread, signUp } = await withThread([]);
    const grace = await signUp("Grace Hopper", "grace@example.com");

    expect((await openStream(app, grace.cookie, thread.id)).res.status).toBe(404);
    const bad = await openStream(app, ada.cookie, thread.id, { lastEventId: "x" });
    expect(bad.res.status).toBe(400);
  });
});

describe("following a thread", () => {
  for (const when of ["before", "after"] as const) {
    it(`delivers a row added during the replay once, read ${when} it`, async () => {
      const { views, threadStore, ada, thread, posts, access } = await withThread(["one", "two"]);
      const postAs = async (id: string, text: string) =>
        posts.message(await access.require(ada, id, "post"), text);
      const eventsAfter = threadStore.eventsAfter.bind(threadStore);
      // An event arrives while the stored ones are being read.
      let arrived = false;
      threadStore.eventsAfter = async (id, after) => {
        const arrive = async () => {
          if (arrived) return;
          arrived = true;
          await postAs(id, "// three");
        };
        if (when === "before") await arrive();
        const stored = await eventsAfter(id, after);
        await arrive();
        return stored;
      };
      // Each message as delivered, with what the reader may do from it, which changes as messages
      // follow it.
      const delivered: string[] = [];

      const { stop } = await views.thread.follow(ada, thread.id, 0, (item) => {
        if (item === "ended" || item.kind !== "rows") return;
        for (const row of item.update.rows) {
          if (row.kind === "human") delivered.push(JSON.stringify([row.text, row.can]));
        }
      });
      // The stored ones are read once the stream is open.
      await vi.waitFor(() => expect(delivered.join()).toContain("// three"));
      threadStore.eventsAfter = eventsAfter;
      await postAs(thread.id, "// four");
      await vi.waitFor(() => expect(delivered.join()).toContain("// four"));
      stop();
      await postAs(thread.id, "// five");

      expect(new Set(delivered).size).toBe(delivered.length);
      const texts = delivered.map((each) => (JSON.parse(each) as [string])[0]);
      expect([...new Set(texts)]).toEqual(["// one", "// two", "// three", "// four"]);
    });
  }
});
