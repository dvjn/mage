import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vite-plus/test";

import { eventually, world, type World } from "@/server/testing/contract.ts";
import { fakeHosts, host, keypairs } from "@/server/testing/hosts.ts";
import { TEST_SSH_PRIVATE_KEY, TEST_SSH_PUBLIC_KEY, testHost } from "@/server/testing/ssh.ts";
import { space } from "@/server/spaces/schema.ts";
import { queries } from "@/server/testing/tracing.ts";
import type { EnvironmentHost } from "@/shared/environments.ts";

import type { ToolContext } from "@/server/tools/registry.ts";

import { usernameFor } from "./command.ts";
import { SEARCH_SCRIPT, WHOLE_SCRIPT, WRITE_SCRIPT } from "./files.ts";
import { threadWorkspace } from "./schema.ts";
import { createSshAdapter } from "./ssh.ts";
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
  async function addHost(
    body: object,
    path = "/org/environment-hosts",
    checked = true,
  ): Promise<EnvironmentHost> {
    const added = await w.json<EnvironmentHost>(await w.api("POST", path, w.ada.cookie, body));
    if (!checked) return added;
    return w.json<EnvironmentHost>(
      await w.api("POST", `/environment-hosts/${added.id}/check`, w.ada.cookie),
    );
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
    await w.addHost(host("closed", "admin", 1));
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
        user: expect.stringMatching(/^ws-[0-9a-z]{26}$/),
        home: expect.stringMatching(/^\/home\/ws-/),
      },
    });
    expect(again).toEqual(first);
    expect(w.fake.state.made).toBe(1);
    expect(second).toEqual({
      ok: false,
      error: "This thread's workspace is on build; a thread has one workspace.",
    });
    const user = first!.value!.user as string;
    expect(ran).toEqual({
      ok: true,
      value: { exit_code: 3, output: `${user}\n`, cut: false, timed_out: false },
    });
    expect(w.fake.state.ran).toEqual([{ as: user, command: "whoami\necho more" }]);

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
  fake.state.onScript = (as, script, args, stdin) => {
    const path = args[0]!.startsWith("/") ? args[0]! : `/home/${as}/${args[0]}`;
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

describe("files in the agent's workspace", () => {
  it("are read, written, edited and searched without asking, while commands still ask", async () => {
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
    const { user } = opened!.value as { user: string };
    const path = `/home/${user}/note.txt`;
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
    // Only the command waited, and by then every file call had run.
    expect((await calls(w)).map((row) => [row.toolId, !!row.decision])).toEqual([
      [OPEN_WORKSPACE, false],
      [WRITE_FILE, false],
      [EDIT_FILE, false],
      [READ_FILE, false],
      [SEARCH_FILES, false],
      [SHELL, true],
    ]);
    expect(w.fake.state.scripts.every((script) => script.as === user)).toBe(true);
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
      username: threadWorkspace.username,
      status: threadWorkspace.status,
    })
    .from(threadWorkspace)
    .orderBy(threadWorkspace.createdAt);
}

describe("cleaning up the agent's workspace", () => {
  it("asks, then deletes the user and the workspace; opening again gives a new one", async () => {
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
    const { user } = opened!.value as { user: string };
    expect(cleaned).toEqual({ ok: true, value: { host: "build", user } });
    expect(shell).toMatchObject({ ok: false, error: expect.stringMatching(/open one first/) });
    const next = (again!.value as { user: string }).user;
    expect(next).not.toBe(user);
    expect([...w.fake.state.users]).toEqual([next]);
    expect(await workspaceRows(w)).toEqual([
      { threadId: w.threadId, username: next, status: "open" },
    ]);
    const decided = (await calls(w)).filter((row) => row.decision).map((row) => row.toolId);
    expect(decided).toEqual([CLEAN_UP, SHELL]);
  });

  it("left closing while the host does not answer, is finished by the sweep once it does", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.post(w.ada, "Clean up");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    const { user } = opened!.value as { user: string };
    w.fake.state.down = true;
    await w.post(w.ada, "Clean up now");
    const [pending] = await agentCalls(w, [CLEAN_UP, {}]);
    expect(pending).toEqual({
      ok: false,
      error: "The host did not answer; it will be cleaned up when the host answers.",
    });
    expect(await workspaceRows(w)).toMatchObject([{ username: user, status: "closing" }]);

    // Not tried again until a while after the host last failed to answer.
    w.fake.state.down = false;
    expect(await w.environments.sweep()).toBe(0);
    expect(w.fake.state.users.has(user)).toBe(true);
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60 * 1000);
    expect(await w.environments.sweep()).toBe(1);
    expect(w.fake.state.users.has(user)).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
  });

  it("of a deleted thread, or a thread gone with its space, is closed by the sweep", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.post(w.ada, "Open it");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    const { user } = opened!.value as { user: string };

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
    w.fake.state.users.add("ws-elsewhere");
    await w.db.insert(threadWorkspace).values({
      id: "elsewhere",
      threadId: there.id,
      hostId: first!.hostId,
      username: "ws-elsewhere",
      status: "open",
    });

    expect((await w.api("DELETE", `/threads/${w.threadId}`, w.ada.cookie)).status).toBe(200);
    // As the space sweep deletes a space, its threads with it.
    await w.db.delete(space).where(eq(space.id, other.id));
    expect((await workspaceRows(w)).map((row) => row.threadId)).toEqual([null, null]);
    expect(await w.environments.sweep()).toBe(2);
    expect(w.fake.state.users.has(user)).toBe(false);
    expect(w.fake.state.users.has("ws-elsewhere")).toBe(false);
    expect(await workspaceRows(w)).toEqual([]);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("the workspace sweep", () => {
  it("makes as many queries for ten workspaces as for one", async () => {
    const w = await hostsWorld();
    const { id: hostId } = await w.addHost(host("build"));
    const orphans = async (count: number) => {
      const ids = Array.from({ length: count }, (_, index) => `${count}-${index}`);
      for (const id of ids) w.fake.state.users.add(`ws-${id}`);
      await w.db.insert(threadWorkspace).values(
        ids.map((id) => ({
          id,
          threadId: null,
          hostId,
          username: `ws-${id}`,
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

  it("leaves the thread free to open elsewhere when its user could not be made", async () => {
    const w = await hostsWorld();
    await w.addHost(host("build"));
    await w.addHost(host("other"));
    w.fake.state.failUsers = true;
    await w.post(w.ada, "Open it");
    const [failed] = await agentCalls(w, [OPEN_WORKSPACE, { host: "build" }]);
    expect(failed).toMatchObject({ ok: false, error: "The user could not be made" });
    w.fake.state.failUsers = false;
    await w.post(w.ada, "Try the other");
    const [opened] = await agentCalls(w, [OPEN_WORKSPACE, { host: "other" }]);
    expect(opened).toMatchObject({ ok: true, value: { host: "other" } });
  });
});

describe.skipIf(!process.env.TEST_SSH_URL)("a workspace on a real sshd", () => {
  it("is checked ready, and the agent opens a workspace there and runs a command as its user", async () => {
    const url = new URL(process.env.TEST_SSH_URL!);
    const w = await world(
      {},
      {
        hosts: {
          keypairs: () => ({ privateKey: TEST_SSH_PRIVATE_KEY, publicKey: TEST_SSH_PUBLIC_KEY }),
        },
      },
    );
    const added = await w.json<EnvironmentHost>(
      await w.api("POST", "/org/environment-hosts", w.ada.cookie, {
        name: "sshd",
        address: url.hostname,
        port: Number(url.port || 22),
        login: url.username,
      }),
    );
    const checked = await w.json<EnvironmentHost>(
      await w.api("POST", `/environment-hosts/${added.id}/check`, w.ada.cookie),
    );
    expect(checked).toMatchObject({ status: "ready", error: null });

    await w.post(w.ada, "Who are you there?");
    const [opened, ran, wrote, edited, read, found, cleaned] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "sshd" }],
      [SHELL, { command: "whoami && pwd" }],
      [WRITE_FILE, { path: "src/app.ts", content: "export const greeting = 'hi';\n" }],
      [EDIT_FILE, { path: "src/app.ts", old_string: "'hi'", new_string: "'hello'" }],
      [READ_FILE, { path: "~/src/app.ts" }],
      [SEARCH_FILES, { pattern: "greet", glob: "*.ts" }],
      [CLEAN_UP, {}],
    );
    const { user, home } = opened!.value as { user: string; home: string };
    expect(ran).toEqual({
      ok: true,
      value: { exit_code: 0, output: `${user}\n${home}\n`, cut: false, timed_out: false },
    });
    const path = `${home}/src/app.ts`;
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
    expect(cleaned).toEqual({ ok: true, value: { host: "sshd", user } });
    const ssh = createSshAdapter();
    const looker = usernameFor(ulid());
    await ssh.ensureUser(testHost(), looker);
    const gone = await ssh.exec(testHost(), looker, `id ${user}`, { timeoutMs: 10_000 });
    expect(gone.exitCode).not.toBe(0);
  });
});
