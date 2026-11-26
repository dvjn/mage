import { ulid } from "ulid";
import { afterAll, describe, expect, test } from "vite-plus/test";

import {
  TEST_SSH_PASSWORD,
  TEST_SSH_PASSWORD_LOGIN,
  inDefaultFolder,
  testHost,
  testSshAdapter,
} from "@/server/testing/ssh.ts";

import type { WorkspaceAt } from "./adapter.ts";
import { WORKSPACE_MARK, workspacePath } from "./command.ts";
import { generateKeypair } from "./ssh.ts";

const ssh = testSshAdapter();
afterAll(async () => ssh.removeMade());

// Workspaces run as a login user without sudo.
const host = () => testHost("plain");

// A new workspace on the host.
async function workspace(): Promise<WorkspaceAt> {
  const id = ulid();
  return { id, path: (await ssh.ensureWorkspace(host(), inDefaultFolder(id))).path };
}

// A workspace of its own that looks at the others, as a call in one ends only what it runs.
let looker: WorkspaceAt | undefined;
async function look(command: string) {
  looker ??= await workspace();
  return (await ssh.exec(host(), looker, command, { timeoutMs: 10_000 })).output.trim();
}

// How many processes run marked as the workspace's.
const markedOf = (at: WorkspaceAt) =>
  look(
    `grep -lzxF -- ${WORKSPACE_MARK}=${at.id.toLowerCase()} /proc/[0-9]*/environ 2>/dev/null | wc -l`,
  );

describe.skipIf(!process.env.TEST_SSH_URL)("the SSH adapter on a real sshd", () => {
  test("logs in with the key, pins nothing it was not given, and finds the tools it needs", async () => {
    const result = await ssh.check(testHost());
    expect(result).toEqual({ ok: true, hostKey: expect.stringMatching(/^ssh-\S+ \S+$/) });
  });

  test("reaches the host for the key the check then sees, and says when nothing answers", async () => {
    const { address, port } = testHost();
    const reached = await ssh.reach(address, port);
    const checked = await ssh.check(testHost());
    expect(reached).toEqual({ ok: true, hostKey: checked.hostKey });
    expect(await ssh.reach("127.0.0.1", 1)).toEqual({
      ok: false,
      error: expect.stringMatching(/^The host is unreachable: /),
    });
  });

  test("a user without sudo passes the check", async () => {
    const result = await ssh.check(testHost("plain"));
    expect(result).toEqual({ ok: true, hostKey: expect.stringMatching(/^ssh-/) });
  });

  test("a workspace folder the login user cannot make or write fails the check by name", async () => {
    const result = await ssh.check({ ...testHost("plain"), workspaceFolder: "/srv/agents" });
    expect(result).toEqual({
      ok: false,
      error: "plain cannot create or write /srv/agents",
      hostKey: expect.stringMatching(/^ssh-/),
    });
  });

  test("a workspace folder under the home or elsewhere passes the check, made private", async () => {
    const elsewhere = `/tmp/agents-${ulid().toLowerCase()}`;
    for (const workspaceFolder of ["~/work/agents", elsewhere]) {
      const result = await ssh.check({ ...host(), workspaceFolder });
      expect(result).toEqual({ ok: true, hostKey: expect.stringMatching(/^ssh-/) });
    }
    expect(await look(`stat -c %a ~/work/agents ${elsewhere} && ls -A ${elsewhere} | wc -l`)).toBe(
      "700\n700\n0",
    );
    await look(`rm -rf ${elsewhere}`);
  });

  test("another key is refused", async () => {
    const other = { ...testHost(), privateKey: generateKeypair().privateKey };
    expect(await ssh.check(other)).toEqual({ ok: false, error: "The host refused the key" });
  });

  test("a pinned host key that differs is refused", async () => {
    const pinned = { ...testHost(), hostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther" };
    expect(await ssh.check(pinned)).toMatchObject({ ok: false, error: "The host key changed" });
  });

  test("the pinned host key is accepted", async () => {
    const first = await ssh.check(testHost());
    if (!first.ok) throw new Error(first.error);
    expect(await ssh.check({ ...testHost(), hostKey: first.hostKey })).toEqual(first);
  });

  test("a closed port is unreachable", async () => {
    const closed = { ...testHost(), port: 1 };
    const result = await ssh.check(closed);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/unreachable/) });
  });

  describe("installing the key with a password", () => {
    // The password user, with a key of its own so earlier runs do not matter.
    function keyless() {
      const keypair = generateKeypair();
      const target = { ...testHost(TEST_SSH_PASSWORD_LOGIN), privateKey: keypair.privateKey };
      return { target, publicKey: keypair.publicKey };
    }

    test("authorizes the key, which then logs in, and again is fine", async () => {
      const { target, publicKey } = keyless();
      expect(await ssh.check(target)).toEqual({ ok: false, error: "The host refused the key" });
      const installed = await ssh.installKey(target, publicKey, TEST_SSH_PASSWORD);
      expect(installed).toEqual({ ok: true, hostKey: expect.stringMatching(/^ssh-\S+ \S+$/) });
      expect(await ssh.check(target)).toEqual(installed);
      expect(await ssh.installKey(target, publicKey, TEST_SSH_PASSWORD)).toEqual(installed);
    });

    test("a wrong password is refused", async () => {
      const { target, publicKey } = keyless();
      expect(await ssh.installKey(target, publicKey, "wrong")).toEqual({
        ok: false,
        error: "The host refused the password",
      });
    });

    test("a user that logs in with a key only refuses the password", async () => {
      const { publicKey } = keyless();
      expect(await ssh.installKey(testHost(), publicKey, TEST_SSH_PASSWORD)).toEqual({
        ok: false,
        error: "The host refused the password",
      });
    });

    test("a pinned host key that differs stops it", async () => {
      const { target, publicKey } = keyless();
      const pinned = { ...target, hostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther" };
      expect(await ssh.installKey(pinned, publicKey, TEST_SSH_PASSWORD)).toMatchObject({
        ok: false,
        error: "The host key changed",
      });
    });
  });

  test("a workspace's folder is made once, private, in the login user's home, where commands start", async () => {
    const id = ulid();
    const made = await ssh.ensureWorkspace(host(), inDefaultFolder(id));
    expect(await ssh.ensureWorkspace(host(), inDefaultFolder(id))).toEqual(made);
    expect(made.path).toBe(`/home/plain/agent-workspaces/${id.toLowerCase()}`);
    const at = { id, path: made.path };
    const me = await ssh.exec(host(), at, "whoami && pwd && stat -c %a .", { timeoutMs: 10_000 });
    expect(me).toEqual({
      exitCode: 0,
      output: `plain\n${made.path}\n700\n`,
      cut: false,
      timedOut: false,
    });
  });

  test("exit codes, merged output, streaming, quoting", async () => {
    const at = await workspace();
    const seen: string[] = [];
    const result = await ssh.exec(host(), at, `echo "it's $USER"; echo oops >&2; exit 3`, {
      timeoutMs: 10_000,
      onOutput: (text) => seen.push(text),
    });
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain(`it's plain\n`);
    expect(result.output).toContain("oops\n");
    expect(seen.join("")).toBe(result.output);
  });

  test("a command that reads its input finds it empty", async () => {
    const result = await ssh.exec(host(), await workspace(), "cat; echo read", {
      timeoutMs: 5_000,
    });
    expect(result).toMatchObject({ exitCode: 0, output: "read\n", timedOut: false });
  });

  test("a command past its timeout is ended", async () => {
    const at = await workspace();
    const result = await ssh.exec(host(), at, "sleep 30", { timeoutMs: 1_000 });
    expect(result).toMatchObject({ exitCode: 124, timedOut: true });
    expect(await markedOf(at)).toBe("0");
  });

  test("long output keeps its start and end", async () => {
    const result = await ssh.exec(
      host(),
      await workspace(),
      "echo start; head -c 200000 /dev/zero | tr '\\0' x; echo; echo end",
      { timeoutMs: 10_000 },
    );
    expect(result.cut).toBe(true);
    expect(result.output.startsWith("start\n")).toBe(true);
    expect(result.output.endsWith("end\n")).toBe(true);
    expect(result.output.length).toBeLessThan(70_000);
  });

  test("a stopped command ends and leaves nothing running", async () => {
    const at = await workspace();
    const controller = new AbortController();
    const running = ssh.exec(host(), at, "echo go; sleep 60", {
      timeoutMs: 120_000,
      signal: controller.signal,
      onOutput: () => controller.abort(),
    });
    expect(await running).toMatchObject({ exitCode: null, timedOut: false });
    expect(await markedOf(at)).toBe("0");
  });

  test("a background job holding the output ends with the command, which is not timed out", async () => {
    const at = await workspace();
    const started = Date.now();
    const result = await ssh.exec(host(), at, "sleep 300 & echo ok", { timeoutMs: 10_000 });
    expect(result).toEqual({ exitCode: 0, output: "ok\n", cut: false, timedOut: false });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(await markedOf(at)).toBe("0");
  });

  test("what a command starts in a session of its own ends with it too", async () => {
    const at = await workspace();
    const result = await ssh.exec(
      host(),
      at,
      "setsid sleep 300 >/dev/null 2>&1 < /dev/null & echo ok",
      {
        timeoutMs: 10_000,
      },
    );
    expect(result).toMatchObject({ exitCode: 0, output: "ok\n" });
    expect(await markedOf(at)).toBe("0");
  });

  test("a workspace in another folder is made, run in and deleted there", async () => {
    const id = ulid();
    const made = await ssh.ensureWorkspace(host(), {
      id,
      path: workspacePath("~/work/agents", id),
    });
    expect(made.path).toBe(`/home/plain/work/agents/${id.toLowerCase()}`);
    const at = { id, path: made.path };
    expect(await ssh.exec(host(), at, "pwd && stat -c %a .", { timeoutMs: 10_000 })).toMatchObject({
      exitCode: 0,
      output: `${made.path}\n700\n`,
    });
    await ssh.destroyWorkspace(host(), at);
    expect(await look(`test -e ${made.path} && echo there || echo gone`)).toBe("gone");
  });

  test("a deleted workspace is gone with its folder and what it ran, leaving others running", async () => {
    const [at, other] = [await workspace(), await workspace()];
    const running = ssh.exec(host(), at, "echo started; sleep 600", { timeoutMs: 700_000 });
    const elsewhere = ssh.exec(host(), other, "sleep 2; echo still", { timeoutMs: 10_000 });
    for (let tries = 0; (await markedOf(at)) === "0"; tries += 1) {
      if (tries > 100) throw new Error("the command never started");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await ssh.destroyWorkspace(host(), at);
    expect((await running).exitCode).not.toBe(0);
    expect(await markedOf(at)).toBe("0");
    expect(await look(`test -e ${at.path} && echo there || echo gone`)).toBe("gone");
    expect(await elsewhere).toMatchObject({ exitCode: 0, output: "still\n" });
    // Twice is fine.
    await ssh.destroyWorkspace(host(), at);
  });

  test("a call in a deleted workspace's folder says it is gone", async () => {
    const at = await workspace();
    await ssh.destroyWorkspace(host(), at);
    const result = await ssh.exec(host(), at, "echo ran", { timeoutMs: 10_000 });
    expect(result).toMatchObject({ exitCode: 1, output: expect.stringMatching(/folder is gone/) });
  });

  test("two deletes of one workspace at once both succeed", async () => {
    const at = await workspace();
    await ssh.exec(host(), at, "touch a b c", { timeoutMs: 10_000 });
    await Promise.all([ssh.destroyWorkspace(host(), at), ssh.destroyWorkspace(host(), at)]);
    expect(await look(`test -e ${at.path} && echo there || echo gone`)).toBe("gone");
  });

  test("an id that could name another folder is refused", async () => {
    await expect(ssh.destroyWorkspace(host(), { id: "..", path: "/tmp" })).rejects.toThrow(
      /not a workspace id/,
    );
  });

  test("a folder that does not end in the workspace's name is not deleted", async () => {
    const at = await workspace();
    const other = await workspace();
    await expect(ssh.destroyWorkspace(host(), { id: at.id, path: other.path })).rejects.toThrow(
      /could not be deleted/,
    );
    expect(await look(`test -e ${other.path} && echo there || echo gone`)).toBe("there");
  });
});
