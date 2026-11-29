import { ulid } from "ulid";
import { afterAll, describe, expect, test } from "vite-plus/test";

import { inDefaultFolder, testHost, testSshAdapter } from "@/server/app/testing/ssh.ts";

import type { WorkspaceAt } from "./adapter.ts";
import {
  failureOf,
  fieldsOf,
  listedOf,
  READ_SCRIPT,
  READ_STDOUT,
  readResultOf,
  SEARCH_SCRIPT,
  searchArgs,
  WHOLE_SCRIPT,
  WRITE_SCRIPT,
} from "./files.ts";
import { createSshAdapter } from "./ssh.ts";

const ssh = testSshAdapter();
afterAll(async () => ssh.removeMade());
const host = testHost("plain");

// A new workspace, and its folder.
async function workspace() {
  const id = ulid();
  const { path } = await ssh.ensureWorkspace(host, inDefaultFolder(id));
  return { at: { id, path }, path };
}

const run = (at: WorkspaceAt, script: string, args: string[], stdin?: Buffer) =>
  ssh.script(host, at, script, {
    args,
    maxStdout: READ_STDOUT,
    timeoutMs: 30_000,
    ...(stdin && { stdin }),
  });

async function write(at: WorkspaceAt, path: string, content: string | Buffer) {
  const result = await run(at, WRITE_SCRIPT, [path], Buffer.from(content));
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  const {
    fields: [made],
    rest,
  } = fieldsOf(result.stdout, 1);
  return { path: rest.toString(), created: made === "1" };
}

async function read(at: WorkspaceAt, path: string, offset = 1, limit = 2000) {
  const result = await run(at, READ_SCRIPT, [path, String(offset), String(limit)]);
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  return readResultOf(result.stdout, { offset, over: result.over });
}

async function whole(at: WorkspaceAt, path: string) {
  const result = await run(at, WHOLE_SCRIPT, [path]);
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  return fieldsOf(result.stdout, 1).rest;
}

async function search(at: WorkspaceAt, input: Parameters<typeof searchArgs>[0]) {
  const result = await run(at, SEARCH_SCRIPT, searchArgs(input));
  return {
    exitCode: result.exitCode,
    stderr: result.stderr,
    ...listedOf(result.stdout, input.limit),
  };
}

describe.skipIf(!process.env.TEST_SSH_URL)("files in a workspace on a real sshd", () => {
  test("a written file reads back byte for byte, whatever it holds", async () => {
    const { at, path: folder } = await workspace();
    const content = `it's "$HOME" \\ back\r\nno newline at the end`;
    expect(await write(at, "notes.txt", content)).toEqual({
      path: `${folder}/notes.txt`,
      created: true,
    });
    const fromLoginHome = `~/agent-workspaces/${at.id.toLowerCase()}/notes.txt`;
    expect(((await whole(at, fromLoginHome)) as Buffer).toString()).toBe(content);
    expect(await write(at, `${folder}/notes.txt`, "again\n")).toMatchObject({ created: false });
    expect(await read(at, "notes.txt")).toEqual({
      path: `${folder}/notes.txt`,
      content: "1\tagain",
      first_line: 1,
      total_lines: 1,
      truncated: false,
    });
  });

  test("a write makes parent directories and keeps an existing file's mode", async () => {
    const { at, path: folder } = await workspace();
    await write(at, "a/b/run.sh", "echo one\n");
    await ssh.exec(host, at, "chmod 755 a/b/run.sh", { timeoutMs: 10_000 });
    await write(at, "a/b/run.sh", "echo two\n");
    const mode = await ssh.exec(host, at, "stat -c %a a/b/run.sh && ./a/b/run.sh", {
      timeoutMs: 10_000,
    });
    expect(mode.output).toBe("755\ntwo\n");
    expect(await read(at, "a")).toEqual({ error: "a is a directory; use search with a glob." });
    expect(await write(at, "a", "x")).toEqual({
      error: "a is a directory; use search with a glob.",
    });
    expect(folder).toMatch(/^\/home\/plain\/agent-workspaces\//);
  });

  test("reads a part by offset and limit, and the start of a large file", async () => {
    const { at } = await workspace();
    await ssh.exec(host, at, "seq 1 10 > ten && seq 1 600000 > big", { timeoutMs: 10_000 });
    expect(await read(at, "ten", 4, 2)).toMatchObject({
      content: "4\t4\n5\t5",
      first_line: 4,
      total_lines: 10,
      truncated: true,
    });
    expect(await read(at, "ten", 11)).toEqual({ past: 10, path: expect.stringMatching(/ten$/) });
    const big = (await read(at, "big")) as { content: string; truncated: boolean };
    expect(big).toMatchObject({ total_lines: 600000, truncated: true });
    expect(big.content.split("\n")).toHaveLength(2000);
  });

  test("a binary file, a missing one, and one the login user may not read are refused", async () => {
    const { at } = await workspace();
    await ssh.exec(host, at, "head -c 100 /dev/zero > zeros", { timeoutMs: 10_000 });
    expect(await read(at, "zeros")).toEqual({ binary: expect.stringMatching(/zeros$/) });
    expect(await read(at, "nothing")).toEqual({ error: "No file at nothing." });
    expect(await read(at, "/etc/shadow")).toEqual({ error: "Permission denied: /etc/shadow." });
    expect(await write(at, "/etc/planted", "x")).toMatchObject({
      error: expect.stringMatching(/Permission denied|Read-only/),
    });
  });

  test("files outside the folder are the login user's to work on too", async () => {
    const { at, path } = await workspace();
    const outside = `${path}-outside.txt`;
    try {
      expect(await write(at, outside, "out\n")).toEqual({ path: outside, created: true });
      expect(await read(at, outside)).toMatchObject({ content: "1\tout" });
    } finally {
      await ssh.exec(host, at, `rm -f ${outside}`, { timeoutMs: 10_000 });
    }
  });

  test("paths that look like options or hold spaces work", async () => {
    const { at, path: folder } = await workspace();
    expect(await write(at, "-n", "dash\n")).toEqual({ path: `${folder}/-n`, created: true });
    expect(await write(at, "my dir/a file", "spaced\n")).toMatchObject({ created: true });
    expect(await read(at, "-n")).toMatchObject({ content: "1\tdash" });
    expect(await read(at, "my dir/a file")).toMatchObject({ content: "1\tspaced" });
  });

  test("a profile that prints does not reach what is read", async () => {
    // A login user of its own, as other tests run as `plain` while this one's profile prints. It
    // is made and deleted through `admin`, whose sudo needs no password.
    const login = `p${ulid().toLowerCase().slice(-12)}`;
    const admin = testHost();
    const adminId = ulid();
    const adminAt = {
      id: adminId,
      path: (await ssh.ensureWorkspace(admin, inDefaultFolder(adminId))).path,
    };
    const asAdmin = (command: string) => ssh.exec(admin, adminAt, command, { timeoutMs: 30_000 });
    const made = await asAdmin(
      [
        `sudo -n useradd --create-home --shell /bin/bash ${login}`,
        `sudo -n usermod -p '*' ${login}`,
        `sudo -n install -d -m 700 -o ${login} -g ${login} /home/${login}/.ssh`,
        `sudo -n install -m 600 -o ${login} -g ${login} ~/.ssh/authorized_keys /home/${login}/.ssh/`,
      ].join(" && "),
    );
    expect(made).toMatchObject({ exitCode: 0, output: "" });
    try {
      // Its workspace goes with the user, so the adapter that deletes what it made is not used.
      const own = testHost(login);
      const bare = createSshAdapter();
      const id = ulid();
      const at = { id, path: (await bare.ensureWorkspace(own, inDefaultFolder(id))).path };
      await bare.exec(
        own,
        at,
        `for f in ~/.bashrc ~/.profile; do echo 'echo noisy' >> "$f"; done; echo quiet > f`,
        { timeoutMs: 10_000 },
      );
      const result = await bare.script(own, at, READ_SCRIPT, {
        args: ["f", "1", "2000"],
        maxStdout: READ_STDOUT,
        timeoutMs: 30_000,
      });
      expect(result.exitCode).toBe(0);
      expect(readResultOf(result.stdout, { offset: 1, over: result.over })).toMatchObject({
        content: "1\tquiet",
      });
    } finally {
      await asAdmin(`sudo -n pkill -KILL -u ${login}; sudo -n userdel --remove ${login}`);
    }
  });

  test("searches by pattern with and without a glob, and lists files by glob", async () => {
    const { at, path: folder } = await workspace();
    await write(at, "src/a.ts", "const Alpha = 1;\nconst beta = 2;\n");
    await write(at, "src/b.md", "alpha in prose\n");
    await write(at, ".git/config", "alpha hidden\n");
    expect(await search(at, { pattern: "alpha", caseInsensitive: true, limit: 10 })).toEqual({
      exitCode: 0,
      stderr: "",
      items: expect.arrayContaining([
        `${folder}/src/a.ts:1:const Alpha = 1;`,
        `${folder}/src/b.md:1:alpha in prose`,
      ]),
      truncated: false,
    });
    expect(
      (await search(at, { pattern: "alpha", glob: "*.md", path: "src", limit: 10 })).items,
    ).toEqual(["./src/b.md:1:alpha in prose"]);
    expect((await search(at, { pattern: "const", limit: 1 })).truncated).toBe(true);
    expect(await search(at, { pattern: "nowhere", limit: 10 })).toMatchObject({
      exitCode: 1,
      items: [],
    });
    const bad = await search(at, { pattern: "(", limit: 10 });
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toMatch(/\(/);
    expect((await search(at, { glob: "*.ts", limit: 10 })).items).toEqual([`${folder}/src/a.ts`]);
  });

  test("a search still finds what it can read beside a file it cannot", async () => {
    const { at, path: folder } = await workspace();
    await write(at, "d/open.txt", "needle\n");
    await write(at, "d/shut.txt", "needle\n");
    await ssh.exec(host, at, "chmod 000 d/shut.txt", { timeoutMs: 10_000 });
    const found = await search(at, { pattern: "needle", path: "d", limit: 10 });
    expect(found.exitCode).toBe(2);
    expect(found.items).toEqual(["./d/open.txt:1:needle"]);
    expect(folder).toMatch(/^\/home\/plain\/agent-workspaces\//);
  });

  test("a write goes through a symlink, and leaves a file it may not write alone", async () => {
    const { at, path: folder } = await workspace();
    await write(at, "real/target.txt", "before\n");
    await ssh.exec(host, at, "ln -s real/target.txt link && ln -s real/new.txt dangling", {
      timeoutMs: 10_000,
    });
    expect(await write(at, "link", "after\n")).toEqual({
      path: `${folder}/real/target.txt`,
      created: false,
    });
    expect(await write(at, "dangling", "new\n")).toEqual({
      path: `${folder}/real/new.txt`,
      created: true,
    });
    await write(at, "locked", "kept\n");
    await ssh.exec(host, at, "chmod 444 locked", { timeoutMs: 10_000 });
    expect(await write(at, "locked", "changed\n")).toEqual({
      error: "Permission denied: locked.",
    });
    const seen = await ssh.exec(
      host,
      at,
      "test -L link && test -L dangling && cat real/target.txt real/new.txt locked",
      { timeoutMs: 10_000 },
    );
    expect(seen.output).toBe("after\nnew\nkept\n");
  });

  test("a new file follows the umask, and a failed write leaves the file as it was", async () => {
    const { at } = await workspace();
    await write(at, "fresh", "x\n");
    await write(at, "kept", "before\n");
    await ssh.exec(host, at, "chmod 555 .", { timeoutMs: 10_000 });
    expect(await write(at, "kept", "after\n")).toMatchObject({
      error: expect.stringMatching(/Permission denied/),
    });
    await ssh.exec(host, at, "chmod 700 .", { timeoutMs: 10_000 });
    const seen = await ssh.exec(host, at, "stat -c %a fresh && cat kept && ls -A", {
      timeoutMs: 10_000,
    });
    expect(seen.output).toMatch(/^6[0-7][0-7]\nbefore\n/);
    expect(seen.output).not.toMatch(/\.write\./);
  });
});
