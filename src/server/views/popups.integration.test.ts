// The list feed marks a thread's change with a pop-up when it newly reaches the reader: a reply in
// a thread they hear, a decision only they may make, a failed run, a new thread at the level all;
// and never what reached them before the feed opened, or what comes back as it was. Read on the
// feed stream.

import { describe, it } from "vite-plus/test";

import {
  eventually,
  expect,
  type Person,
  type World,
  world,
} from "@/server/app/testing/contract.ts";

type Feed = Awaited<ReturnType<World["feed"]>>;
type Told = Awaited<ReturnType<Feed["next"]>>;

const ofThread = (threadId: string) => (item: Told) =>
  item.event === "thread" && item.data.thread.id === threadId;

// The next change of the thread that the feed marks with a pop-up.
async function popped(feed: Feed, threadId: string) {
  const told = await feed.nextThat((item) => ofThread(threadId)(item) && !!item.data.popup);
  return told.data.popup as { tag: string; line: string };
}

// The pop-up of the reply with the line, past the one of the message it answers: a message and
// its reply are told in one change or in two, as the beats fall.
async function poppedReply(feed: Feed, threadId: string, message: string, line: string) {
  for (;;) {
    const popup = await popped(feed, threadId);
    if (popup.line === line) return popup;
    expect(popup.line).toBe(message);
  }
}

// What the feed marks with a pop-up through a few beats.
async function poppedAfter(feed: Feed, beats = 3) {
  return (await feed.until(beats)).flatMap((item) =>
    item.event === "thread" && item.data.popup ? [item.data.popup] : [],
  );
}

async function opened(w: World, who: Person) {
  const feed = await w.feed(who);
  await feed.ready();
  return feed;
}

describe("a pop-up", () => {
  it("marks a reply in a followed thread, for those who follow it", async () => {
    const w = await world();
    await w.follow(w.grace);
    const grace = await opened(w, w.grace);
    const alan = await opened(w, w.alan);

    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi there.\nMore below.");
    await w.settled();
    const popup = await poppedReply(grace, w.threadId, "Hello", "Hi there. More below.");
    expect(popup.tag).toMatch(new RegExp(`^${w.threadId}:unread:\\d+$`));
    expect(await poppedAfter(alan)).toEqual([]);

    // A second reply while still unread pops again, with a tag of its own.
    await w.post(w.ada, "Again");
    await w.answers(w.threadId, "Again.");
    await w.settled();
    const next = await poppedReply(grace, w.threadId, "Again", "Again.");
    expect(next.tag).not.toBe(popup.tag);

    // A change that leaves what reaches her as it was does not.
    expect(await w.act(w.ada, "PATCH", "", { title: "Renamed" })).toBe(200);
    await grace.nextThat(
      (item) => ofThread(w.threadId)(item) && item.data.thread.title === "Renamed",
    );
    await w.follow(w.grace, false);
    await w.follow(w.grace);
    expect(await poppedAfter(grace)).toEqual([]);
    await Promise.all([grace.close(), alan.close()]);
  });

  it("leaves a thread that was unread before the feed opened", async () => {
    const w = await world();
    await w.follow(w.grace);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    expect((await w.listed(w.grace)).status).toBe("unread");
    const grace = await opened(w, w.grace);

    await w.follow(w.grace, false);
    await w.follow(w.grace);
    const { lastEventSeq } = (await w.detail(w.grace)).thread;
    expect(await w.act(w.grace, "PUT", "/read", { seq: lastEventSeq })).toBe(200);
    expect(await poppedAfter(grace)).toEqual([]);
    await grace.close();
  });

  it("marks a decision only for those who may make it", async () => {
    const w = await world();
    await w.follow(w.grace);
    await w.follow(w.alan);
    const grace = await opened(w, w.grace);
    const alan = await opened(w, w.alan);

    await w.post(w.ada, "Do the guarded thing");
    await w.asks(w.threadId, ["probe.guarded", { label: "a" }]);
    expect((await popped(grace, w.threadId)).line).toBe("Needs your approval");
    expect(await poppedAfter(alan)).toEqual([]);
    await Promise.all([grace.close(), alan.close()]);
  });

  it("marks a question as one", async () => {
    const w = await world();
    await w.follow(w.grace);
    const grace = await opened(w, w.grace);
    await w.post(w.ada, "Ask me");
    await w.asks(w.threadId, [
      "thread.ask",
      {
        questions: [
          { question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B" }] },
        ],
      },
    ]);
    expect((await popped(grace, w.threadId)).line).toBe("Has a question for you");
    await grace.close();
  });

  it("marks a failed run for those who follow", async () => {
    const w = await world();
    await w.follow(w.grace);
    const grace = await opened(w, w.grace);
    const alan = await opened(w, w.alan);
    await w.post(w.ada, "Hello");
    (await w.next(w.threadId)).fail("The provider said no.");
    await w.settled();
    expect((await popped(grace, w.threadId)).line).toBe("Failed: The provider said no.");
    expect(await poppedAfter(alan)).toEqual([]);
    await Promise.all([grace.close(), alan.close()]);
  });

  it("marks a new thread at the level all, and nothing at mute", async () => {
    const w = await world();
    expect(await w.level(w.grace, { level: "all" })).toBe(200);
    const grace = await opened(w, w.grace);
    const fresh = await w.start(w.ada, "Fresh");
    await w.answers(fresh, "Answered.");
    await w.settled();
    expect((await popped(grace, fresh)).line).toBe("Answered.");

    await w.follow(w.grace);
    expect(await w.level(w.grace, { level: "mute" })).toBe(200);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.post(w.ada, "More", "steer", fresh);
    await w.answers(fresh, "More.");
    await w.settled();
    expect(await poppedAfter(grace)).toEqual([]);
    await grace.close();
  });

  it("marks a change found only by looking again, once", async () => {
    const w = await world();
    await w.follow(w.grace);
    const grace = await opened(w, w.grace);
    // An aside, which no run answers, through an instance whose hints this one never hears.
    const other = await w.deaf();
    expect(
      await other.act(w.ada, "POST", "/messages", { text: "// From elsewhere", mode: "steer" }),
    ).toBe(202);
    expect((await popped(grace, w.threadId)).line).toContain("From elsewhere");
    // Found again by the next beats, it is not marked again.
    expect(await poppedAfter(grace)).toEqual([]);
    await grace.close();
  });

  it("leaves a reply that came while unfollowed when the person follows after", async () => {
    const w = await world();
    const grace = await opened(w, w.grace);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi.");
    await w.settled();
    await grace.nextThat(
      (item) => ofThread(w.threadId)(item) && item.data.thread.status === "read",
    );
    await w.follow(w.grace);
    await grace.nextThat(
      (item) => ofThread(w.threadId)(item) && item.data.thread.status === "unread",
    );
    expect(await poppedAfter(grace)).toEqual([]);
    await grace.close();
  });

  it("does not tell a decision again on a feed opened anew", async () => {
    const w = await world();
    await w.follow(w.grace);
    const first = await opened(w, w.grace);
    await w.post(w.ada, "Do the guarded thing");
    await w.asks(w.threadId, ["probe.guarded", { label: "a" }]);
    expect((await popped(first, w.threadId)).line).toBe("Needs your approval");
    await first.close();

    const again = await opened(w, w.grace);
    await w.post(w.ada, "// While it waits");
    await again.nextThat(
      (item) => ofThread(w.threadId)(item) && item.data.thread.status === "waiting",
    );
    expect(await poppedAfter(again)).toEqual([]);
    await again.close();
  });

  it("marks the reply to the person's own message", async () => {
    const w = await world();
    const ada = await opened(w, w.ada);
    await w.post(w.ada, "Hello");
    await w.answers(w.threadId, "Hi there.");
    await w.settled();
    expect((await popped(ada, w.threadId)).line).toBe("Hi there.");
    await ada.close();
  });

  it("marks a reply in a thread the person started, once", async () => {
    const w = await world();
    const ada = await opened(w, w.ada);
    const fresh = await w.start(w.ada, "Fresh");
    await w.answers(fresh, "Answered.");
    await w.settled();
    expect((await popped(ada, fresh)).line).toBe("Answered.");
    expect(await poppedAfter(ada)).toEqual([]);
    await ada.close();
  });

  it("marks a reply that ends after steps told while the agent worked", async () => {
    const w = await world();
    const ada = await opened(w, w.ada);
    await w.post(w.ada, "Hello");
    const call = await w.next(w.threadId);
    call.startStep();
    call.delta("Looking.");
    call.toolCall("c1", "probe.wait", { label: "a" });
    call.endStep();
    call.end();
    await eventually(
      () => w.tool.running("a"),
      (running) => running,
    );
    await ada.nextThat(
      (item) => ofThread(w.threadId)(item) && item.data.thread.status === "working",
    );
    w.tool.finish("a", "ok");
    await w.answers(w.threadId, "Found it.");
    await w.settled();
    expect((await popped(ada, w.threadId)).line).toBe("Found it.");
    await ada.close();
  });

  it("leaves the person's own message", async () => {
    const w = await world();
    await w.follow(w.grace);
    const grace = await opened(w, w.grace);
    expect((await w.post(w.grace, "// Mine")).status).toBe(202);
    await grace.nextThat(ofThread(w.threadId));
    expect(await poppedAfter(grace)).toEqual([]);
    await grace.close();
  });
});
