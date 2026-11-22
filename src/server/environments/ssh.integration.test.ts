import { ulid } from "ulid";
import { describe, expect, test } from "vite-plus/test";

import { testHost } from "@/server/testing/ssh.ts";

import { usernameFor } from "./command.ts";
import { createSshAdapter, generateKeypair } from "./ssh.ts";

const ssh = createSshAdapter();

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
});
