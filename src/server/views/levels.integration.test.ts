// How much of a space reaches each reader, as they meet it: all its new threads, only those they
// follow, or nothing, in list status, the sidebar's count and the filtered pages; and following
// every new thread while they choose to. Arranged and read through the API.

import { describe, it } from "vite-plus/test";

import {
  eventually,
  expect,
  type Person,
  type World,
  world,
} from "@/server/app/testing/contract.ts";
import type { Page } from "@/shared/paging.ts";
import type { ThreadListItem, ThreadSidebar } from "@/shared/threads/list.ts";

async function status(w: World, who: Person, threadId = w.threadId) {
  return (await w.listed(who, threadId)).status;
}

async function sidebar(w: World, who: Person) {
  return w.json<ThreadSidebar>(
    await w.api("GET", `/spaces/${w.spaceId}/threads/sidebar`, who.cookie),
  );
}

async function level(w: World, who: Person, spaceId = w.spaceId) {
  return w.json<{ level: string; followNew: boolean }>(
    await w.api("GET", `/spaces/${spaceId}/level`, who.cookie),
  );
}

async function shown(w: World, who: Person, show: "unread" | "needs-you") {
  const page = await w.json<Page<ThreadListItem>>(
    await w.api("GET", `/spaces/${w.spaceId}/threads/page?limit=50&show=${show}`, who.cookie),
  );
  return page.items.map((item) => item.id);
}

// The SQL that picks a page's rows agrees with the status each row is given, for every thread.
async function agrees(w: World, who: Person) {
  const list = await w.json<ThreadListItem[]>(
    await w.api("GET", `/spaces/${w.spaceId}/threads`, who.cookie),
  );
  const unread = await shown(w, who, "unread");
  const needs = await shown(w, who, "needs-you");
  for (const item of list) {
    expect(unread.includes(item.id), item.id).toBe(item.status === "unread");
    expect(needs.includes(item.id), item.id).toBe(
      item.status === "waiting" || item.status === "failed",
    );
  }
}

// Ada starts a thread, which the agent answers.
async function started(w: World, text: string) {
  const id = await w.start(w.ada, text);
  await w.answers(id, "Answered.");
  await w.settled();
  return id;
}

describe("a space's level", () => {
  it("is followed with new threads unfollowed until chosen, and only for those who see it", async () => {
    const w = await world();
    expect(await level(w, w.grace)).toEqual({ level: "followed", followNew: false });
    const stranger = await w.signUp("Hedy Lamarr", "hedy@example.com");
    expect((await w.api("GET", `/spaces/${w.spaceId}/level`, stranger.cookie)).status).toBe(404);
    expect(await w.level(stranger, { level: "all" })).toBe(404);
    expect(await w.level(w.grace, { level: "loud" as "all" })).toBe(400);
    // A viewer chooses their own.
    expect(await w.level(w.alan, { level: "mute" })).toBe(200);
    expect(await level(w, w.alan)).toEqual({ level: "mute", followNew: false });
    expect(await level(w, w.grace)).toEqual({ level: "followed", followNew: false });

    const other = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.grace.cookie, { name: "Elsewhere" }),
    );
    expect(await w.level(w.grace, { level: "all", followNew: true }, other.id)).toBe(200);
    expect(await level(w, w.grace, other.id)).toEqual({ level: "all", followNew: true });
    expect(await level(w, w.grace)).toEqual({ level: "followed", followNew: false });
    // What is left out stays.
    expect(await w.level(w.grace, { followNew: false }, other.id)).toBe(200);
    expect(await level(w, w.grace, other.id)).toEqual({ level: "all", followNew: false });
  });

  it("at all brings threads started since to unread until first opened", async () => {
    const w = await world();
    const before = await started(w, "Before");
    expect(await w.level(w.grace, { level: "all" })).toBe(200);
    const fresh = await started(w, "Fresh");

    expect(await status(w, w.grace, fresh)).toBe("unread");
    expect(await status(w, w.grace, before)).toBe("read");
    // Choosing all again keeps the time it was first chosen.
    expect(await w.level(w.grace, { level: "all" })).toBe(200);
    expect(await status(w, w.grace, fresh)).toBe("unread");
    expect((await sidebar(w, w.grace)).threads.find((item) => item.id === fresh)?.status).toBe(
      "unread",
    );
    expect(await status(w, w.alan, fresh)).toBe("read");
    await agrees(w, w.grace);

    const { lastEventSeq } = (await w.detail(w.grace, fresh)).thread;
    expect(await w.act(w.grace, "PUT", "/read", { seq: lastEventSeq }, fresh)).toBe(200);
    expect(await status(w, w.grace, fresh)).toBe("read");
    // Not following it, the next reply does not reach them.
    await w.post(w.ada, "More", "steer", fresh);
    await w.answers(fresh, "More.");
    await w.settled();
    expect(await status(w, w.grace, fresh)).toBe("read");
    await agrees(w, w.grace);
  });

  it("at mute silences the space, and its follows work again once back", async () => {
    const w = await world();
    await w.follow(w.grace);
    expect(await w.level(w.grace, { level: "mute" })).toBe(200);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    expect(await status(w, w.grace)).toBe("read");
    expect((await w.listed(w.grace)).standing).toMatchObject({ following: true, muted: true });
    await agrees(w, w.grace);
    expect(await w.level(w.grace, { level: "followed" })).toBe(200);
    expect(await status(w, w.grace)).toBe("unread");
    await agrees(w, w.grace);

    // A call only Grace may decide, in Grace's own thread.
    const own = await w.start(w.grace, "Do the guarded thing");
    await w.asks(own, ["probe.guarded", { label: "a" }]);
    await eventually(
      () => w.shown(w.grace, own),
      (seen) => seen.run === "decision",
    );
    expect(await status(w, w.grace, own)).toBe("waiting");
    expect(await w.level(w.grace, { level: "mute" })).toBe(200);
    expect(await status(w, w.grace, own)).toBe("paused");
    expect((await sidebar(w, w.grace)).needsYou).toBe(0);
    await agrees(w, w.grace);
    expect(await w.level(w.grace, { level: "followed" })).toBe(200);
    expect(await status(w, w.grace, own)).toBe("waiting");
    expect((await sidebar(w, w.grace)).needsYou).toBe(1);
  });

  it("at mute hides a failed run until back", async () => {
    const w = await world();
    await w.follow(w.grace);
    await w.post(w.ada, "Hello");
    (await w.next(w.threadId)).fail("The provider said no.");
    await w.settled();
    expect(await status(w, w.grace)).toBe("failed");
    expect(await w.level(w.grace, { level: "mute" })).toBe(200);
    expect(await status(w, w.grace)).toBe("read");
    await agrees(w, w.grace);
    expect(await w.level(w.grace, { level: "followed" })).toBe(200);
    expect(await status(w, w.grace)).toBe("failed");
  });

  it("follows every new thread while chosen, and keeps them after", async () => {
    const w = await world();
    const before = await started(w, "Before");
    expect(await w.level(w.grace, { followNew: true })).toBe(200);
    const fresh = await started(w, "Fresh");

    expect((await w.listed(w.grace, fresh)).standing.following).toBe(true);
    expect((await w.detail(w.grace, fresh)).following).toBe(true);
    expect((await w.listed(w.grace, before)).standing.following).toBe(false);
    expect(await status(w, w.grace, fresh)).toBe("unread");
    const { lastEventSeq } = (await w.detail(w.grace, fresh)).thread;
    expect(await w.act(w.grace, "PUT", "/read", { seq: lastEventSeq }, fresh)).toBe(200);
    await w.post(w.ada, "More", "steer", fresh);
    await w.answers(fresh, "More.");
    await w.settled();
    expect(await status(w, w.grace, fresh)).toBe("unread");
    await agrees(w, w.grace);

    // Unfollowing one sticks.
    const left = await started(w, "Left");
    await w.follow(w.grace, false, left);
    expect((await w.detail(w.grace, left)).following).toBe(false);

    expect(await w.level(w.grace, { followNew: false })).toBe(200);
    const newer = await started(w, "Newer");
    expect((await w.detail(w.grace, fresh)).following).toBe(true);
    expect((await w.detail(w.grace, left)).following).toBe(false);
    expect((await w.detail(w.grace, newer)).following).toBe(false);
    expect((await w.detail(w.grace, before)).following).toBe(false);
  });

  it("lifts a subagent's decision under an automatically followed thread", async () => {
    const w = await world();
    expect(await w.level(w.grace, { followNew: true })).toBe(200);
    const id = await w.start(w.ada, "Get help");
    await w.asks(id, ["subagents.start", { name: "Researcher", task: "Look into it" }]);
    await w.answers(id, "Started one.");
    const list = async () =>
      w.json<ThreadListItem[]>(await w.api("GET", `/spaces/${w.spaceId}/threads`, w.grace.cookie));
    const child = await eventually(
      async () =>
        (await list())
          .find((item) => item.id === id)
          ?.subagents?.find((subagent) => subagent.name === "Researcher")?.threadId ?? null,
      (found) => found !== null,
    );
    await w.asks(child!, ["probe.guarded", { label: "a" }]);
    await eventually(
      () => w.shown(w.grace, child!),
      (seen) => seen.run === "decision",
    );
    expect((await w.detail(w.grace, child!)).following).toBe(true);
    expect(await status(w, w.grace, id)).toBe("waiting");
    expect(await status(w, w.alan, id)).toBe("paused");
    await agrees(w, w.grace);
  });

  it("at mute wins over following every new thread", async () => {
    const w = await world();
    expect(await w.level(w.grace, { level: "mute", followNew: true })).toBe(200);
    const fresh = await started(w, "Fresh");
    expect((await w.listed(w.grace, fresh)).standing).toMatchObject({
      following: true,
      muted: true,
      asNew: false,
    });
    expect(await status(w, w.grace, fresh)).toBe("read");
    expect(await w.level(w.grace, { level: "all" })).toBe(200);
    // Picking all later makes nothing started before new.
    expect((await w.listed(w.grace, fresh)).standing.asNew).toBe(false);
    expect(await status(w, w.grace, fresh)).toBe("unread");
    await agrees(w, w.grace);
  });

  it("may be chosen in a space the person is in while it is not archived, as its summary says", async () => {
    const w = await world();
    const listed = async (who: Person, org?: string) =>
      w.json<{ id: string; hear: boolean }[]>(
        await w.api("GET", "/spaces", who.cookie, undefined, org),
      );
    expect((await listed(w.alan)).find((space) => space.id === w.spaceId)?.hear).toBe(true);

    const team = await w.teamThread();
    const { grace } = team;
    const own = (await w.detail(grace, team.threadId)).thread.spaceId;
    const put = async () =>
      (await w.api("PUT", `/spaces/${own}/level`, grace.cookie, { level: "mute" }, grace.orgId))
        .status;
    expect((await listed(grace, grace.orgId)).find((space) => space.id === own)?.hear).toBe(true);
    expect(await put()).toBe(200);
    expect(await team.archive()).toBe(200);
    expect((await listed(grace, grace.orgId)).find((space) => space.id === own)?.hear).toBe(false);
    expect(await put()).toBe(403);
  });

  it("does not hold for the threads shared with a guest", async () => {
    const w = await world();
    const hedy = await w.guest("Hedy Lamarr", "hedy@example.com");
    await w.follow(hedy);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    const shared = async () =>
      w.json<{ id: string; status: string; standing: { muted: boolean } }[]>(
        await w.api("GET", "/shared-threads", hedy.cookie),
      );
    expect((await shared())[0]).toMatchObject({ status: "unread", standing: { muted: false } });
  });
});
