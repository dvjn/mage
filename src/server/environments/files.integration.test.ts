import { ulid } from "ulid";
import { afterAll, describe, expect, test } from "vite-plus/test";

import { testHost, testSshAdapter } from "@/server/testing/ssh.ts";

import { usernameFor } from "./command.ts";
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

const ssh = testSshAdapter();
afterAll(async () => ssh.removeMade());
const host = testHost();

async function user() {
  const name = usernameFor(ulid());
  const { home } = await ssh.ensureUser(host, name);
  return { name, home };
}

const run = (as: string, script: string, args: string[], stdin?: Buffer) =>
  ssh.script(host, as, script, {
    args,
    maxStdout: READ_STDOUT,
    timeoutMs: 30_000,
    ...(stdin && { stdin }),
  });

async function write(as: string, path: string, content: string | Buffer) {
  const result = await run(as, WRITE_SCRIPT, [path], Buffer.from(content));
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  const {
    fields: [made],
    rest,
  } = fieldsOf(result.stdout, 1);
  return { path: rest.toString(), created: made === "1" };
}

async function read(as: string, path: string, offset = 1, limit = 2000) {
  const result = await run(as, READ_SCRIPT, [path, String(offset), String(limit)]);
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  return readResultOf(result.stdout, { offset, over: result.over });
}

async function whole(as: string, path: string) {
  const result = await run(as, WHOLE_SCRIPT, [path]);
  if (result.exitCode !== 0) return { error: failureOf(result.exitCode, path, result.stderr) };
  return fieldsOf(result.stdout, 1).rest;
}

async function search(as: string, input: Parameters<typeof searchArgs>[0]) {
  const result = await run(as, SEARCH_SCRIPT, searchArgs(input));
  return {
    exitCode: result.exitCode,
    stderr: result.stderr,
    ...listedOf(result.stdout, input.limit),
  };
}

describe.skipIf(!process.env.TEST_SSH_URL)("files in a workspace on a real sshd", () => {
  test("a written file reads back byte for byte, whatever it holds", async () => {
    const { name, home } = await user();
    const content = `it's "$HOME" \\ back\r\nno newline at the end`;
    expect(await write(name, "notes.txt", content)).toEqual({
      path: `${home}/notes.txt`,
      created: true,
    });
    expect(((await whole(name, "~/notes.txt")) as Buffer).toString()).toBe(content);
    expect(await write(name, `${home}/notes.txt`, "again\n")).toMatchObject({ created: false });
    expect(await read(name, "notes.txt")).toEqual({
      path: `${home}/notes.txt`,
      content: "1\tagain",
      first_line: 1,
      total_lines: 1,
      truncated: false,
    });
  });

  test("a write makes parent directories and keeps an existing file's mode", async () => {
    const { name, home } = await user();
    await write(name, "a/b/run.sh", "echo one\n");
    await ssh.exec(host, name, "chmod 755 a/b/run.sh", { timeoutMs: 10_000 });
    await write(name, "a/b/run.sh", "echo two\n");
    const mode = await ssh.exec(host, name, "stat -c %a a/b/run.sh && ./a/b/run.sh", {
      timeoutMs: 10_000,
    });
    expect(mode.output).toBe("755\ntwo\n");
    expect(await read(name, "a")).toEqual({ error: "a is a directory; use search with a glob." });
    expect(await write(name, "a", "x")).toEqual({
      error: "a is a directory; use search with a glob.",
    });
    expect(home).toMatch(/^\/home\//);
  });

  test("reads a part by offset and limit, and the start of a large file", async () => {
    const { name } = await user();
    await ssh.exec(host, name, "seq 1 10 > ten && seq 1 600000 > big", { timeoutMs: 10_000 });
    expect(await read(name, "ten", 4, 2)).toMatchObject({
      content: "4\t4\n5\t5",
      first_line: 4,
      total_lines: 10,
      truncated: true,
    });
    expect(await read(name, "ten", 11)).toEqual({ past: 10, path: expect.stringMatching(/ten$/) });
    const big = (await read(name, "big")) as { content: string; truncated: boolean };
    expect(big).toMatchObject({ total_lines: 600000, truncated: true });
    expect(big.content.split("\n")).toHaveLength(2000);
  });

  test("a binary file, a missing one, and another user's home are refused", async () => {
    const { name } = await user();
    const other = await user();
    await ssh.exec(host, name, "head -c 100 /dev/zero > zeros", { timeoutMs: 10_000 });
    expect(await read(name, "zeros")).toEqual({ binary: expect.stringMatching(/zeros$/) });
    expect(await read(name, "nothing")).toEqual({ error: "No file at nothing." });
    await write(other.name, "secret", "x");
    expect(await read(name, `${other.home}/secret`)).toEqual({
      error: `Permission denied: ${other.home}/secret.`,
    });
    expect(await write(name, `${other.home}/planted`, "x")).toMatchObject({
      error: expect.stringMatching(/Permission denied/),
    });
  });

  test("paths that look like options or hold spaces work", async () => {
    const { name, home } = await user();
    expect(await write(name, "-n", "dash\n")).toEqual({ path: `${home}/-n`, created: true });
    expect(await write(name, "my dir/a file", "spaced\n")).toMatchObject({ created: true });
    expect(await read(name, "-n")).toMatchObject({ content: "1\tdash" });
    expect(await read(name, "my dir/a file")).toMatchObject({ content: "1\tspaced" });
  });

  test("a profile that prints does not reach what is read", async () => {
    const { name } = await user();
    await ssh.exec(
      host,
      name,
      "echo 'echo noisy' >> ~/.bashrc; echo 'echo noisy' >> ~/.profile; echo quiet > f",
      { timeoutMs: 10_000 },
    );
    expect(await read(name, "f")).toMatchObject({ content: "1\tquiet" });
  });

  test("searches by pattern with and without a glob, and lists files by glob", async () => {
    const { name, home } = await user();
    await write(name, "src/a.ts", "const Alpha = 1;\nconst beta = 2;\n");
    await write(name, "src/b.md", "alpha in prose\n");
    await write(name, ".git/config", "alpha hidden\n");
    expect(await search(name, { pattern: "alpha", caseInsensitive: true, limit: 10 })).toEqual({
      exitCode: 0,
      stderr: "",
      items: expect.arrayContaining([
        `${home}/src/a.ts:1:const Alpha = 1;`,
        `${home}/src/b.md:1:alpha in prose`,
      ]),
      truncated: false,
    });
    expect(
      (await search(name, { pattern: "alpha", glob: "*.md", path: "src", limit: 10 })).items,
    ).toEqual(["./src/b.md:1:alpha in prose"]);
    expect((await search(name, { pattern: "const", limit: 1 })).truncated).toBe(true);
    expect(await search(name, { pattern: "nowhere", limit: 10 })).toMatchObject({
      exitCode: 1,
      items: [],
    });
    const bad = await search(name, { pattern: "(", limit: 10 });
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toMatch(/\(/);
    expect((await search(name, { glob: "*.ts", limit: 10 })).items).toEqual([`${home}/src/a.ts`]);
  });

  test("a search still finds what it can read beside a file it cannot", async () => {
    const { name, home } = await user();
    await write(name, "d/open.txt", "needle\n");
    await write(name, "d/shut.txt", "needle\n");
    await ssh.exec(host, name, "chmod 000 d/shut.txt", { timeoutMs: 10_000 });
    const found = await search(name, { pattern: "needle", path: "d", limit: 10 });
    expect(found.exitCode).toBe(2);
    expect(found.items).toEqual(["./d/open.txt:1:needle"]);
    expect(home).toMatch(/^\/home\//);
  });

  test("a write goes through a symlink, and leaves a file it may not write alone", async () => {
    const { name, home } = await user();
    await write(name, "real/target.txt", "before\n");
    await ssh.exec(host, name, "ln -s real/target.txt link && ln -s real/new.txt dangling", {
      timeoutMs: 10_000,
    });
    expect(await write(name, "link", "after\n")).toEqual({
      path: `${home}/real/target.txt`,
      created: false,
    });
    expect(await write(name, "dangling", "new\n")).toEqual({
      path: `${home}/real/new.txt`,
      created: true,
    });
    await write(name, "locked", "kept\n");
    await ssh.exec(host, name, "chmod 444 locked", { timeoutMs: 10_000 });
    expect(await write(name, "locked", "changed\n")).toEqual({
      error: "Permission denied: locked.",
    });
    const seen = await ssh.exec(
      host,
      name,
      "test -L link && test -L dangling && cat real/target.txt real/new.txt locked",
      { timeoutMs: 10_000 },
    );
    expect(seen.output).toBe("after\nnew\nkept\n");
  });

  test("a new file follows the umask, and a failed write leaves the file as it was", async () => {
    const { name } = await user();
    await write(name, "fresh", "x\n");
    await write(name, "kept", "before\n");
    await ssh.exec(host, name, "chmod 555 .", { timeoutMs: 10_000 });
    expect(await write(name, "kept", "after\n")).toMatchObject({
      error: expect.stringMatching(/Permission denied/),
    });
    await ssh.exec(host, name, "chmod 700 .", { timeoutMs: 10_000 });
    const seen = await ssh.exec(host, name, "stat -c %a fresh && cat kept && ls -A", {
      timeoutMs: 10_000,
    });
    expect(seen.output).toMatch(/^6[0-7][0-7]\nbefore\n/);
    expect(seen.output).not.toMatch(/\.write\./);
  });
});
