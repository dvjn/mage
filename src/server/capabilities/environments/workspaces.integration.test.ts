import { eq, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { eventually, world, type World } from "@/server/app/testing/contract.ts";
import {
  addHost as added,
  fakeHosts,
  folderOf,
  host,
  keypairs,
  seedHost,
} from "@/server/app/testing/hosts.ts";
import {
  TEST_SSH_PRIVATE_KEY,
  TEST_SSH_PUBLIC_KEY,
  inDefaultFolder,
  testHost,
  testSshAdapter,
} from "@/server/app/testing/ssh.ts";
import { organization } from "@/server/tenancy/orgs/schema.ts";
import { space } from "@/server/tenancy/spaces/schema.ts";
import { queries } from "@/server/app/testing/tracing.ts";
import type { EnvironmentHost, EnvironmentHostList } from "@/shared/environments.ts";

import type { ToolContext } from "@/server/capabilities/tools/registry.ts";

import type { WorkspaceAt } from "./adapter.ts";
import { WORKSPACE_MARK } from "./command.ts";
import { SEARCH_SCRIPT, WHOLE_SCRIPT, WRITE_SCRIPT } from "./files.ts";
import { threadWorkspace } from "./schema.ts";
import {
  CLEAN_UP,
  EDIT_FILE,
  LIST_HOSTS,
  OPEN_WORKSPACE,
  READ_FILE,
  SEARCH_FILES,
  SHELL,
  WRITE_FILE,
} from "./workspaces.ts";

// A world whose space has hosts, each added and checked by Ada.
async function hostsWorld() {
  const fake = fakeHosts();
  const w = await world({}, { hosts: { adapter: fake.adapter, keypairs } });
  // Added as the dialog adds it, ready; or saved never checked, as hosts were before.
  async function addHost(
    fields: ReturnType<typeof host> & { workspaceFolder?: string },
    path = "/org/environment-hosts",
    checked = true,
  ): Promise<{ id: string }> {
    if (checked) return w.json<EnvironmentHost>(await added(w.api, w.ada.cookie, fields, path));
    const spaceId = /^\/spaces\/([^/]+)\//.exec(path)?.[1];
    return seedHost(w.app, "ada@example.com", fields, spaceId);
  }
  return { ...w, fake, addHost };
}

type Result = { ok: boolean; value?: Record<string, unknown>; error?: string };

// What the last tool call gave back, as the model is next sent it.
function lastResult(call: { request: { messages: readonly unknown[] } }): Result {
  return (call.request.messages as { role: string; results?: { output: unknown }[] }[])
    .flatMap((message) => (message.role === "tool" ? message.results! : []))
    .at(-1)!.output as Result;
}

// The agent calls the tools one step after another, Ada approving any that waits; answers what
// each gave back, and for a world with stand-in hosts how many commands had run as each waited.
async function agentCalls(
  w: World & { fake?: ReturnType<typeof fakeHosts> },
  ...calls: [string, object][]
): Promise<Result[] & { ranWhileWaiting: number[] }> {
  const results = Object.assign([] as Result[], { ranWhileWaiting: [] as number[] });
  for (const [index, [toolId, input]] of calls.entries()) {
    const { call, ids } = await w.asks(w.threadId, [toolId, input]);
    if (index > 0) results.push(lastResult(call));
    const shown = await eventually(
      async () =>
        (await w.detail()).rows.find((row) => row.kind === "tool" && row.id === ids[0]) as
          | { state: string }
          | undefined,
      (row) => ["waiting", "running", "completed", "failed"].includes(row?.state ?? ""),
    );
    if (shown!.state === "waiting") {
      if (w.fake) results.ranWhileWaiting.push(w.fake.state.ran.length);
      expect(await w.decide(w.ada, ids[0]!, true)).toBe(200);
    }
  }
  results.push(lastResult(await w.answers(w.threadId, "Done.")));
  await w.settled();
  return results;
}

describe("the agent's workspace", () => {
  it("is offered only where the space has a ready host", async () => {
    const w = await hostsWorld();
    await w.addHost(host("closed", "admin", 1), "/org/environment-hosts", false);
    await w.post(w.ada, "Anything to work on?");
    expect((await w.answers(w.threadId, "No.")).tools).not.toContain(OPEN_WORKSPACE);
    await w.settled();

    await w.addHost(host("build"));
    // A thread reads its space's tools as it starts.
    const later = await w.json<{ id: string }>(
      await w.api("POST", `/spaces/${w.spaceId}/threads`, w.ada.cookie, { text: "Now?" }),
    );
    const told = await w.answers(later.id, "Yes.");
    expect(told.tools).toEqual(expect.arrayContaining([LIST_HOSTS, OPEN_WORKSPACE, SHELL]));
    await w.settled();
  });

  it("lists the org's and its space's ready hosts, not another space's or unchecked ones", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.addHost(host("pending"), "/org/environment-hosts", false);
    await w.addHost(host("lab"), `/spaces/${w.spaceId}/environment-hosts`);
    const other = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.ada.cookie, { name: "Other" }),
    );
    await w.addHost(host("elsewhere"), `/spaces/${other.id}/environment-hosts`);
    await w.post(w.ada, "Where can you work?");
    const [listed] = await agentCalls(w, [LIST_HOSTS, {}]);
    expect(listed).toEqual({
      ok: true,
      value: {
        hosts: [
          { name: "build", description: "build box" },
          { name: "lab", description: "lab box" },
        ],
      },
    });
  });

  it("lists a changed host by its new name, with all of its description", async () => {
    const w = await hostsWorld();
    const { id } = await w.addHost(host("build"));
    const description = `Use for tests.\n\n${"x".repeat(1980)}`;
    const changed = await w.api("PATCH", `/environment-hosts/${id}`, w.ada.cookie, {
      name: "builder",
      description,
    });
    expect(changed.status).toBe(200);
    await w.post(w.ada, "Where can you work?");
    const [listed] = await agentCalls(w, [LIST_HOSTS, {}]);
    expect(listed).toEqual({ ok: true, value: { hosts: [{ name: "builder", description }] } });
  });

  it("opens once per thread, on one host, and runs commands there once approved", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.addHost(host("other"));
    await w.post(w.ada, "Run whoami");
    const calls = await agentCalls(
      w,
      [SHELL, { command: "whoami" }],
      [OPEN_WORKSPACE, { host: "BUILD" }],
      [OPEN_WORKSPACE, { host: "build" }],
      [OPEN_WORKSPACE, { host: "other" }],
      [SHELL, { command: "whoami\necho more" }],
    );
    const [noWorkspace, first, again, second, ran] = calls;
    // Both commands waited for approval, and none had run by then.
    expect(calls.ranWhileWaiting).toEqual([0, 0]);
    expect(noWorkspace).toMatchObject({
      ok: false,
      error: expect.stringMatching(/open one first/),
    });
    expect(first).toEqual({
      ok: true,
      value: {
        host: "build",
        path: expect.stringMatching(/^\/home\/admin\/agent-workspaces\/[0-9a-z]{26}$/),
      },
    });
    expect(again).toEqual(first);
    expect(w.fake.state.made).toBe(1);
    expect(second).toEqual({
      ok: false,
      error: "This thread's workspace is on build; a thread has one workspace.",
    });
    const path = first!.value!.path as string;
    expect(ran).toEqual({
      ok: true,
      value: { exit_code: 3, output: `${path}\n`, cut: false, timed_out: false },
    });
    expect(w.fake.state.ran).toEqual([{ path, command: "whoami\necho more" }]);

    const rows = (await w.detail()).rows.filter((row) => row.kind === "tool");
    const shells = rows.filter((row) => (row as { toolId?: string }).toolId === SHELL);
    expect(shells.map((row) => (row as { decision?: unknown }).decision)).toEqual([
      expect.anything(),
      expect.anything(),
    ]);
  });
});

// Files in the stand-in hosts, as the file scripts would find and print them.
function fakeFiles(fake: ReturnType<typeof fakeHosts>) {
  const files = new Map<string, string>();
  fake.state.onScript = (at, script, args, stdin) => {
    const path = args[0]!.startsWith("/") ? args[0]! : `${at.path}/${args[0]}`;
    if (script === WRITE_SCRIPT) {
      const made = !files.has(path);
      files.set(path, stdin!.toString());
      return { stdout: Buffer.from(`${made ? 1 : 0}\0${path}`) };
    }
    if (script === SEARCH_SCRIPT) {
      const hits = [...files].filter(([, text]) => text.includes(args[1]!));
      return hits.length > 0
        ? { stdout: Buffer.from(hits.map(([at]) => `${at}:1:${files.get(at)!.trim()}\n`).join("")) }
        : { exitCode: 1 };
    }
    const text = files.get(path);
    if (text === undefined) return { exitCode: 3 };
    if (script === WHOLE_SCRIPT) return { stdout: Buffer.from(`${path}\0${text}`) };
    const lines = text.split("\n").filter(Boolean);
    return { stdout: Buffer.from(`${path}\0${lines.length}\0${lines.join("\n")}\n`) };
  };
  return files;
}

describe("the agent's workspace in the host's workspace folder", () => {
  it("opens there, and keeps its folder when the host's changes, until cleaned up", async () => {
    const w = await hostsWorld();
    const { id } = await w.addHost({ ...host("build"), workspaceFolder: "/srv/agents" });
    await w.post(w.ada, "Open and run");
    const [opened, ran] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "build" }],
      [SHELL, { command: "pwd" }],
    );
    const { path } = opened!.value as { path: string };
    expect(path).toMatch(/^\/srv\/agents\/[0-9a-z]{26}$/);
    expect(ran).toMatchObject({ ok: true, value: { output: `${path}\n` } });

    const changed = await w.api("PATCH", `/environment-hosts/${id}`, w.ada.cookie, {
      workspaceFolder: "~/other",
    });
    expect(await changed.json()).toMatchObject({ workspaceFolder: "~/other", status: "ready" });
    await w.post(w.ada, "Again");
    const [same, cleaned, fresh] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "build" }],
      [CLEAN_UP, {}],
      [OPEN_WORKSPACE, { host: "build" }],
    );
    expect(same).toEqual({ ok: true, value: { host: "build", path } });
    expect(cleaned).toEqual({ ok: true, value: { host: "build", path } });
    const next = (fresh!.value as { path: string }).path;
    expect(next).toMatch(/^\/home\/admin\/other\/[0-9a-z]{26}$/);
    expect([...w.fake.state.workspaces]).toEqual([next]);
  });
});

describe("files in the agent's workspace", () => {
  it("are read and searched without asking, while writes, edits and commands ask", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    const files = fakeFiles(w.fake);
    await w.post(w.ada, "Write a note");
    const [opened, wrote, edited, read, found, ran] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "build" }],
      [WRITE_FILE, { path: "note.txt", content: "hello world\n" }],
      [EDIT_FILE, { path: "note.txt", old_string: "world", new_string: "there" }],
      [READ_FILE, { path: "note.txt" }],
      [SEARCH_FILES, { pattern: "there" }],
      [SHELL, { command: "cat note.txt" }],
    );
    const { path: folder } = opened!.value as { path: string };
    const path = `${folder}/note.txt`;
    expect(wrote).toEqual({ ok: true, value: { path, bytes: 12, created: true } });
    expect(edited).toEqual({ ok: true, value: { path, replacements: 1 } });
    expect(files.get(path)).toBe("hello there\n");
    expect(read).toEqual({
      ok: true,
      value: { path, content: "1\thello there", first_line: 1, total_lines: 1, truncated: false },
    });
    expect(found).toEqual({
      ok: true,
      value: { matches: [`${path}:1:hello there`], count: 1, truncated: false },
    });
    expect(ran).toMatchObject({ ok: true });
    // Writes, edits and the command waited; reads and searches did not.
    expect((await calls(w)).map((row) => [row.toolId, !!row.decision])).toEqual([
      [OPEN_WORKSPACE, false],
      [WRITE_FILE, true],
      [EDIT_FILE, true],
      [READ_FILE, false],
      [SEARCH_FILES, false],
      [SHELL, true],
    ]);
    expect(w.fake.state.scripts.every((script) => script.path === folder)).toBe(true);
  });

  it("are refused with no workspace open, and an edit that finds nothing changes nothing", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    const files = fakeFiles(w.fake);
    await w.post(w.ada, "Read it");
    const [none, , missing, , unmatched] = await agentCalls(
      w,
      [READ_FILE, { path: "note.txt" }],
      [OPEN_WORKSPACE, { host: "build" }],
      [READ_FILE, { path: "note.txt" }],
      [WRITE_FILE, { path: "note.txt", content: "a a\n" }],
      [EDIT_FILE, { path: "note.txt", old_string: "a", new_string: "b" }],
    );
    expect(none).toMatchObject({ ok: false, error: expect.stringMatching(/open one first/) });
    expect(missing).toEqual({ ok: false, error: "No file at note.txt." });
    expect(unmatched).toEqual({
      ok: false,
      error: expect.stringMatching(/found 2 times in .*note\.txt; add surrounding lines/),
    });
    expect([...files.values()]).toEqual(["a a\n"]);
  });

  it("wait for a command running in the same workspace to end", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    fakeFiles(w.fake);
    await w.post(w.ada, "Open it");
    await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    const tools = w.environments.toolset().tools;
    const tool = (name: string) => tools.find((spec) => spec.name === name)!;
    const ctx = { threadId: w.threadId, named: (id: string) => id } as unknown as ToolContext;
    let release!: () => void;
    w.fake.state.commandsWait = new Promise((resolve) => (release = resolve));
    const command = tool(SHELL).run({ command: "sleep 1" }, ctx);
    await eventually(
      () => w.fake.state.ran.length,
      (ran) => ran === 1,
    );
    const reading = tool(READ_FILE).run({ path: "note.txt" }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.fake.state.scripts).toEqual([]);
    release();
    await command;
    expect(await reading).toEqual({ ok: false, error: "No file at note.txt." });
    expect(w.fake.state.scripts).toHaveLength(1);
  });
});

// The workspaces in the database, in the order made.
async function workspaceRows(w: World) {
  return w.db
    .select({
      threadId: threadWorkspace.threadId,
      path: threadWorkspace.path,
      status: threadWorkspace.status,
    })
    .from(threadWorkspace)
    .orderBy(threadWorkspace.createdAt);
}

describe("cleaning up the agent's workspace", () => {
  it("asks, then deletes the folder and the workspace; opening again gives a new one", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.post(w.ada, "Clean up");
    const [opened, cleaned, shell, again] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "build" }],
      [CLEAN_UP, {}],
      [SHELL, { command: "ls" }],
      [OPEN_WORKSPACE, { host: "build" }],
    );
    const { path } = opened!.value as { path: string };
    expect(cleaned).toEqual({ ok: true, value: { host: "build", path } });
    expect(shell).toMatchObject({ ok: false, error: expect.stringMatching(/open one first/) });
    const next = (again!.value as { path: string }).path;
    expect(next).not.toBe(path);
    expect([...w.fake.state.workspaces]).toEqual([next]);
    expect(await workspaceRows(w)).toEqual([{ threadId: w.threadId, path: next, status: "open" }]);
    const decided = (await calls(w)).filter((row) => row.decision).map((row) => row.toolId);
    expect(decided).toEqual([CLEAN_UP, SHELL]);
  });

  it("left closing while the host does not answer, is finished by the sweep once it does", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.post(w.ada, "Clean up");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    const { path } = opened!.value as { path: string };
    w.fake.state.down = true;
    await w.post(w.ada, "Clean up now");
    const [pending] = await agentCalls(w, [CLEAN_UP, {}]);
    expect(pending).toEqual({
      ok: false,
      error: "The host did not answer; it will be cleaned up when the host answers.",
    });
    expect(await workspaceRows(w)).toMatchObject([{ path, status: "closing" }]);

    // Not tried again until a while after the host last failed to answer.
    w.fake.state.down = false;
    expect(await w.environments.sweep()).toBe(0);
    expect(w.fake.state.workspaces.has(path)).toBe(true);
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60 * 1000);
    expect(await w.environments.sweep()).toBe(1);
    expect(w.fake.state.workspaces.has(path)).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
  });

  it("of a deleted thread, or a thread gone with its space, is closed by the sweep", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.post(w.ada, "Open it");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    const { path } = opened!.value as { path: string };

    const other = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.ada.cookie, { name: "Other" }),
    );
    const there = await w.json<{ id: string }>(
      await w.api("POST", `/spaces/${other.id}/threads`, w.ada.cookie, { text: "Hi" }),
    );
    await w.answers(there.id, "Hello.");
    await w.settled();
    const [first] = await w.db
      .select({ hostId: threadWorkspace.hostId })
      .from(threadWorkspace)
      .limit(1);
    const elsewhere = folderOf("admin", "elsewhere");
    w.fake.state.workspaces.add(elsewhere);
    await w.db.insert(threadWorkspace).values({
      id: "elsewhere",
      threadId: there.id,
      hostId: first!.hostId,
      path: elsewhere,
      status: "open",
    });

    expect((await w.api("DELETE", `/threads/${w.threadId}`, w.ada.cookie)).status).toBe(200);
    // As the space sweep deletes a space, its threads with it.
    await w.db.delete(space).where(eq(space.id, other.id));
    expect((await workspaceRows(w)).map((row) => row.threadId)).toEqual([null, null]);
    expect(await w.environments.sweep()).toBe(2);
    expect(w.fake.state.workspaces.has(path)).toBe(false);
    expect(w.fake.state.workspaces.has(elsewhere)).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
  });

  it("on a deleted space's own environment, goes with it", async () => {
    const w = await hostsWorld();
    const other = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.ada.cookie, { name: "Other" }),
    );
    const far = await w.addHost(host("far"), `/spaces/${other.id}/environment-hosts`);
    await w.db.insert(threadWorkspace).values({
      id: ulid(),
      threadId: null,
      hostId: far.id,
      path: folderOf("admin", "far"),
      status: "closing",
    });
    expect((await w.api("DELETE", `/spaces/${other.id}`, w.ada.cookie)).status).toBe(200);
    expect(await workspaceRows(w)).toEqual([]);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("the workspace sweep", () => {
  it("makes as many queries for ten workspaces as for one", async () => {
    const w = await hostsWorld();
    const { id: hostId } = await w.addHost(host("build"));
    const orphans = async (count: number) => {
      const ids = Array.from({ length: count }, (_, index) => `n${count}x${index}`);
      for (const id of ids) w.fake.state.workspaces.add(folderOf("admin", id));
      await w.db.insert(threadWorkspace).values(
        ids.map((id) => ({
          id,
          threadId: null,
          hostId,
          path: folderOf("admin", id),
          status: "open" as const,
        })),
      );
      const { result, count: made } = await queries(() => w.environments.sweep());
      expect(result).toBe(count);
      return made;
    };
    const one = await orphans(1);
    expect(one).toBeGreaterThan(0);
    expect(await orphans(10)).toBe(one);
  });
});

type Listed = {
  items: { id: string; host: { name: string }; thread: { id: string } | null; status: string }[];
};

// A world with a workspace open in the thread on the org's host `build`, and a host `lab` of the
// space's own.
async function openWorld() {
  const w = await hostsWorld();
  const build = await w.addHost(host("build"));
  const lab = await w.addHost(host("lab"), `/spaces/${w.spaceId}/environment-hosts`);
  await w.post(w.ada, "Open it");
  const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
  const { path } = opened!.value as { path: string };
  const [row] = await w.db.select({ id: threadWorkspace.id }).from(threadWorkspace);
  // Another thread of the space, and a workspace of it on a host.
  async function otherWorkspace(hostId: string, spaceId = w.spaceId, who = w.ada) {
    const made = await w.json<{ id: string }>(
      await w.api("POST", `/spaces/${spaceId}/threads`, who.cookie, { text: "Hi" }, w.ada.orgId),
    );
    await w.answers(made.id, "Hello.");
    await w.settled();
    const id = ulid();
    w.fake.state.workspaces.add(folderOf("admin", id));
    await w.db.insert(threadWorkspace).values({
      id,
      threadId: made.id,
      hostId,
      path: folderOf("admin", id),
      status: "open",
      openedAt: new Date(),
    });
    return { id, threadId: made.id };
  }
  return { ...w, build, lab, path, workspaceId: row!.id, otherWorkspace };
}

describe("open workspaces in settings", () => {
  it("are listed for the org's owners on its hosts and for space managers on the space's", async () => {
    const w = await openWorld();
    const there = await w.otherWorkspace(w.lab.id);
    const org = await w.json<Listed>(await w.api("GET", "/org/thread-workspaces", w.ada.cookie));
    expect(org).toEqual({
      items: [
        {
          id: w.workspaceId,
          host: { id: w.build.id, name: "build" },
          thread: { id: w.threadId, title: expect.anything() },
          status: "open",
          openedAt: expect.any(String),
        },
      ],
      canClose: true,
    });
    const own = await w.json<Listed>(
      await w.api("GET", `/spaces/${w.spaceId}/thread-workspaces`, w.ada.cookie),
    );
    expect(own.items.map((item) => [item.id, item.host.name, item.thread?.id])).toEqual([
      [there.id, "lab", there.threadId],
    ]);
    expect((await w.api("GET", "/org/thread-workspaces", w.grace.cookie)).status).toBe(403);
    expect(
      (await w.api("GET", `/spaces/${w.spaceId}/thread-workspaces`, w.grace.cookie)).status,
    ).toBe(403);
    expect(
      (await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, w.grace.cookie)).status,
    ).toBe(403);
  });

  it("show an owner who cannot read a thread's space no thread", async () => {
    const w = await openWorld();
    const theirs = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.grace.cookie, { name: "Grace's" }, w.ada.orgId),
    );
    const there = await w.otherWorkspace(w.build.id, theirs.id, w.grace);
    const org = await w.json<Listed>(await w.api("GET", "/org/thread-workspaces", w.ada.cookie));
    expect(org.items.find((item) => item.id === there.id)).toMatchObject({ thread: null });
    expect(org.items.find((item) => item.id === w.workspaceId)?.thread).not.toBeNull();
  });

  it("close: the folder and the workspace go, the thread is told, and the agent may open anew", async () => {
    const w = await openWorld();
    const closed = await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, w.ada.cookie);
    expect(await w.json(closed)).toEqual({ status: "closed" });
    expect(w.fake.state.workspaces.has(w.path)).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
    const org = await w.json<Listed>(await w.api("GET", "/org/thread-workspaces", w.ada.cookie));
    expect(org.items).toEqual([]);

    await w.post(w.ada, "Run it");
    const { call } = await w.asks(w.threadId, [READ_FILE, { path: "notes" }]);
    expect(JSON.stringify(call.request.messages)).toMatch(
      /Closing this workspace\. Its files are being deleted\./,
    );
    expect(lastResult(await w.answers(w.threadId, "Opening again."))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/no workspace open/),
    });
    await w.settled();
    await w.post(w.ada, "Open it again");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect((opened!.value as { path: string }).path).not.toBe(w.path);
  });

  it("show an owner managing a space without a role in it no thread on its page", async () => {
    const w = await openWorld();
    // A team org's owner manages its shared spaces, roles or not.
    await w.db.update(organization).set({ kind: "team" }).where(eq(organization.id, w.ada.orgId));
    const theirs = await w.json<{ id: string }>(
      await w.api("POST", "/spaces", w.grace.cookie, { name: "Grace's" }, w.ada.orgId),
    );
    const lab = await w.json<EnvironmentHost>(
      await added(w.api, w.ada.cookie, host("glab"), `/spaces/${theirs.id}/environment-hosts`),
    );
    const there = await w.otherWorkspace(lab.id, theirs.id, w.grace);
    const page = await w.json<Listed>(
      await w.api("GET", `/spaces/${theirs.id}/thread-workspaces`, w.ada.cookie),
    );
    expect(page.items).toMatchObject([{ id: there.id, thread: null }]);
    const graces = await w.json<Listed>(
      await w.api(
        "GET",
        `/spaces/${theirs.id}/thread-workspaces`,
        w.grace.cookie,
        undefined,
        w.ada.orgId,
      ),
    );
    expect(graces.items).toMatchObject([{ id: there.id, thread: { id: there.threadId } }]);
  });

  it("closed twice at once, and while the sweep runs, closes once and tells the thread once", async () => {
    const w = await openWorld();
    const close = async () =>
      w.json<{ status: string }>(
        await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, w.ada.cookie),
      );
    // Each holds at deleting the folder until all three got that far.
    let release!: () => void;
    w.fake.state.deletesWait = new Promise((resolve) => (release = resolve));
    const first = close();
    await eventually(
      () => w.fake.state.deleting,
      (deleting) => deleting === 1,
    );
    const second = close();
    const sweep = w.environments.sweep();
    await eventually(
      () => w.fake.state.deleting,
      (deleting) => deleting === 3,
    );
    release();
    expect(await Promise.all([first, second, sweep])).toEqual([
      { status: "closed" },
      { status: "closed" },
      1,
    ]);
    expect(w.fake.state.workspaces.has(w.path)).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
    const notices = (await w.detail()).rows.filter(
      (row) =>
        row.kind === "notice" &&
        row.text === "Closing this workspace. Its files are being deleted.",
    );
    expect(notices).toHaveLength(1);
  });

  it("close of another org's workspace is not found, and one whose host is down closes later", async () => {
    const w = await openWorld();
    const stranger = await w.signUp("Eve", "eve@example.com");
    expect(
      (await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, stranger.cookie)).status,
    ).toBe(404);

    w.fake.state.down = true;
    const closed = await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, w.ada.cookie);
    expect(await w.json(closed)).toEqual({ status: "closing" });
    const listed = await w.json<Listed>(await w.api("GET", "/org/thread-workspaces", w.ada.cookie));
    expect(listed.items.map((item) => item.status)).toEqual(["closing"]);
    w.fake.state.down = false;
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60 * 1000);
    expect(await w.environments.sweep()).toBe(1);
    expect(w.fake.state.workspaces.has(w.path)).toBe(false);
  });
});

describe("removing an environment with workspaces on it", () => {
  const CLOSING = "Closing this workspace. Its files are being deleted.";
  const KEPT = "This workspace was closed. Its files stay on the machine.";
  const told = async (
    w: Awaited<ReturnType<typeof openWorld>>,
    text = CLOSING,
    threadId?: string,
  ) =>
    (await w.detail(w.ada, threadId)).rows.filter(
      (row) => row.kind === "notice" && row.text === text,
    );
  const listedBuild = async (w: Awaited<ReturnType<typeof openWorld>>) =>
    (
      await w.json<EnvironmentHostList>(await w.api("GET", "/org/environment-hosts", w.ada.cookie))
    ).own.find((listed) => listed.name === "build");

  it("cleans them up: their folders go, the threads are told, and the environment goes", async () => {
    const w = await openWorld();
    const other = await w.otherWorkspace(w.build.id);
    expect(await listedBuild(w)).toMatchObject({ workspaces: 2 });
    const removed = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "clean",
    });
    expect(removed.status).toBe(200);
    expect(w.fake.state.workspaces.has(w.path)).toBe(false);
    expect(w.fake.state.workspaces.has(folderOf("admin", other.id))).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
    expect(await told(w)).toHaveLength(1);
    expect(await listedBuild(w)).toBeUndefined();
  });

  it("keeps them: their folders stay on the machine, and Mage closes them all the same", async () => {
    const w = await openWorld();
    const removed = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "keep",
    });
    expect(removed.status).toBe(200);
    expect(w.fake.state.workspaces.has(w.path)).toBe(true);
    expect(await workspaceRows(w)).toEqual([]);
    expect(await told(w, KEPT)).toHaveLength(1);
    expect(await told(w)).toEqual([]);
    const listed = await w.json<Listed>(await w.api("GET", "/org/thread-workspaces", w.ada.cookie));
    expect(listed.items).toEqual([]);
  });

  it("is refused while the machine does not answer the clean-up, and done keeping the folders", async () => {
    const w = await openWorld();
    w.fake.state.down = true;
    const refused = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "clean",
    });
    expect(refused.status).toBe(502);
    expect(await refused.json()).toEqual({
      error: "build didn't answer, so its workspaces weren't cleaned up.",
      field: "workspaces",
    });
    expect(await listedBuild(w)).toMatchObject({ workspaces: 1 });
    expect(await told(w)).toEqual([]);
    const kept = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "keep",
    });
    expect(kept.status).toBe(200);
    expect(await workspaceRows(w)).toEqual([]);
    expect(await told(w, KEPT)).toHaveLength(1);
    expect(await told(w)).toEqual([]);
  });

  it("cleans up a workspace opened while the others were being deleted, and tells its thread", async () => {
    const w = await openWorld();
    let release!: () => void;
    w.fake.state.deletesWait = new Promise((resolve) => (release = resolve));
    const removing = w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "clean",
    });
    await eventually(
      () => w.fake.state.deleting,
      (deleting) => deleting === 1,
    );
    const other = await w.otherWorkspace(w.build.id);
    release();
    expect((await removing).status).toBe(200);
    expect(w.fake.state.workspaces.has(folderOf("admin", other.id))).toBe(false);
    expect(await told(w, CLOSING, other.threadId)).toHaveLength(1);
    expect(await told(w)).toHaveLength(1);
    expect(await listedBuild(w)).toBeUndefined();
  });

  // Statements over several connections at once, which the database in the test's process cannot
  // show.
  it.skipIf(!process.env.TEST_DATABASE_URL)(
    "cleans up a workspace opened as the environment was deleted, then deletes it",
    async () => {
      const w = await openWorld();
      const id = ulid();
      const folder = folderOf("admin", id);
      // Opened in a transaction that commits only once the removal waits on it.
      let commit!: () => void;
      const held = new Promise<void>((resolve) => (commit = resolve));
      let inserted!: () => void;
      const opened = new Promise<void>((resolve) => (inserted = resolve));
      const opening = w.db.transaction(async (tx) => {
        await tx
          .insert(threadWorkspace)
          .values({ id, threadId: null, hostId: w.build.id, path: folder, status: "open" });
        w.fake.state.workspaces.add(folder);
        inserted();
        await held;
      });
      await opened;
      const removing = w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
        workspaces: "clean",
      });
      await eventually(
        async () =>
          (
            await w.db.execute<{ waiting: number }>(
              sql`select count(*)::int as waiting from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            )
          ).rows[0]!.waiting,
        (waiting) => waiting > 0,
      );
      commit();
      await opening;
      expect((await removing).status).toBe(200);
      expect(w.fake.state.workspaces.has(folder)).toBe(false);
      expect(w.fake.state.workspaces.has(w.path)).toBe(false);
      expect(await workspaceRows(w)).toEqual([]);
      expect(await told(w)).toHaveLength(1);
      expect(await listedBuild(w)).toBeUndefined();
    },
  );

  it("deletes the folder of a workspace being opened as the environment goes", async () => {
    const w = await hostsWorld();
    const build = await w.addHost(host("build"));
    let release!: () => void;
    w.fake.state.ensuresWait = new Promise((resolve) => (release = resolve));
    await w.post(w.ada, "Open it");
    const opening = agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    await eventually(
      () => w.fake.state.ensuring,
      (ensuring) => ensuring === 1,
    );
    const removed = await w.api("DELETE", `/environment-hosts/${build.id}`, w.ada.cookie, {
      workspaces: "keep",
    });
    expect(removed.status).toBe(200);
    release();
    const [opened] = await opening;
    expect(opened).toEqual({ ok: false, error: "The workspace was closed while this ran." });
    expect(w.fake.state.made).toBe(1);
    expect([...w.fake.state.workspaces]).toEqual([]);
    expect(await workspaceRows(w)).toEqual([]);
  });

  it("cut short, then kept, tells each thread whether its folder was deleted or stays", async () => {
    const w = await openWorld();
    const other = await w.otherWorkspace(w.build.id);
    w.fake.state.downFor.add(other.id);
    const refused = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "clean",
    });
    expect(refused.status).toBe(502);
    expect(w.fake.state.workspaces.has(w.path)).toBe(false);
    expect(await told(w)).toHaveLength(1);
    expect(await listedBuild(w)).toMatchObject({ workspaces: 1 });
    const kept = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "keep",
    });
    expect(kept.status).toBe(200);
    expect(await told(w, KEPT)).toEqual([]);
    expect(await told(w, KEPT, other.threadId)).toHaveLength(1);
    expect(await told(w, CLOSING, other.threadId)).toEqual([]);
    expect(w.fake.state.workspaces.has(folderOf("admin", other.id))).toBe(true);
  });

  it("kept, tells a thread whose workspace was still closing that its folder stays", async () => {
    const w = await openWorld();
    w.fake.state.down = true;
    const closed = await w.api("POST", `/thread-workspaces/${w.workspaceId}/close`, w.ada.cookie);
    expect(await w.json(closed)).toEqual({ status: "closing" });
    const kept = await w.api("DELETE", `/environment-hosts/${w.build.id}`, w.ada.cookie, {
      workspaces: "keep",
    });
    expect(kept.status).toBe(200);
    expect(await told(w)).toHaveLength(1);
    expect(await told(w, KEPT)).toHaveLength(1);
    expect(await workspaceRows(w)).toEqual([]);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("the open workspaces list", () => {
  it("makes as many queries for ten workspaces as for one", async () => {
    const w = await openWorld();
    const counted = async () => {
      const { count } = await queries(() => w.api("GET", "/org/thread-workspaces", w.ada.cookie));
      return count;
    };
    const one = await counted();
    for (let made = 0; made < 9; made += 1) await w.otherWorkspace(w.build.id);
    expect(await counted()).toBe(one);
  });
});

// The thread's tool rows, in order.
async function calls(w: World) {
  return (await w.detail()).rows.filter((row) => row.kind === "tool") as unknown as {
    toolId: string;
    decision?: unknown;
  }[];
}

describe("the agent's workspace on a host that is not ready", () => {
  it("is not opened on a host not yet checked", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.addHost(host("pending"), "/org/environment-hosts", false);
    await w.post(w.ada, "Open it");
    const [refused] = await agentCalls(w, [OPEN_WORKSPACE, { host: "pending" }]);
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/No ready host/) });
  });

  it("runs nothing once the host's last check failed", async () => {
    const w = await hostsWorld();
    const build = await w.addHost(host("build"));
    // Another ready host keeps the tools offered in the space.
    await w.addHost(host("other"));
    await w.post(w.ada, "Open it");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect(opened!.ok).toBe(true);
    w.fake.state.hostKey = "ssh-ed25519 AAAAother";
    await w.api("POST", `/environment-hosts/${build.id}/check`, w.ada.cookie);
    await w.post(w.ada, "Run it");
    const [refused] = await agentCalls(w, [SHELL, { command: "whoami" }]);
    expect(refused).toEqual({ ok: false, error: "build is not ready; its last check failed." });
    expect(w.fake.state.ran).toEqual([]);
  });

  it("marks the host failed at once when it answers with another host key", async () => {
    const w = await hostsWorld();
    const build = await w.addHost(host("build"));
    await w.addHost(host("other"));
    w.fake.state.hostKey = "ssh-ed25519 AAAAother";
    await w.post(w.ada, "Open it");
    const [refused] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect(refused).toEqual({ ok: false, error: "The host key changed" });
    const hosts = await w.json<EnvironmentHostList>(
      await w.api("GET", "/org/environment-hosts", w.ada.cookie),
    );
    expect(hosts.own.find((listed) => listed.id === build.id)).toMatchObject({
      status: "failed",
      error: "The host key changed",
      canAcceptHostKey: true,
    });
  });

  it("marks the host failed at once when a command meets another host key", async () => {
    const w = await hostsWorld();
    const build = await w.addHost(host("build"));
    await w.addHost(host("other"));
    await w.post(w.ada, "Open it");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect(opened!.ok).toBe(true);
    w.fake.state.hostKey = "ssh-ed25519 AAAAother";
    await w.post(w.ada, "Run it");
    const [refused] = await agentCalls(w, [SHELL, { command: "whoami" }]);
    expect(refused).toEqual({ ok: false, error: "The host key changed" });
    const hosts = await w.json<EnvironmentHostList>(
      await w.api("GET", "/org/environment-hosts", w.ada.cookie),
    );
    expect(hosts.own.find((listed) => listed.id === build.id)).toMatchObject({
      status: "failed",
      error: "The host key changed",
    });
  });

  it("leaves the thread free to open elsewhere when its folder could not be made", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.addHost(host("other"));
    w.fake.state.failWorkspaces = true;
    await w.post(w.ada, "Open it");
    const [failed] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect(failed).toMatchObject({ ok: false, error: "The workspace could not be made" });
    w.fake.state.failWorkspaces = false;
    await w.post(w.ada, "Try the other");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "other" }]);
    expect(opened).toMatchObject({ ok: true, value: { host: "other" } });
  });
});

// A world whose org has the local sshd as its host `sshd`, checked ready, its workspaces made in
// the folder when one is given.
async function sshdWorld(workspaceFolder?: string) {
  const url = new URL(process.env.TEST_SSH_URL!);
  const w = await world(
    {},
    {
      hosts: {
        keypairs: () => ({ privateKey: TEST_SSH_PRIVATE_KEY, publicKey: TEST_SSH_PUBLIC_KEY }),
      },
    },
  );
  const sshd = await w.json<EnvironmentHost>(
    await added(w.api, w.ada.cookie, {
      name: "sshd",
      description: "",
      address: url.hostname,
      port: Number(url.port || 22),
      login: url.username,
      ...(workspaceFolder && { workspaceFolder }),
    }),
  );
  expect(sshd).toMatchObject({ status: "ready", error: null });
  return { ...w, sshd };
}

// What a command shows on the local sshd, run in a workspace of its own, deleted once the file's
// tests are done; a call there ends only what that workspace runs.
const ssh = testSshAdapter();
afterAll(async () => ssh.removeMade());
let looker: WorkspaceAt | undefined;
async function lookOnSshd(command: string) {
  if (!looker) {
    const id = ulid();
    looker = { id, path: (await ssh.ensureWorkspace(testHost(), inDefaultFolder(id))).path };
  }
  return ssh.exec(testHost(), looker, command, { timeoutMs: 10_000 });
}

const onSshd = async (path: string) => (await lookOnSshd(`test -e ${path}`)).exitCode === 0;
// Whether the workspace still runs anything.
const onSshdRunning = async (id: string) =>
  (
    await lookOnSshd(
      `grep -lzxF -- ${WORKSPACE_MARK}=${id.toLowerCase()} /proc/[0-9]*/environ 2>/dev/null | grep -q .`,
    )
  ).exitCode === 0;

describe.skipIf(!process.env.TEST_SSH_URL)("a workspace on a real sshd", () => {
  it("closed by a manager ends the command running in it", async () => {
    const w = await sshdWorld();
    await w.post(w.ada, "Sleep there");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "sshd" }]);
    const { path } = opened!.value as { path: string };
    const [row] = await w.db.select({ id: threadWorkspace.id }).from(threadWorkspace);
    await w.post(w.ada, "Now sleep");
    const { ids } = await w.asks(w.threadId, [SHELL, { command: "echo started; sleep 300" }]);
    await eventually(
      async () =>
        (await w.detail()).rows.find((row) => row.kind === "tool" && row.id === ids[0]) as
          | { state: string }
          | undefined,
      (row) => row?.state === "waiting",
    );
    expect(await w.decide(w.ada, ids[0]!, true)).toBe(200);
    await eventually(
      async () => onSshdRunning(row!.id),
      (running) => running,
    );
    const closed = await w.api("POST", `/thread-workspaces/${row!.id}/close`, w.ada.cookie);
    expect(await w.json(closed)).toEqual({ status: "closed" });
    expect(lastResult(await w.answers(w.threadId, "Closed."))).toEqual({
      ok: false,
      error: "The workspace was closed while this ran.",
    });
    expect(await onSshd(path)).toBe(false);
    expect(await onSshdRunning(row!.id)).toBe(false);
  }, 60_000);

  it("is deleted from the machine when its environment is removed cleaning up", async () => {
    const w = await sshdWorld();
    await w.post(w.ada, "Open it");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "sshd" }]);
    const { path } = opened!.value as { path: string };
    expect(await onSshd(path)).toBe(true);
    const removed = await w.api("DELETE", `/environment-hosts/${w.sshd.id}`, w.ada.cookie, {
      workspaces: "clean",
    });
    expect(removed.status).toBe(200);
    expect(await onSshd(path)).toBe(false);
  }, 60_000);

  it("is checked ready, and the agent opens a workspace there and runs a command in its folder", async () => {
    const w = await sshdWorld();

    await w.post(w.ada, "Who are you there?");
    const [opened, ran, wrote, edited, read, found, cleaned] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "sshd" }],
      [SHELL, { command: "whoami && pwd" }],
      [WRITE_FILE, { path: "src/app.ts", content: "export const greeting = 'hi';\n" }],
      [EDIT_FILE, { path: "src/app.ts", old_string: "'hi'", new_string: "'hello'" }],
      [READ_FILE, { path: "src/app.ts" }],
      [SEARCH_FILES, { pattern: "greet", glob: "*.ts" }],
      [CLEAN_UP, {}],
    );
    const { path: folder } = opened!.value as { path: string };
    const login = new URL(process.env.TEST_SSH_URL!).username;
    expect(folder).toMatch(new RegExp(`^/home/${login}/agent-workspaces/[0-9a-z]{26}$`));
    expect(ran).toEqual({
      ok: true,
      value: { exit_code: 0, output: `${login}\n${folder}\n`, cut: false, timed_out: false },
    });
    const path = `${folder}/src/app.ts`;
    expect(wrote).toEqual({ ok: true, value: { path, bytes: 30, created: true } });
    expect(edited).toEqual({ ok: true, value: { path, replacements: 1 } });
    expect(read).toMatchObject({
      ok: true,
      value: { content: "1\texport const greeting = 'hello';" },
    });
    expect(found).toEqual({
      ok: true,
      value: {
        matches: [`${path}:1:export const greeting = 'hello';`],
        count: 1,
        truncated: false,
      },
    });
    expect(cleaned).toEqual({ ok: true, value: { host: "sshd", path: folder } });
    expect(await onSshd(folder)).toBe(false);
  }, 60_000);

  it("opens a workspace in the host's own workspace folder and deletes it from there", async () => {
    const w = await sshdWorld("~/work/agents");
    await w.post(w.ada, "Where are you?");
    const [opened, ran, cleaned] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "sshd" }],
      [SHELL, { command: "pwd" }],
      [CLEAN_UP, {}],
    );
    const { path } = opened!.value as { path: string };
    const login = new URL(process.env.TEST_SSH_URL!).username;
    expect(path).toMatch(new RegExp(`^/home/${login}/work/agents/[0-9a-z]{26}$`));
    expect(ran).toMatchObject({ ok: true, value: { exit_code: 0, output: `${path}\n` } });
    expect(cleaned).toEqual({ ok: true, value: { host: "sshd", path } });
    expect(await onSshd(path)).toBe(false);
  }, 60_000);

  it("is not added with a workspace folder its login user cannot write", async () => {
    const url = new URL(process.env.TEST_SSH_URL!);
    const w = await world(
      {},
      {
        hosts: {
          keypairs: () => ({ privateKey: TEST_SSH_PRIVATE_KEY, publicKey: TEST_SSH_PUBLIC_KEY }),
        },
      },
    );
    const res = await added(w.api, w.ada.cookie, {
      name: "sshd",
      description: "",
      address: url.hostname,
      port: Number(url.port || 22),
      login: url.username,
      workspaceFolder: "/srv/agents",
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: `${url.username} cannot create or write /srv/agents`,
      field: "workspaceFolder",
    });
  });
});
