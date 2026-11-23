import { ulid } from "ulid";
import { afterAll, describe, expect, test } from "vite-plus/test";

import {
  TEST_SSH_PASSWORD,
  TEST_SSH_PASSWORD_LOGIN,
  testHost,
  testSshAdapter,
} from "@/server/testing/ssh.ts";

import { usernameFor } from "./command.ts";
import { generateKeypair } from "./ssh.ts";

const ssh = testSshAdapter();
afterAll(async () => ssh.removeMade());

// A workspace user of its own that looks at the others; commands as one end what it runs, so the
// login user never runs them.
let looker: string | undefined;
async function observer() {
  if (!looker) {
    looker = usernameFor(ulid());
    await ssh.ensureUser(testHost(), looker);
  }
  return looker;
}

describe.skipIf(!process.env.TEST_SSH_URL)("the SSH adapter on a real sshd", () => {
  test("logs in with the key, pins nothing it was not given, and sees passwordless sudo", async () => {
    const result = await ssh.check(testHost());
    expect(result).toEqual({ ok: true, hostKey: expect.stringMatching(/^ssh-\S+ \S+$/) });
  });

  test("a user without passwordless sudo fails the check", async () => {
    const result = await ssh.check(testHost("plain"));
    expect(result).toMatchObject({ ok: false, error: "The user has no passwordless sudo" });
    expect(result.hostKey).toMatch(/^ssh-/);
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

  test("a workspace user is made once, with a private home, and commands run as it there", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    const made = await ssh.ensureUser(host, name);
    expect(await ssh.ensureUser(host, name)).toEqual(made);
    expect(made.home).toBe(`/home/${name}`);

    const me = await ssh.exec(host, name, "whoami && pwd && stat -c %a .", { timeoutMs: 10_000 });
    expect(me).toEqual({
      exitCode: 0,
      output: `${name}\n${made.home}\n700\n`,
      cut: false,
      timedOut: false,
    });
    const count = await ssh.exec(host, await observer(), `getent passwd ${name} | wc -l`, {
      timeoutMs: 10_000,
    });
    expect(count.output.trim()).toBe("1");
  });

  test("exit codes, merged output, streaming, quoting", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const seen: string[] = [];
    const result = await ssh.exec(host, name, `echo "it's $USER"; echo oops >&2; exit 3`, {
      timeoutMs: 10_000,
      onOutput: (text) => seen.push(text),
    });
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain(`it's ${name}\n`);
    expect(result.output).toContain("oops\n");
    expect(seen.join("")).toBe(result.output);
  });

  test("a command that reads its input finds it empty", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const result = await ssh.exec(host, name, "cat; echo read", { timeoutMs: 5_000 });
    expect(result).toMatchObject({ exitCode: 0, output: "read\n", timedOut: false });
  });

  test("a command past its timeout is ended", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const result = await ssh.exec(host, name, "sleep 30", { timeoutMs: 1_000 });
    expect(result).toMatchObject({ exitCode: 124, timedOut: true });
  });

  test("long output keeps its start and end", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const result = await ssh.exec(
      host,
      name,
      "echo start; head -c 200000 /dev/zero | tr '\\0' x; echo; echo end",
      {
        timeoutMs: 10_000,
      },
    );
    expect(result.cut).toBe(true);
    expect(result.output.startsWith("start\n")).toBe(true);
    expect(result.output.endsWith("end\n")).toBe(true);
    expect(result.output.length).toBeLessThan(70_000);
  });

  test("a stopped command ends and leaves nothing running", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const controller = new AbortController();
    const running = ssh.exec(host, name, "echo go; sleep 60", {
      timeoutMs: 120_000,
      signal: controller.signal,
      onOutput: () => controller.abort(),
    });
    expect(await running).toMatchObject({ exitCode: null, timedOut: false });
    const left = await ssh.exec(host, await observer(), `pgrep -u ${name} || true`, {
      timeoutMs: 10_000,
    });
    expect(left.output.trim()).toBe("");
  });

  test("what a command starts in the background ends with it", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const result = await ssh.exec(host, name, "sleep 300 >/dev/null 2>&1 & echo ok", {
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ exitCode: 0, output: "ok\n" });
    const left = await ssh.exec(host, await observer(), `pgrep -u ${name} || true`, {
      timeoutMs: 10_000,
    });
    expect(left.output.trim()).toBe("");
  });

  test("a background job that keeps the output open does not hold the command past its end", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    const started = Date.now();
    const result = await ssh.exec(host, name, "sleep 300 & echo bg", { timeoutMs: 10_000 });
    expect(result).toEqual({ exitCode: 0, output: "bg\n", cut: false, timedOut: false });
    expect(Date.now() - started).toBeLessThan(5_000);
    const left = await ssh.exec(host, await observer(), `pgrep -u ${name} || true`, {
      timeoutMs: 10_000,
    });
    expect(left.output.trim()).toBe("");
  });

  test("one workspace user cannot read another's home", async () => {
    const host = testHost();
    const [a, b] = [usernameFor(ulid()), usernameFor(ulid())];
    await ssh.ensureUser(host, a);
    const home = (await ssh.ensureUser(host, b)).home;
    await ssh.exec(host, b, "echo secret > note", { timeoutMs: 10_000 });
    const result = await ssh.exec(host, a, `cat ${home}/note`, { timeoutMs: 10_000 });
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Permission denied");
  });

  test("a deleted user is gone with its home, what it ran and what it left in /tmp", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    const { home } = await ssh.ensureUser(host, name);
    const leftAt = `/tmp/${name}-left`;
    const running = ssh.exec(host, name, `echo x > ${leftAt}; echo started; sleep 600`, {
      timeoutMs: 700_000,
    });
    const look = async (command: string) =>
      (await ssh.exec(host, await observer(), command, { timeoutMs: 10_000 })).output.trim();
    for (let tries = 0; (await look(`pgrep -u ${name} sleep || true`)) === ""; tries += 1) {
      if (tries > 100) throw new Error("the command never started");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await ssh.destroyUser(host, name);
    expect((await running).exitCode).not.toBe(0);
    expect(await look(`getent passwd ${name} | wc -l`)).toBe("0");
    expect(await look(`test -e ${home} && echo there || echo gone`)).toBe("gone");
    expect(await look(`test -e ${leftAt} && echo there || echo gone`)).toBe("gone");
    // Twice is fine.
    await ssh.destroyUser(host, name);
  });

  test("two deletes of one user at once both succeed", async () => {
    const host = testHost();
    const name = usernameFor(ulid());
    await ssh.ensureUser(host, name);
    await ssh.exec(host, name, "sleep 300 >/dev/null 2>&1 &", { timeoutMs: 10_000 });
    await Promise.all([ssh.destroyUser(host, name), ssh.destroyUser(host, name)]);
    const left = await ssh.exec(host, await observer(), `getent passwd ${name} | wc -l`, {
      timeoutMs: 10_000,
    });
    expect(left.output.trim()).toBe("0");
  });

  test("no user but a workspace's is ever deleted", async () => {
    await expect(ssh.destroyUser(testHost(), "admin")).rejects.toThrow(/not a workspace user/);
  });
});
