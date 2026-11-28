// The most queries the paths people wait on may make. A step that makes one of them cheaper
// lowers its number; one that makes it dearer says why.

import { describe, expect, it } from "vite-plus/test";
import { sql } from "drizzle-orm";
import * as z from "zod";

import { createRunTraces } from "@/server/kernel/tracing.ts";
import { agentThread } from "@/server/testing/agent-thread.ts";
import { uploaded } from "@/server/testing/files.ts";
import { busyThread, subagentsIdle, subagentsWaiting } from "@/server/testing/busy-thread.ts";
import {
  describeRepeats,
  finishedSpans,
  queries,
  repeated,
  repeatKey,
  type Statement,
} from "@/server/testing/tracing.ts";
import { createMemoryStore } from "@/server/memory/store.ts";
import type { ToolSpec } from "@/server/tools/registry.ts";
import { SAVE_MEMORY, SEARCH_MEMORY } from "@/shared/memory.ts";
import { EDITORS } from "@/shared/tools.ts";

const MAX = {
  detail: 39,
  rows: 12,
  // A list reads the reader's levels in its spaces once.
  threadList: 20,
  tray: 31,
  // A thread's first run, which takes the tools and instructions the thread keeps.
  firstRun: 103,
  // A later run, which reads what the thread kept and no tool settings.
  run: 72,
  // A thread with every kind of background work, as its owner and as a guest read it.
  busyTray: { owner: 85, guest: 98 },
  busyDetail: { owner: 108, guest: 133 },
  // What a page of forty rows reads beyond one of ten: the other threads its rows name.
  longPageMore: 18,
  // A thread's opening notice of a space's memory.
  memoryNotice: 20,
  // What each call a script makes adds to its run: its two writes, its tool's rules now, and
  // who may use it.
  scriptCall: 30,
  // A thread's first run, which makes one call, then pauses its script at one that needs
  // approval; and the run that goes on once it is approved, to the reply.
  scriptPause: 228,
  // Going on reads the calls it waited on by their ids, however many it gathered.
  scriptResume: 207,
};

// The paths that read more the more they list, each with what it reads at the two sizes its shape
// test measures and why it grows. A path not named here reads as much at both sizes; one named
// here reads exactly this, so a change that makes it flat, or cheaper, takes its entry out or
// lowers it, and one that makes it dearer says why.
const GROWS: Record<string, { counts: [number, number]; why: string }> = {
  "guest feed flush": {
    counts: [35, 161],
    why: "a guest's access is read one thread at a time, seven reads each",
  },
  "guest feed recheck": {
    counts: [29, 155],
    why: "a guest's access is read one thread at a time, seven reads each, on every beat",
  },
  "spaces list": {
    counts: [14, 28],
    why: "each space reads its org, its creator and its model choices on its own",
  },
  "connections list": {
    counts: [10, 26],
    why: "each connection finds itself and its credential again, for its proxy and its hints",
  },
  "models list": {
    counts: [7, 15],
    why: "each connection reads and syncs its model choices on its own",
  },
  "thread stream event": {
    counts: [127, 379],
    why: "each follower's listeners read the thread, access, activity and tasks again from its id",
  },
};

// Why the reads repeat that the paths share.
const ACCESS_AGAIN = "access is read again by the work it lets through";
const GUEST_ACCESS = "a guest's access is read one thread at a time";
const FOLLOWER = "each follower's listeners read it again from the thread's id";

// The reads a path is known to run again in one piece of work, as `repeatKey` names them, each
// with why. A repeat not named here fails its test, and so does one named that no longer happens,
// so the entries leave as the re-reads go.
const REPEATS: Record<string, Record<string, string>> = {
  "thread sidebar": { "find (spaces/store.ts) 2× (1 distinct)": ACCESS_AGAIN },
  "thread list": { "find (spaces/store.ts) 2× (1 distinct)": ACCESS_AGAIN },
  "thread search": {
    "get (orgs/setting-store.ts) 2× (1 distinct)": "the org's settings, again for its models",
    "list (models/connection-store.ts) 2× (1 distinct)":
      "model availability and the models shown each list the connections",
    "org (orgs/directory-store.ts) 2× (1 distinct)": "each space's standing reads its org",
  },
  "guest feed flush": {
    "find (guests/store.ts) 21×": GUEST_ACCESS,
    "find (spaces/store.ts) 22× (1 distinct)": GUEST_ACCESS,
    "get (orgs/setting-store.ts) 22× (1 distinct)": GUEST_ACCESS,
    "groupRole (guests/store.ts) 21×": GUEST_ACCESS,
    "hostSpaceName (guests/store.ts) 21×": GUEST_ACCESS,
    "org (orgs/directory-store.ts) 21× (1 distinct)": GUEST_ACCESS,
    "roleIn (orgs/directory-store.ts) 21× (1 distinct)": GUEST_ACCESS,
  },
  "guest feed recheck": {
    "find (guests/store.ts) 21×": GUEST_ACCESS,
    "find (spaces/store.ts) 21× (1 distinct)": GUEST_ACCESS,
    "get (orgs/setting-store.ts) 21× (1 distinct)": GUEST_ACCESS,
    "groupRole (guests/store.ts) 21×": GUEST_ACCESS,
    "hostSpaceName (guests/store.ts) 21×": GUEST_ACCESS,
    "org (orgs/directory-store.ts) 22× (2 distinct)": GUEST_ACCESS,
    "roleIn (orgs/directory-store.ts) 21× (1 distinct)": GUEST_ACCESS,
  },
  "member feed flush": {
    "find (spaces/store.ts) 2× (1 distinct)": ACCESS_AGAIN,
    "get (orgs/setting-store.ts) 2× (1 distinct)": ACCESS_AGAIN,
  },
  "member feed recheck": {
    "org (orgs/directory-store.ts) 2× (1 distinct)":
      "access and the space's standing each read the org",
  },
  "spaces list": {
    "org (orgs/directory-store.ts) 5× (1 distinct)": "each space's standing reads its org",
    "sync (models/choice-store.ts) 5×": "each connection's model choices are read on their own",
    "userOf [as user] (orgs/directory-store.ts) 5× (1 distinct)": "each space reads its creator",
  },
  "connections list": {
    "find (models/connection-store.ts) 10× (5 distinct)":
      "each connection's proxy and hints find it again",
    "get (models/credential-store.ts) 9× (5 distinct)":
      "each connection's proxy and hints read its credential",
  },
  "models list": {
    "sync (models/choice-store.ts) 5×": "each connection's model choices are read on their own",
  },
  "thread stream event": {
    "activitySeen (views/read-store.ts) 12× (1 distinct)": FOLLOWER,
    "branches (threads/store.ts) 3× (1 distinct)": FOLLOWER,
    "children (threads/store.ts) 9× (1 distinct)": FOLLOWER,
    "eventsWhere (threads/store.ts) 61× (6 distinct)": FOLLOWER,
    "find (spaces/store.ts) 48× (1 distinct)": FOLLOWER,
    "find (threads/store.ts) 75× (1 distinct)": FOLLOWER,
    "get (orgs/setting-store.ts) 36× (1 distinct)": FOLLOWER,
    "inThread (tasks/store.ts) 12× (1 distinct)": FOLLOWER,
    "ofParents (subagents/store.ts) 36× (1 distinct)": FOLLOWER,
    "org (orgs/directory-store.ts) 24× (1 distinct)": FOLLOWER,
    "person (tasks/store.ts) 12× (1 distinct)": FOLLOWER,
    "roleRows (spaces/store.ts) 24× (1 distinct)": FOLLOWER,
    "sharedWith (tasks/store.ts) 12× (1 distinct)": FOLLOWER,
    "waiting (calls/store.ts) 12× (1 distinct)": FOLLOWER,
    "waiting (queue/store.ts) 3× (1 distinct)": FOLLOWER,
  },
  "thread detail": {
    "find (threads/store.ts) 2× (1 distinct)": ACCESS_AGAIN,
    "get (orgs/setting-store.ts) 2× (1 distinct)": ACCESS_AGAIN,
  },
  "thread tray": {
    "eventsWhere (threads/store.ts) 2× (1 distinct)":
      "each fold of the thread checks its newest event",
    "find (spaces/store.ts) 4× (1 distinct)": "tasks find the space for its agent, org and access",
    "find (threads/store.ts) 5× (1 distinct)": "access, the fold and tasks each find the thread",
    "get (orgs/setting-store.ts) 3× (1 distinct)":
      "tasks read the org's settings for its agent and access",
    "ofParents (subagents/store.ts) 3× (1 distinct)": "tasks and the tray each read the subagents",
    "org (orgs/directory-store.ts) 2× (1 distinct)": "tasks check each writer's access again",
    "roleRows (spaces/store.ts) 2× (1 distinct)": "tasks check each writer's access again",
  },
  "later run": {
    "eventsWhere (threads/store.ts) 6× (4 distinct)":
      "each append reads back its event, and each fold checks the newest",
    "find (subagents/store.ts) 2× (1 distinct)":
      "a run's end asks twice whether it is a subagent's",
    "find (threads/store.ts) 3× (1 distinct)": "the worker and the run's step each find the thread",
    "hold (execution/store.ts) 8× (1 distinct)": "every write of the run checks its lease",
    "list (models/connection-store.ts) 2× (1 distinct)":
      "model availability and opening the model each list the connections",
    "lock (threads/store.ts) 4× (1 distinct)": "each write locks the thread in its own transaction",
    "openFor (calls/store.ts) 2× (1 distinct)":
      "a run's end and its calls each read the open calls",
    "sync (models/choice-store.ts) 2× (1 distinct)":
      "model availability and opening the model each read the choices",
    "waiting (queue/store.ts) 3× (1 distinct)": "each write that admits messages reads the queue",
  },
};

// Counts tracked as the work that lowers them lands, each read as what it is now.
const TRACKED = {
  // The activity contract's check that each reader sees the same tray and rows: all of it, from
  // arranging the busy thread on, and the reads of its three readers alone.
  busyThread: { all: 3000, reads: 1080 },
};

// Ada's space with twenty threads, and a thread of fifty notes.
async function arranged() {
  const t = await agentThread({}, { traces: createRunTraces() });
  const seed = async (body: object) =>
    (
      await t.app.request("/api/test/seed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json() as Promise<{ threadId: string }>;
  await seed({ threads: { email: "ada@example.com", count: 20, prefix: "Thread" } });
  const { threadId } = await seed({
    notesThread: { email: "ada@example.com", title: "Notes", count: 50 },
  });
  const get = async (path: string) => {
    const res = await t.api("GET", path, t.ada.cookie);
    expect(res.status).toBe(200);
    await res.text();
  };
  return { ...t, notes: threadId, get };
}

// What the path reads at a small and a larger size, judged against its entry in GROWS, and the
// statements it runs again at the larger, against REPEATS. Soft, so one run names every offender.
async function flat(
  path: string,
  sizes: [number, number],
  measure: (size: number) => Promise<readonly Statement[]>,
) {
  const small = await measure(sizes[0]);
  const large = await measure(sizes[1]);
  // None counted would mean the driver is not traced, not that a path is free.
  expect(small.length).toBeGreaterThan(0);
  const counts = [small.length, large.length];
  const known = GROWS[path];
  if (known) {
    expect
      .soft(counts, `${path}, ${known.why}: lower its entry in GROWS, or take it out once flat`)
      .toEqual(known.counts);
  } else {
    expect
      .soft(counts, `${path} reads more for ${sizes[1]} than for ${sizes[0]}`)
      .toEqual([counts[0], counts[0]]);
  }
  repeatsAre(path, large);
}

// What `make` arranges and measures at each size, made once however many paths read it.
function bySize<T>(make: (size: number) => Promise<T>) {
  const made = new Map<number, Promise<T>>();
  return (size: number) => {
    if (!made.has(size)) made.set(size, make(size));
    return made.get(size)!;
  };
}

// The statements the path runs again are those REPEATS names for it.
function repeatsAre(path: string, statements: readonly Statement[]) {
  const found = repeated(statements);
  const allowed = REPEATS[path] ?? {};
  const unknown = found.filter((one) => !(repeatKey(one) in allowed));
  expect
    .soft(
      found.map(repeatKey).sort(),
      `${path} runs these again, which REPEATS does not name:\n${describeRepeats(unknown)}\n`,
    )
    .toEqual(Object.keys(allowed).sort());
}

// Until the database has been quiet for a while, so what the work set off is counted too.
async function settled() {
  for (let seen = -1; seen !== finishedSpans().length;) {
    seen = finishedSpans().length;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

// What a person's GET of the path reads.
async function read(
  t: { api: Awaited<ReturnType<typeof agentThread>>["api"] },
  path: string,
  cookie: string,
) {
  const { statements } = await queries(async () => {
    const res = await t.api("GET", path, cookie);
    expect(res.status).toBe(200);
    await res.text();
  });
  return statements;
}

// Ada's space with `count` threads besides her first, made at once.
async function withThreads(count: number) {
  const t = await agentThread({}, { traces: createRunTraces() });
  const made = await t.app.request("/api/test/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threads: { email: "ada@example.com", count, prefix: "Thread" } }),
  });
  expect(made.status).toBe(200);
  return t;
}

// Ada's space with `count` threads, each shared with Hedy as a guest.
async function sharedWith(count: number) {
  const t = await withThreads(count);
  const hedy = await t.signUp("Hedy Lamarr", "hedy@example.com");
  const shared = await t.app.request("/api/test/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      shareThreads: { ownerEmail: "ada@example.com", guestEmail: "hedy@example.com" },
    }),
  });
  expect(shared.status).toBe(200);
  return { ...t, hedy };
}

// What the person's list feed reads as every thread of the space changes at once, and on its
// beat's recheck.
async function feedOf(
  t: Awaited<ReturnType<typeof withThreads>>,
  who: Parameters<Awaited<ReturnType<typeof withThreads>>["views"]["lists"]["feed"]>[0],
) {
  const ids = (await t.threadStore.listInSpace(t.space.id)).map((thread) => thread.id);
  const told = new Set<string>();
  const feed = await t.views.lists.feed(who, (item) => {
    if (item.kind === "thread") told.add(item.thread.id);
  });
  // Announced at once, as one write that changes them all would, so the announcing reads the same
  // for any number.
  const flush = await queries(async () => {
    await t.transact(async () => {
      for (const threadId of ids) t.signals.changed({ threadId });
    });
    while (told.size < ids.length) await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const recheck = await queries(() => feed.recheck());
  feed.stop();
  return { flush: flush.statements, recheck: recheck.statements };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("queries of the paths people wait on", () => {
  it("stay within their budgets", async () => {
    const t = await arranged();
    // None counted would mean the driver is not traced, not that a path is free. With a name,
    // what the path runs again is judged against REPEATS too.
    const counted = async (path: string, name?: string) => {
      const { count, statements } = await queries(() => t.get(path));
      expect(count).toBeGreaterThan(0);
      if (name) repeatsAre(name, statements);
      return count;
    };
    expect(await counted(`/threads/${t.notes}`, "thread detail")).toBeLessThanOrEqual(MAX.detail);
    expect(await counted(`/threads/${t.notes}/rows?before=40`, "thread rows")).toBeLessThanOrEqual(
      MAX.rows,
    );
    expect(await counted(`/spaces/${t.space.id}/threads`)).toBeLessThanOrEqual(MAX.threadList);
    expect(await counted(`/threads/${t.notes}/activity`, "thread tray")).toBeLessThanOrEqual(
      MAX.tray,
    );
    // One message, one model step, no tools: what the run makes, not the post that woke it.
    await t.start();
    const first = await queries(async () => {
      await t.post(t.ada, "Hello");
      (await t.model.next()).reply("Hello back.");
      await t.worker.idle();
    }, "run");
    expect(first.count).toBeGreaterThan(0);
    expect(first.count).toBeLessThanOrEqual(MAX.firstRun);
  });

  it("of a later run read no tool settings, and as many however many tools are offered", async () => {
    const tool = (n: number): ToolSpec<{ n: number }> => ({
      name: `many.t${n}`,
      title: `T${n}`,
      description: "Says nothing.",
      input: z.object({ n: z.number() }),
      risk: () => "normal",
      run: async () => Promise.resolve({ ok: true, value: null }),
    });
    const later = async (tools: number) => {
      const t = await agentThread(
        {},
        {
          traces: createRunTraces(),
          toolsets: [
            {
              id: "many",
              title: "Many",
              source: "builtin",
              tools: Array.from({ length: tools }, (_, n) => tool(n)),
            },
          ],
        },
      );
      await t.start();
      await t.post(t.ada, "Hello");
      const hello = await t.model.next();
      const offered = (hello.request.tools ?? []).filter((spec) => spec.id.startsWith("many."));
      expect(offered).toHaveLength(tools);
      hello.reply("Hello back.");
      await t.worker.idle();
      return queries(async () => {
        await t.post(t.ada, "Again");
        (await t.model.next()).reply("Again.");
        await t.worker.idle();
      }, "run");
    };
    const few = await later(5);
    const many = await later(15);
    expect(many.count).toBe(few.count);
    expect(few.count).toBeLessThanOrEqual(MAX.run);
    repeatsAre("later run", few.statements);
    const settings = /\b(tool_setting|toolset_setting|tool_policy|mcp_server)\b/;
    expect(few.texts.filter((text) => settings.test(text))).toEqual([]);
  });

  it("of a busy thread's arranging and its readers' trays and rows are tracked", async () => {
    // As the activity contract's check that each reader sees the same tray and rows does it.
    const arranged = await queries(busyThread);
    const { w, guest } = arranged.result;
    const { count: reads } = await queries(async () => {
      for (const who of [w.ada, w.alan, guest]) {
        await w.activity(who);
        await w.activity(who);
        await w.detail(who);
        await w.detail(who);
      }
    });
    const count = arranged.count + reads;
    // Arranging waits by polling, and what the readers read depends on how far the background
    // work has got, so both vary; each is held under what was measured, and a change that lowers
    // one well below it lowers its number too.
    for (const [name, measured] of [
      ["all", count],
      ["reads", reads],
    ] as const) {
      const tracked = TRACKED.busyThread[name];
      expect(measured).toBeLessThanOrEqual(tracked);
      expect(measured, `lower TRACKED.busyThread.${name} to what it reads now`).toBeGreaterThan(
        tracked * 0.8,
      );
    }
  });

  it("of a busy thread stay within their budgets, for its owner and a guest", async () => {
    const { w, guest } = await busyThread();
    for (const [name, who] of [
      ["owner", w.ada],
      ["guest", guest],
    ] as const) {
      const tray = await queries(() => w.activity(who));
      expect(tray.count).toBeLessThanOrEqual(MAX.busyTray[name]);
      const detail = await queries(() => w.detail(who));
      expect(detail.count).toBeLessThanOrEqual(MAX.busyDetail[name]);
    }
  });

  it("read tools, policies and access as often however many subagents wait", async () => {
    const tables = ["tool_policy", "mcp_server", "tool_setting", "space_member"];
    // Statements naming each table, in the tray and in the detail.
    const counted = async (subagents: number) => {
      const w = await subagentsWaiting(subagents);
      const { texts: tray } = await queries(() => w.activity());
      const { texts: detail } = await queries(() => w.detail());
      const naming = (texts: string[], table: string) =>
        texts.filter((text) => new RegExp(`\\b${table}\\b`).test(text)).length;
      return tables.map((table) => [table, naming(tray, table), naming(detail, table)]);
    };
    // Four is as many as run at once.
    expect(await counted(4)).toEqual(await counted(2));
  });

  it("of a long page read no more than a short page's and a few for the threads it names", async () => {
    const { w } = await busyThread();
    const detail = await w.detail();
    const total = (detail.before ?? 0) + detail.rows.length;
    const page = async (limit: number) =>
      queries(async () => {
        const res = await w.api(
          "GET",
          `/threads/${w.threadId}/rows?before=${total}&limit=${limit}`,
          w.ada.cookie,
        );
        return ((await res.json()) as { rows: { kind: string; state?: string }[] }).rows;
      });
    const ten = await page(10);
    const forty = await page(40);
    // The whole thread, its calls, notices and the call that waits among them.
    expect(forty.result.length).toBe(total);
    expect(forty.result.some((row) => row.kind === "notice")).toBe(true);
    expect(forty.result.some((row) => row.state === "waiting")).toBe(true);
    expect(forty.count).toBeLessThanOrEqual(ten.count + MAX.longPageMore);
  });

  it("of a space's thread lists read as often for twenty threads as for two, followed or not, with a level", async () => {
    const listed = bySize(async (count) => {
      const t = await withThreads(count);
      const ids = (await t.threadStore.listInSpace(t.space.id)).map((thread) => thread.id);
      // Every other one followed.
      for (const id of ids.filter((_, index) => index % 2 === 0)) await t.follow(t.ada.cookie, id);
      // With a level in the space, which the lists read once.
      const level = await t.api("PUT", `/spaces/${t.space.id}/level`, t.ada.cookie, {
        level: "all",
        followNew: true,
      });
      expect(level.status).toBe(200);
      return {
        sidebar: await read(t, `/spaces/${t.space.id}/threads/sidebar`, t.ada.cookie),
        list: await read(t, `/spaces/${t.space.id}/threads`, t.ada.cookie),
        unread: await read(
          t,
          `/spaces/${t.space.id}/threads/page?limit=50&show=unread`,
          t.ada.cookie,
        ),
        search: await read(t, "/threads/search?q=Thread", t.ada.cookie),
      };
    });
    for (const path of ["sidebar", "list", "unread", "search"] as const) {
      await flat(`thread ${path}`, [2, 20], async (count) => (await listed(count))[path]);
    }
  });

  it("of a message read as often with ten images as with one", async () => {
    const t = await agentThread({}, { traces: createRunTraces() });
    await t.models.seeing(["codex/gpt-big"]);
    const posted = async (count: number) => {
      const files: string[] = [];
      for (let n = 0; n < count; n += 1) files.push((await uploaded(t, t.ada.cookie)).id);
      return (
        await queries(async () => {
          const res = await t.api("POST", `/threads/${t.thread.id}/messages`, t.ada.cookie, {
            text: "Look",
            mode: "queue",
            files,
          });
          expect(res.status).toBe(202);
        })
      ).count;
    };
    await posted(1);
    const one = await posted(1);
    expect(one).toBeGreaterThan(0);
    expect(await posted(10)).toBeLessThanOrEqual(one);
  });

  it("of a tray read as often for twelve idle subagents as for three", async () => {
    const counted = async (count: number) => {
      const w = await subagentsIdle(count);
      return (await queries(() => w.activity())).count;
    };
    expect(await counted(12)).toBeLessThanOrEqual(await counted(3));
  });

  it("of list feeds and a guest's shared list read as often for twenty threads as for two", async () => {
    const guest = bySize(async (count) => {
      const t = await sharedWith(count);
      return {
        ...(await feedOf(t, t.hedy)),
        shared: await read(t, "/shared-threads", t.hedy.cookie),
        sharedPage: await read(t, "/shared-threads/page?limit=50", t.hedy.cookie),
      };
    });
    const member = bySize(async (count) => {
      const t = await withThreads(count);
      return feedOf(t, t.ada);
    });
    await flat("guest feed flush", [2, 20], async (count) => (await guest(count)).flush);
    await flat("guest feed recheck", [2, 20], async (count) => (await guest(count)).recheck);
    await flat("shared threads", [2, 20], async (count) => (await guest(count)).shared);
    await flat("shared threads page", [2, 20], async (count) => (await guest(count)).sharedPage);
    await flat("member feed flush", [2, 20], async (count) => (await member(count)).flush);
    await flat("member feed recheck", [2, 20], async (count) => (await member(count)).recheck);
  });

  it("of the spaces, connections and models lists read as often for five as for one", async () => {
    const listed = bySize(async (count) => {
      const t = await agentThread({}, { traces: createRunTraces() });
      // Each more model of a provider of its own, which is a connection of its own.
      await t.models.offer(Array.from({ length: count - 1 }, (_, n) => `k${n}/m`));
      for (let n = 1; n < count; n += 1) await t.createSpace(t.ada.cookie, `Space ${n}`);
      const connections = await t.api("GET", "/connections", t.ada.cookie);
      expect(((await connections.json()) as unknown[]).length).toBe(count);
      return {
        spaces: await read(t, "/spaces", t.ada.cookie),
        connections: await read(t, "/connections", t.ada.cookie),
        models: await read(t, "/models", t.ada.cookie),
      };
    });
    for (const path of ["spaces", "connections", "models"] as const) {
      await flat(`${path} list`, [1, 5], async (count) => (await listed(count))[path]);
    }
  });

  it("of a thread's stream for one event stay the same however many follow it", async () => {
    // What the followers read on one event, beyond what posting it reads alone.
    const streamed = async (followers: number) => {
      const t = await agentThread({}, { traces: createRunTraces() });
      const post = async (text: string) => {
        const res = await t.api("POST", `/threads/${t.thread.id}/messages`, t.ada.cookie, {
          text,
          mode: "queue",
        });
        expect(res.status).toBe(202);
      };
      await post("Warm");
      await settled();
      const alone = await queries(async () => {
        await post("Alone");
        await settled();
      });
      let told = 0;
      const follows = [];
      for (let n = 0; n < followers; n += 1) {
        follows.push(
          await t.views.thread.follow(t.ada, t.thread.id, 0, (item) => {
            if (item !== "ended" && item.kind === "rows") told += 1;
          }),
        );
      }
      while (told < followers) await new Promise((resolve) => setTimeout(resolve, 5));
      await settled();
      const followed = await queries(async () => {
        await post("Followed");
        await settled();
      });
      for (const follow of follows) follow.stop();
      // Less one of each statement the post alone made, by its text, as its values differ.
      const posting = alone.statements.map((one) => one.text);
      return followed.statements.filter((one) => {
        const at = posting.indexOf(one.text);
        if (at >= 0) posting.splice(at, 1);
        return at < 0;
      });
    };
    await flat("thread stream event", [1, 3], streamed);
  });

  it("of a space's memory stay the same however many entries, topics and threads it has", async () => {
    const t = await arranged();
    const store = createMemoryStore(t.db);
    const threads = await t.threadStore.listInSpace(t.space.id);
    const thread = (await t.threadStore.find(t.notes))!;
    const tools = t.memory.toolset().tools;
    const run = (id: string, input: object, callId: string) =>
      tools
        .find((spec) => spec.name === id)!
        .run(input, {
          threadId: thread.id,
          spaceId: t.space.id,
          orgId: t.ada.orgId,
          runId: "run",
          callId,
          actor: { kind: "agent" },
          model: null,
          runAs: null,
          influence: [],
          named: (toolId: string) => toolId,
          write: () => Promise.reject(new Error("no writes")),
        });
    // Adds an entry from each of the threads from the first to the last, each under a topic of
    // its own, then counts what each path reads.
    const counted = async (first: number, last: number) => {
      for (const from of threads.slice(first, last)) {
        await store.create({
          id: from.id,
          spaceId: t.space.id,
          type: "fact",
          topic: `Topic ${from.id}`,
          text: `From ${from.title}`,
          threadId: from.id,
          callId: from.id,
          influence: [],
          approvedBy: t.ada.userId,
          supersedesId: null,
        });
      }
      const list = await queries(() => t.get(`/spaces/${t.space.id}/memory`));
      const reads = (texts: string[]) => texts.filter((text) => /memory_entry/.test(text)).length;
      const replaced = threads[first]!.id;
      return {
        list: list.count,
        listReads: reads(list.texts),
        notice: (await queries(() => t.memory.opening(thread))).count,
        search: (await queries(() => run(SEARCH_MEMORY, { query: "from" }, `s${last}`))).count,
        save: (
          await queries(() =>
            run(SAVE_MEMORY, { type: "fact", topic: "Deploys", text: "Tuesdays." }, `a${last}`),
          )
        ).count,
        replace: (
          await queries(() =>
            run(
              SAVE_MEMORY,
              { type: "fact", topic: "Deploys", text: "Wednesdays.", replaces: replaced },
              `r${last}`,
            ),
          )
        ).count,
        forget: (
          await queries(() =>
            t.memory.forget(t.ada, t.space.id, threads[first + 1]?.id ?? replaced),
          )
        ).count,
      };
    };
    // A space without memory pays the one read of its entries.
    expect((await queries(() => t.memory.opening(thread))).count).toBe(1);
    const few = await counted(0, 2);
    // With entries, the space and its tools, read once.
    expect(few.notice).toBeLessThanOrEqual(MAX.memoryNotice);
    // The list is one read of memory beyond the space check.
    expect(few.listReads).toBe(1);
    expect(await counted(2, 10)).toEqual(few);
  });

  it("of a script read its tools once, cost the same for each call it makes, and its page the same however many", async () => {
    const echo: ToolSpec<{ n: number }> = {
      name: "echo.say",
      title: "Say",
      description: "Says the number back.",
      input: z.object({ n: z.number() }),
      risk: () => "normal",
      run: async ({ n }) => Promise.resolve({ ok: true, value: { n } }),
    };
    // Held shut until the test opens it.
    let gate = Promise.withResolvers<void>();
    const t = await agentThread(
      {},
      {
        traces: createRunTraces(),
        toolsets: [
          {
            id: "echo",
            title: "Echo",
            source: "builtin",
            tools: [
              echo,
              { ...echo, name: "echo.ask", title: "Ask", risk: () => "ask" },
              {
                ...echo,
                name: "echo.gate",
                title: "Gate",
                run: async ({ n }) => {
                  await gate.promise;
                  return { ok: true, value: { n } };
                },
              },
            ],
          },
        ],
      },
    );
    await t.start();
    // A thread whose one run is a script that makes `calls` calls; what the run read.
    const scripted = async (calls: number) => {
      const thread = await t.createThread(t.ada.cookie, t.space.id);
      const run = await queries(async () => {
        const res = await t.api("POST", `/threads/${thread.id}/messages`, t.ada.cookie, {
          text: "Count",
          mode: "steer",
        });
        expect(res.status).toBe(202);
        const call = await t.model.next();
        call.startStep();
        call.toolCall(`s${calls}`, "scripts.run", {
          // Gathered, so they run at once, each costing what one alone does.
          code: `import asyncio\nawait asyncio.gather(*[call_tool("echo__say", {"n": i}) for i in range(${calls})])`,
        });
        call.endStep();
        call.end();
        (await t.model.next()).reply("Counted.");
        await t.worker.idle();
      }, "run");
      expect(run.count).toBeGreaterThan(0);
      return { thread: thread.id, run };
    };
    const naming = (texts: string[], table: string) =>
      texts.filter((text) => new RegExp(`\\b${table}\\b`).test(text)).length;
    // What a script reads once; the tools' rules it reads again for each call, as they may change.
    const setUp = ["mcp_server", "thread_tool", "thread_input"];
    // The first run reads what later ones find cached, as the model's connection.
    await scripted(1);
    const one = await scripted(1);
    const two = await scripted(2);
    const five = await scripted(5);
    const ten = await scripted(10);
    // Read once per script, however many calls it makes.
    expect(setUp.map((table) => naming(five.run.texts, table))).toEqual(
      setUp.map((table) => naming(one.run.texts, table)),
    );
    // Each call costs what the one before it did.
    const each = two.run.count - one.run.count;
    expect(five.run.count - one.run.count).toBe(4 * each);
    expect(each).toBeLessThanOrEqual(MAX.scriptCall);
    const page = async (threadId: string) =>
      (
        await queries(async () => {
          const res = await t.api("GET", `/threads/${threadId}`, t.ada.cookie);
          expect(res.status).toBe(200);
          await res.text();
        })
      ).count;
    const short = await page(one.thread);
    expect(short).toBeGreaterThan(0);
    expect(await page(ten.thread)).toBe(short);

    // A script that pauses at a call needing approval after `calls` calls; what its run read up
    // to the pause, and then once the call was approved.
    const paused = async (calls: number) => {
      const thread = await t.createThread(t.ada.cookie, t.space.id);
      const pause = await queries(async () => {
        const res = await t.api("POST", `/threads/${thread.id}/messages`, t.ada.cookie, {
          text: "Count",
          mode: "steer",
        });
        expect(res.status).toBe(202);
        const call = await t.model.next();
        call.startStep();
        call.toolCall(`p${calls}`, "scripts.run", {
          code: `[await call_tool("echo__say", {"n": i}) for i in range(${calls})]\nawait call_tool("echo__ask", {"n": 0})`,
        });
        call.endStep();
        call.end();
        await t.worker.idle();
      }, "run");
      const waiting = await t.db.execute<{ id: string }>(
        sql`select id from call where thread_id = ${thread.id} and status = 'waiting'`,
      );
      const resume = await queries(async () => {
        const res = await t.api(
          "POST",
          `/threads/${thread.id}/tools/${waiting.rows[0]!.id}/decision`,
          t.ada.cookie,
          { allow: true, scope: "once" },
        );
        expect(res.status).toBe(200);
        (await t.model.next()).reply("Counted.");
        await t.worker.idle();
      }, "run");
      expect(resume.count).toBeGreaterThan(0);
      return { pause: pause.count, resume: resume.count };
    };
    const after1 = await paused(1);
    const after2 = await paused(2);
    const after5 = await paused(5);
    // Going on reads nothing of the calls before; pausing adds only what each call costs.
    expect(after5.resume).toBe(after1.resume);
    expect(after1.pause).toBeLessThanOrEqual(MAX.scriptPause);
    expect(after1.resume).toBeLessThanOrEqual(MAX.scriptResume);
    expect(after5.pause - after1.pause).toBe(4 * (after2.pause - after1.pause));

    // The same script in the background: each call costs what one alone does.
    const background = async (calls: number) => {
      const thread = await t.createThread(t.ada.cookie, t.space.id);
      gate = Promise.withResolvers<void>();
      const job = await queries(async () => {
        const res = await t.api("POST", `/threads/${thread.id}/messages`, t.ada.cookie, {
          text: "In the background",
          mode: "steer",
        });
        expect(res.status).toBe(202);
        const call = await t.model.next();
        call.startStep();
        call.toolCall(`b${calls}`, "jobs.start", {
          tool: "scripts__run",
          input: {
            code: `await call_tool("echo__gate", {"n": 0})\n[await call_tool("echo__say", {"n": i}) for i in range(${calls})]`,
          },
        });
        call.endStep();
        call.end();
        (await t.model.next()).reply("Started.");
        await t.worker.idle();
        // The job goes on once its run has ended, and its end wakes a run of its own.
        gate.resolve();
        (await t.model.next()).reply("Done.");
        await t.worker.idle();
      }, "run");
      return job.count;
    };
    const bg1 = await background(1);
    const bg2 = await background(2);
    const bg5 = await background(5);
    expect(bg1).toBeGreaterThan(0);
    expect(bg5 - bg1).toBe(4 * (bg2 - bg1));
    expect(bg2 - bg1).toBeGreaterThan(0);
    expect(bg2 - bg1).toBeLessThanOrEqual(MAX.scriptCall);
  });

  it("of a thread page stay the same however deep and however many the calls nested in it", async () => {
    // A tool that runs until it is stopped.
    const hold: ToolSpec<{ n: number }> = {
      name: "echo.hold",
      title: "Hold",
      description: "Holds on.",
      input: z.object({ n: z.number() }),
      risk: () => "normal",
      run: async (_input, ctx) =>
        new Promise((resolve) =>
          ctx.signal?.addEventListener("abort", () => resolve({ ok: false, error: "stopped" })),
        ),
    };
    const t = await agentThread(
      {},
      { toolsets: [{ id: "echo", title: "Echo", source: "builtin", tools: [hold] }] },
    );
    await t.start();
    // A thread where a script started `jobs` jobs, each a call two levels under it.
    const nested = async (jobs: number) => {
      const thread = await t.createThread(t.ada.cookie, t.space.id);
      const res = await t.api("POST", `/threads/${thread.id}/messages`, t.ada.cookie, {
        text: "Start them",
        mode: "steer",
      });
      expect(res.status).toBe(202);
      const call = await t.model.next();
      call.startStep();
      call.toolCall(`n${jobs}`, "scripts.run", {
        code: `[await call_tool("jobs__start", {"tool": "echo__hold", "input": {"n": i}}) for i in range(${jobs})]`,
      });
      call.endStep();
      call.end();
      (await t.model.next()).reply("Started.");
      await t.worker.idle();
      const page = await queries(async () => {
        const read = await t.api("GET", `/threads/${thread.id}`, t.ada.cookie);
        expect(read.status).toBe(200);
        return (await read.json()) as { rows: { depth?: number }[] };
      });
      expect(page.result.rows.filter((row) => row.depth === 2)).toHaveLength(jobs);
      return page.count;
    };
    const one = await nested(1);
    expect(one).toBeGreaterThan(0);
    expect(await nested(4)).toBe(one);
  });

  it("of a decision stay the same however many calls wait beside it", async () => {
    const say: ToolSpec<{ n: number }> = {
      name: "echo.say",
      title: "Say",
      description: "Says the number back.",
      input: z.object({ n: z.number() }),
      risk: () => "normal",
      run: async ({ n }) => Promise.resolve({ ok: true, value: { n } }),
    };
    const t = await agentThread(
      {},
      { toolsets: [{ id: "echo", title: "Echo", source: "builtin", tools: [say] }] },
    );
    await t.start();
    // Ada's calls of it wait for an approver.
    const signOff = await t.toolPolicyStore.create({
      orgId: t.ada.orgId,
      spaceId: null,
      name: "Sign-off",
      color: "orange",
      use: "some",
      users: [`user:${t.grace.userId}`],
      approvers: [EDITORS],
      independent: false,
    });
    await t.toolSettings.setInOrg(t.ada.orgId, ["echo.say"], signOff.id);
    // A thread whose run waits on `calls` calls; what allowing the first for now reads, which
    // judges each of the others again.
    const decided = async (calls: number) => {
      const thread = await t.createThread(t.ada.cookie, t.space.id);
      const res = await t.api("POST", `/threads/${thread.id}/messages`, t.ada.cookie, {
        text: "Ask",
        mode: "steer",
      });
      expect(res.status).toBe(202);
      const call = await t.model.next();
      call.startStep();
      for (let n = 0; n < calls; n += 1) call.toolCall(`a${calls}-${n}`, "echo.say", { n });
      call.endStep();
      call.end();
      await t.worker.idle();
      const { texts } = await queries(async () => {
        const allowed = await t.api(
          "POST",
          `/threads/${thread.id}/tools/a${calls}-0/decision`,
          t.ada.cookie,
          { allow: true, scope: "for_now" },
        );
        expect(allowed.status).toBe(200);
      });
      // Signals sent once the write is kept come as the listeners are woken, some before the
      // count ends and some after.
      const count = texts.filter((text) => !text.includes("pg_notify")).length;
      (await t.model.next()).reply("Said.");
      await t.worker.idle();
      return count;
    };
    await decided(2);
    const two = await decided(2);
    expect(two).toBeGreaterThan(0);
    expect(await decided(6)).toBe(two);
  });
});
