// Following a thread as its readers meet it: only a thread they follow needs them or has something
// new for them, in its list status, the sidebar's count, the filtered pages and the list feed. They
// follow from its menu, and sending a message follows it. Arranged and read through the API.

import { describe, it } from "vite-plus/test";

import {
  eventually,
  expect,
  MINUTE,
  type Person,
  type World,
  world,
} from "@/server/app/testing/contract.ts";
import type { Page } from "@/shared/paging.ts";
import type { ThreadListItem, ThreadSidebar } from "@/shared/threads/list.ts";

async function status(w: World, who: Person) {
  return (await w.listed(who)).status;
}

async function sidebar(w: World, who: Person) {
  return w.json<ThreadSidebar>(
    await w.api("GET", `/spaces/${w.spaceId}/threads/sidebar`, who.cookie),
  );
}

// The ids of the threads the page of the space's table lists for the reader, shown so.
async function shown(w: World, who: Person, show: "unread" | "needs-you") {
  const page = await w.json<Page<ThreadListItem>>(
    await w.api("GET", `/spaces/${w.spaceId}/threads/page?limit=50&show=${show}`, who.cookie),
  );
  return page.items.map((item) => item.id);
}

// The SQL that picks a page's rows agrees with the status each row is given.
async function agrees(w: World, who: Person) {
  const { status: now } = await w.listed(who);
  const unread = await shown(w, who, "unread");
  const needs = await shown(w, who, "needs-you");
  expect(unread.includes(w.threadId)).toBe(now === "unread");
  expect(needs.includes(w.threadId)).toBe(now === "waiting" || now === "failed");
}

describe("following a thread", () => {
  it("brings new messages only to those who follow it", async () => {
    const w = await world();
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();

    expect(await status(w, w.ada)).toBe("unread");
    expect(await status(w, w.grace)).toBe("read");
    expect((await sidebar(w, w.grace)).needsYou).toBe(0);
    await agrees(w, w.ada);
    await agrees(w, w.grace);

    await w.follow(w.grace);
    await w.post(w.ada, "Again");
    await w.answers(w.threadId, "Again.");
    await w.settled();
    expect(await status(w, w.grace)).toBe("unread");
    await agrees(w, w.grace);

    await w.follow(w.grace, false);
    expect(await status(w, w.grace)).toBe("read");
    await w.post(w.ada, "Once more");
    await w.answers(w.threadId, "Once more.");
    await w.settled();
    expect(await status(w, w.grace)).toBe("read");
    await agrees(w, w.grace);
  });

  it("is set by sending a message, again after unfollowing, and is idempotent", async () => {
    const w = await world();
    expect((await w.detail(w.grace)).following).toBe(false);
    await w.post(w.grace, "// Mine");
    expect((await w.listed(w.grace)).standing.following).toBe(true);
    expect((await w.detail(w.grace)).following).toBe(true);

    await w.follow(w.grace, false);
    await w.follow(w.grace, false);
    expect((await w.detail(w.grace)).following).toBe(false);
    await w.post(w.grace, "// Mine again");
    expect((await w.detail(w.grace)).following).toBe(true);
    await w.follow(w.grace);
    expect((await w.detail(w.grace)).following).toBe(true);
  });

  it("is set by editing a message and sending it again", async () => {
    const w = await world();
    await w.post(w.grace, "Go");
    await w.answers(w.threadId, "Gone.");
    await w.settled();
    await w.follow(w.grace, false);
    const message = (await w.detail(w.grace)).rows[0]!;
    expect(
      await w.act(w.grace, "POST", "/history", { action: "edit", rowId: message.id, text: "Went" }),
    ).toBe(200);
    expect((await w.detail(w.grace)).following).toBe(true);
    await w.answers(w.threadId, "Went.");
    await w.settled();
  });

  it("may be set by anyone who reads the thread, and by no one else", async () => {
    const w = await world();
    expect(await w.act(w.alan, "PUT", "/follow", { following: true })).toBe(200);
    expect((await w.detail(w.alan)).can.follow).toBe(true);
    expect((await w.detail(w.alan)).following).toBe(true);
    const stranger = await w.signUp("Hedy Lamarr", "hedy@example.com");
    expect(await w.act(stranger, "PUT", "/follow", { following: true })).toBe(404);
    expect(await w.act(w.alan, "PUT", "/follow", {})).toBe(400);
  });

  it("may only be stopped in an archived space", async () => {
    const w = await world();
    const team = await w.teamThread();
    expect(await team.follow()).toBe(200);
    expect(await team.archive()).toBe(200);
    expect(await team.can()).toMatchObject({ follow: false, unfollow: true });
    expect(await team.follow(false)).toBe(200);
    expect(await team.follow()).toBe(403);
  });

  it("decides whether a decision the reader may make needs them", async () => {
    const w = await world();
    await w.post(w.ada, "Do the guarded thing");
    await w.asks(w.threadId, ["probe.guarded", { label: "a" }]);
    await eventually(
      () => w.shown(),
      (seen) => seen.run === "decision",
    );

    expect(await status(w, w.grace)).toBe("paused");
    expect((await sidebar(w, w.grace)).needsYou).toBe(0);
    await agrees(w, w.grace);
    expect(await status(w, w.ada)).toBe("waiting");
    expect((await sidebar(w, w.ada)).needsYou).toBe(1);

    await w.follow(w.grace);
    expect(await status(w, w.grace)).toBe("waiting");
    expect((await sidebar(w, w.grace)).needsYou).toBe(1);
    await agrees(w, w.grace);
  });

  it("shows a failed run only to those who follow", async () => {
    const w = await world();
    await w.post(w.ada, "Hello");
    (await w.next(w.threadId)).fail("The provider said no.");
    await w.settled();

    expect(await status(w, w.ada)).toBe("failed");
    expect(await status(w, w.grace)).toBe("read");
    expect((await sidebar(w, w.grace)).needsYou).toBe(0);
    await agrees(w, w.grace);
    await w.follow(w.grace);
    expect(await status(w, w.grace)).toBe("failed");
    await agrees(w, w.grace);
  });

  it("of the thread that started a subagent covers the subagent's decisions", async () => {
    const w = await world();
    await w.post(w.ada, "Get help");
    await w.asks(w.threadId, ["subagents.start", { name: "Researcher", task: "Look into it" }]);
    await w.answers(w.threadId, "Started one.");
    const child = await eventually(
      () => w.subagentNamed("Researcher").catch(() => null),
      (found) => found !== null,
    );
    await w.asks(child!, ["probe.guarded", { label: "a" }]);
    await eventually(
      () => w.shown(w.ada, child!),
      (seen) => seen.run === "decision",
    );
    await w.settled();

    expect(await status(w, w.grace)).toBe("paused");
    expect(await status(w, w.ada)).toBe("waiting");
    await agrees(w, w.grace);
    await agrees(w, w.ada);
    // A subagent's thread is followed through the thread that started it.
    const subagent = await w.detail(w.grace, child!);
    expect(subagent.can.follow).toBe(false);
    expect(subagent.following).toBe(false);
    await w.follow(w.grace);
    expect(await status(w, w.grace)).toBe("waiting");
    expect((await w.detail(w.grace, child!)).following).toBe(true);
    await agrees(w, w.grace);

    // Following asked of the subagent's thread is the thread that started it.
    expect(await w.act(w.alan, "PUT", "/follow", { following: true }, child!)).toBe(200);
    expect((await w.detail(w.alan)).following).toBe(true);
    expect((await w.listed(w.alan)).standing.following).toBe(true);
  });

  it("is told on the follower's feed alone, here and on another instance", async () => {
    const w = await world();
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    const graceFeed = await w.feed(w.grace);
    const adaFeed = await w.feed(w.ada);
    await Promise.all([graceFeed.ready(), adaFeed.ready()]);

    await w.follow(w.grace);
    expect(await graceFeed.next()).toMatchObject({
      event: "thread",
      data: { thread: { id: w.threadId, status: "unread", standing: { following: true } } },
    });
    // Ada hears nothing of it through a beat.
    expect(await adaFeed.until(1)).toEqual([]);

    // Followed elsewhere, through an instance whose hints this one never hears.
    const other = await w.deaf();
    expect(await other.act(w.grace, "PUT", "/follow", { following: false })).toBe(200);
    const told = await graceFeed.nextThat((item) => item.event === "thread");
    expect(told.data).toMatchObject({
      thread: { id: w.threadId, status: "read", standing: { following: false } },
    });
    await Promise.all([graceFeed.close(), adaFeed.close()]);
  });

  it("is never set by a schedule's firing", async () => {
    const w = await world();
    await w.wakeUp(60, "Check the build");
    // Ada asked for it, which followed the thread.
    await w.follow(w.ada, false);
    expect(await w.later(2 * MINUTE)).toBe(1);
    await w.answers(w.threadId, "Checked.");
    await w.settled();
    for (const who of [w.ada, w.grace, w.alan]) {
      expect((await w.detail(who)).following).toBe(false);
    }
  });

  it("holds for a guest through the shared lists", async () => {
    const w = await world();
    const hedy = await w.guest("Hedy Lamarr", "hedy@example.com");
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    const sharedUnread = async () => {
      const page = await w.json<Page<{ id: string; status: string }>>(
        await w.api("GET", "/shared-threads/page?limit=50&show=unread", hedy.cookie),
      );
      return page.items.map((item) => item.id);
    };

    expect(await sharedUnread()).toEqual([]);
    await w.follow(hedy);
    expect(await sharedUnread()).toEqual([w.threadId]);
  });
});
