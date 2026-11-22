import { describe, expect, it } from "vite-plus/test";

import { eventually, world, type World } from "@/server/testing/contract.ts";
import { fakeHosts, host, keypairs } from "@/server/testing/hosts.ts";
import { TEST_SSH_PRIVATE_KEY, TEST_SSH_PUBLIC_KEY } from "@/server/testing/ssh.ts";
import type { EnvironmentHost } from "@/shared/environments.ts";

import { LIST_HOSTS, OPEN_WORKSPACE, SHELL } from "./workspaces.ts";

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
    const [opened, ran] = await agentCalls(
      w,
      [OPEN_WORKSPACE, { host: "sshd" }],
      [SHELL, { command: "whoami && pwd" }],
    );
    const { user, home } = opened!.value as { user: string; home: string };
    expect(ran).toEqual({
      ok: true,
      value: { exit_code: 0, output: `${user}\n${home}\n`, cut: false, timed_out: false },
    });
  });
});
