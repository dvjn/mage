// The queries of the paths people wait on, kept in `budgets.snapshot.json`: for each path, how
// many it makes and who asked for each. A change that alters them rewrites the snapshot, and its
// diff is reviewed with the change. That a list, feed or stream reads as much for many items as
// for few stays a check of its own, as does the busy thread's ceiling.

import { describe, expect, it } from "vite-plus/test";
import { sql } from "drizzle-orm";
import * as z from "zod";

import { createRunTraces } from "@/server/platform/kernel/tracing.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { uploaded } from "@/server/app/testing/files.ts";
import { busyThread, subagentsIdle, subagentsWaiting } from "@/server/app/testing/busy-thread.ts";
import { finishedSpans, grouped, queries, type Statement } from "@/server/app/testing/tracing.ts";
import { createMemoryStore } from "@/server/capabilities/memory/store.ts";
import type { ToolSpec } from "@/server/capabilities/tools/registry.ts";
import { SAVE_MEMORY, SEARCH_MEMORY } from "@/shared/memory.ts";
import { EDITORS } from "@/shared/tools.ts";

const SNAPSHOT = "./budgets.snapshot.json";

// The paths that read more the more they list, each with why. Any other path measured at two
// sizes reads as much at both, and one named here that no longer grows leaves.
const GROWING: Record<string, string> = {
  "thread stream event": "each follower reads its access and its seen marks once for the event",
};

// The reads of the activity contract's check that each reader sees the same tray and rows. A
// ceiling, as arranging the thread waits by polling, so what it reads differs from run to run.
const BUSY_THREAD_READS = 760;
// What a busy thread's detail reads, as its owner and as a guest, a ceiling for the same reason.
const BUSY_DETAIL = { owner: 105, guest: 130 };

// What the snapshot holds, gathered as the tests run, for the last of them to check.
const kept: Record<string, object> = {};

// The path's statements, as one measurement.
function keep(path: string, statements: readonly Statement[]) {
  // None counted would mean the driver is not traced, not that a path is free.
  expect(statements.length).toBeGreaterThan(0);
  kept[path] = { count: statements.length, statements: grouped(statements) };
}

// The path's statements at a small and a larger size: both counts, and who asked at the larger.
function keepSizes(
  path: string,
  sizes: [number, number],
  small: readonly Statement[],
  large: readonly Statement[],
) {
  expect(small.length).toBeGreaterThan(0);
  kept[path] = {
    counts: { [sizes[0]]: small.length, [sizes[1]]: large.length },
    [`statements at ${sizes[1]}`]: grouped(large),
  };
}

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

// What the path reads at a small and a larger size, which is the same unless GROWING names it.
async function flat(
  path: string,
  sizes: [number, number],
  measure: (size: number) => Promise<readonly Statement[]>,
) {
  const small = await measure(sizes[0]);
  const large = await measure(sizes[1]);
  if (GROWING[path]) {
    expect(large.length, `${path} no longer grows: take it out of GROWING`).toBeGreaterThan(
      small.length,
    );
  } else {
    expect(large.length, `${path} reads more for ${sizes[1]} than for ${sizes[0]}`).toBe(
      small.length,
    );
  }
  keepSizes(path, sizes, small, large);
}

// What `make` arranges and measures at each size, made once however many paths read it.
function bySize<T>(make: (size: number) => Promise<T>) {
  const made = new Map<number, Promise<T>>();
  return (size: number) => {
    if (!made.has(size)) made.set(size, make(size));
    return made.get(size)!;
  };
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
  it("of a thread's page, rows and tray, its space's list, and its first run are kept", async () => {
    const t = await arranged();
    const got = async (path: string) => (await queries(() => t.get(path))).statements;
    keep("thread detail", await got(`/threads/${t.notes}`));
    keep("thread rows", await got(`/threads/${t.notes}/rows?before=40`));
    keep("space thread list", await got(`/spaces/${t.space.id}/threads`));
    keep("thread tray", await got(`/threads/${t.notes}/activity`));
    // One message, one model step, no tools: what the run makes, not the post that woke it. A
    // thread's first run takes the tools and instructions the thread keeps.
    await t.start();
    const first = await queries(async () => {
      await t.post(t.ada, "Hello");
      (await t.model.next()).reply("Hello back.");
      await t.worker.idle();
    }, "run");
    keep("first run", first.statements);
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
    await flat("later run", [5, 15], async (tools) =>
      tools === 5 ? few.statements : (await later(tools)).statements,
    );
    // A later run reads what the thread kept, and no tool settings.
    const settings = /\b(tool_setting|toolset_setting|tool_policy|mcp_server)\b/;
    expect(few.texts.filter((text) => settings.test(text))).toEqual([]);
  });

  it("of a busy thread's readers' trays and rows stay under their ceiling", async () => {
    // As the activity contract's check that each reader sees the same tray and rows does it.
    const { w, guest } = await busyThread();
    const { count } = await queries(async () => {
      for (const who of [w.ada, w.alan, guest]) {
        await w.activity(who);
        await w.activity(who);
        await w.detail(who);
        await w.detail(who);
      }
    });
    expect(count).toBeLessThanOrEqual(BUSY_THREAD_READS);
    expect(count, "lower BUSY_THREAD_READS to what it reads now").toBeGreaterThan(
      BUSY_THREAD_READS * 0.8,
    );
  });

  it("of a busy thread's tray with every kind of background work are kept, for its owner and a guest", async () => {
    const { w, guest } = await busyThread();
    keep("busy thread tray, owner", (await queries(() => w.activity(w.ada))).statements);
    keep("busy thread tray, guest", (await queries(() => w.activity(guest))).statements);
    // Its detail is held under a ceiling instead: whether a message still waits in its queue when
    // read differs from run to run, and so do the reads of what waits.
    for (const [name, who] of [
      ["owner", w.ada],
      ["guest", guest],
    ] as const) {
      const { count } = await queries(() => w.detail(who));
      expect(count, `busy thread detail, ${name}`).toBeLessThanOrEqual(BUSY_DETAIL[name]);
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
    // A longer page reads more only for the other threads its rows name.
    keepSizes("busy thread rows page", [10, 40], ten.statements, forty.statements);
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
    const posted = async (count: number): Promise<readonly Statement[]> => {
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
      ).statements;
    };
    await posted(1);
    const one = await posted(1);
    const ten = await posted(10);
    expect(ten.length).toBeLessThanOrEqual(one.length);
    keepSizes("message with images", [1, 10], one, ten);
  });

  it("of a tray read as often for twelve idle subagents as for three", async () => {
    const counted = async (count: number) => {
      const w = await subagentsIdle(count);
      return (await queries(() => w.activity())).statements;
    };
    const three = await counted(3);
    const twelve = await counted(12);
    expect(twelve.length).toBeLessThanOrEqual(three.length);
    keepSizes("tray with idle subagents", [3, 12], three, twelve);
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
      // Their models listed once, as at any size making the spaces did, so no size measures it.
      expect((await t.api("GET", "/models", t.ada.cookie)).status).toBe(200);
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
      const replaced = threads[first]!.id;
      return {
        list: (await queries(() => t.get(`/spaces/${t.space.id}/memory`))).statements,
        // With entries, the space and its tools, read once.
        notice: (await queries(() => t.memory.opening(thread))).statements,
        search: (await queries(() => run(SEARCH_MEMORY, { query: "from" }, `s${last}`))).statements,
        save: (
          await queries(() =>
            run(SAVE_MEMORY, { type: "fact", topic: "Deploys", text: "Tuesdays." }, `a${last}`),
          )
        ).statements,
        replace: (
          await queries(() =>
            run(
              SAVE_MEMORY,
              { type: "fact", topic: "Deploys", text: "Wednesdays.", replaces: replaced },
              `r${last}`,
            ),
          )
        ).statements,
        forget: (
          await queries(() =>
            t.memory.forget(t.ada, t.space.id, threads[first + 1]?.id ?? replaced),
          )
        ).statements,
      };
    };
    // A space without memory pays the one read of its entries.
    expect((await queries(() => t.memory.opening(thread))).count).toBe(1);
    // Two entries, then ten.
    const measured = bySize((entries) => (entries === 2 ? counted(0, 2) : counted(2, 10)));
    for (const path of ["list", "notice", "search", "save", "replace", "forget"] as const) {
      await flat(`memory ${path}`, [2, 10], async (entries) => (await measured(entries))[path]);
    }
    // The list is one read of memory beyond the space check.
    const listed = (await measured(2)).list.filter((one) => /memory_entry/.test(one.text));
    expect(listed).toHaveLength(1);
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
    keepSizes("script run", [1, 2], one.run.statements, two.run.statements);
    const page = async (threadId: string) =>
      (
        await queries(async () => {
          const res = await t.api("GET", `/threads/${threadId}`, t.ada.cookie);
          expect(res.status).toBe(200);
          await res.text();
        })
      ).statements;
    await flat("script thread page", [1, 10], async (calls) =>
      page(calls === 1 ? one.thread : ten.thread),
    );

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
      return { pause: pause.statements, resume: resume.statements };
    };
    const after1 = await paused(1);
    const after2 = await paused(2);
    const after5 = await paused(5);
    // Going on reads nothing of the calls before; pausing adds only what each call costs.
    expect(after5.resume.length).toBe(after1.resume.length);
    expect(after5.pause.length - after1.pause.length).toBe(
      4 * (after2.pause.length - after1.pause.length),
    );
    keepSizes("script pause", [1, 2], after1.pause, after2.pause);
    keep("script resume", after1.resume);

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
      return job.statements;
    };
    const bg1 = await background(1);
    const bg2 = await background(2);
    const bg5 = await background(5);
    expect(bg5.length - bg1.length).toBe(4 * (bg2.length - bg1.length));
    expect(bg2.length).toBeGreaterThan(bg1.length);
    keepSizes("background script", [1, 2], bg1, bg2);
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
      return page.statements;
    };
    await flat("thread page with nested jobs", [1, 4], nested);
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
      const { statements } = await queries(async () => {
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
      const made = statements.filter((one) => !one.text.includes("pg_notify"));
      (await t.model.next()).reply("Said.");
      await t.worker.idle();
      return made;
    };
    await decided(2);
    await flat("decision beside waiting calls", [2, 6], decided);
  });

  // Last, once every path above is measured; skipped when one failed, so `-u` never writes a
  // snapshot that is missing paths.
  it("are what the snapshot holds", async (ctx) => {
    const others = ctx.task.suite?.tasks.filter((task) => task !== ctx.task) ?? [];
    if (others.some((task) => task.result?.state !== "pass")) ctx.skip();
    const sorted = Object.fromEntries(Object.entries(kept).sort(([a], [b]) => (a < b ? -1 : 1)));
    await expect(`${JSON.stringify(sorted, null, 2)}\n`).toMatchFileSnapshot(SNAPSHOT);
  });
});
