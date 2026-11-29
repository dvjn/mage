// What a thread's stream reads for one event, as more people follow the thread: the reads that
// are the same for every follower are made once for them all, while each follower's access is
// read for each.

import { describe, expect, it, vi } from "vite-plus/test";

import { agentThread } from "@/server/app/testing/agent-thread.ts";

// What the followers' bursts for one post read of what is alike for all of them, each counted by
// what read it.
async function burst(followers: number) {
  const t = await agentThread();
  const people = [t.ada, t.grace, t.alan].slice(0, followers);
  // Something to open on.
  await t.post(t.ada, "Warm", "queue");
  // Each tray worked out, finished.
  let trays = 0;
  const trayOf = t.views.activity.of;
  vi.spyOn(t.views.activity, "of").mockImplementation(async (...args) => {
    const list = await trayOf(...args);
    trays += 1;
    return list;
  });
  const alike = {
    waiting: vi.spyOn(t.queue, "waiting"),
    branches: vi.spyOn(t.threadStore, "branches"),
    calls: vi.spyOn(t.calls, "waitingLoad"),
    subagents: vi.spyOn(t.subagents, "ofParents"),
    tasks: vi.spyOn(t.tasks, "loadList"),
  };
  const access = vi.spyOn(t.access, "require");
  let told = 0;
  const follows = [];
  for (const who of people) {
    follows.push(
      await t.views.thread.follow(who, t.thread.id, 0, (item) => {
        if (item !== "ended" && item.kind === "rows") told += 1;
      }),
    );
  }
  await vi.waitFor(() => expect([told, trays]).toEqual([followers, followers]));
  for (const spy of [...Object.values(alike), access]) spy.mockClear();
  told = 0;
  trays = 0;
  await t.post(t.ada, "Followed", "queue");
  await vi.waitFor(() => expect([told, trays]).toEqual([followers, followers]));
  for (const follow of follows) follow.stop();
  return {
    alike: Object.fromEntries(
      Object.entries(alike).map(([name, spy]) => [name, spy.mock.calls.length]),
    ),
    access: access.mock.calls.length,
  };
}

describe("a thread's stream", () => {
  it("reads what is alike for its followers once for an event, however many follow it", async () => {
    const one = await burst(1);
    const three = await burst(3);
    for (const count of Object.values(one.alike)) expect(count).toBeGreaterThan(0);
    expect(three.alike).toEqual(one.alike);
    // Each follower's access is still read for their delivery.
    expect(three.access).toBeGreaterThanOrEqual(one.access + 2);
  });
});
