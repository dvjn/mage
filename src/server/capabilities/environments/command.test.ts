import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vite-plus/test";

import {
  DESTROY_SCRIPT,
  FOLDER_SCRIPT,
  INSTALL_KEY_SCRIPT,
  OPEN_SCRIPT,
  RUN_SCRIPT,
  TIMED_OUT,
  WORKSPACE_MARK,
  commandArgs,
  destroyArgs,
  hostCommand,
  openArgs,
  outputBuffer,
  scriptArgs,
  shellQuote,
  workspacePath,
} from "./command.ts";

function throughShell(word: string): string {
  return execFileSync("sh", ["-c", `printf '%s' ${word}`]).toString();
}

// Login shells found here, as a host's user may have any of them.
const loginShells = ["sh", "bash", "fish"].filter(
  (shell) => spawnSync(shell, ["-c", "true"]).status === 0,
);

// Each test's own empty home, removed after it.
const homes: string[] = [];
function newHome() {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const home of homes.splice(0)) {
    spawnSync("chmod", ["-R", "u+rwx", home]);
    rmSync(home, { recursive: true, force: true });
  }
});

// A host command run as the login shell would, with the home given.
function onHost(command: string, home: string, opts: { shell?: string; input?: string } = {}) {
  const ran = spawnSync(opts.shell ?? "sh", ["-c", command], {
    env: { PATH: process.env.PATH, HOME: home },
    input: opts.input ?? "",
    timeout: 30_000,
  });
  return { code: ran.status, stdout: ran.stdout.toString(), stderr: ran.stderr.toString() };
}

describe("shell quoting", () => {
  test.each([
    ["plain"],
    ["it's"],
    ["'''"],
    ["a\nb"],
    ["$HOME `id` $(id)"],
    ['"double" \\ back'],
    [""],
  ])("%j reaches the shell unchanged", (text) => {
    expect(throughShell(shellQuote(text))).toBe(text);
  });
});

describe("host commands", () => {
  const args = ["it's", "a b", "$HOME `id`", "line\nbreak", "back\\slash \\\\", "-n", "--", ""];

  test.each(loginShells)("reach sh whole from a %s login shell, arguments as words", (shell) => {
    const script = `printf '%s\\n' 'a\\\\b' "it's"\nprintf '%s\\0' "$@"`;
    const out = onHost(hostCommand(script, args), newHome(), { shell }).stdout;
    const [first, second, ...rest] = out.split("\n");
    expect([first, second]).toEqual(["a\\\\b", "it's"]);
    expect(rest.join("\n").split("\0").slice(0, -1)).toEqual(args);
  });

  test("are one line of plain words to the login shell", () => {
    expect(hostCommand("echo 'hi'\nexit 3", ["x y"])).toMatch(
      /^sh -c 'eval "\$\(printf %s [A-Za-z0-9+/=]+ \| base64 -d\)"'$/,
    );
  });
});

describe("a workspace's folder", () => {
  const ID = "01KAZ8Y5T3X9V2QH7M4N6P8R0S";
  const opening = (folder: string, id = ID) => ({ id, path: workspacePath(folder, id) });

  test("is made private under the home, once, and its path printed", () => {
    const home = newHome();
    const open = () =>
      onHost(hostCommand(OPEN_SCRIPT, openArgs(opening("~/agent-workspaces"))), home);
    const made = open();
    expect(made).toMatchObject({
      code: 0,
      stdout: `${home}/agent-workspaces/01kaz8y5t3x9v2qh7m4n6p8r0s`,
    });
    expect(statSync(made.stdout).mode & 0o777).toBe(0o700);
    expect(statSync(`${home}/agent-workspaces`).mode & 0o777).toBe(0o700);
    expect(open()).toEqual(made);
  });

  test("is made at an absolute folder as given", () => {
    const home = newHome();
    const folder = join(newHome(), "srv", "agents");
    const made = onHost(hostCommand(OPEN_SCRIPT, openArgs(opening(folder))), home);
    expect(made).toMatchObject({ code: 0, stdout: `${folder}/01kaz8y5t3x9v2qh7m4n6p8r0s` });
    expect(statSync(made.stdout).mode & 0o777).toBe(0o700);
  });

  test("is not made at a path that is not absolute or does not end in its name", () => {
    const home = newHome();
    for (const path of ["agents/ws1", "~root/ws1", `${home}/agents/other`]) {
      const made = onHost(hostCommand(OPEN_SCRIPT, openArgs({ id: "ws1", path })), home);
      expect(made.code, path).not.toBe(0);
    }
    expect(spawnSync("ls", ["-A", home]).stdout.toString()).toBe("");
  });

  test("is named by an id that can be nothing else", () => {
    expect(() => openArgs({ id: "../x", path: "/x" })).toThrow(/not a workspace id/);
    expect(() => destroyArgs({ id: "", path: null })).toThrow(/not a workspace id/);
    expect(() => workspacePath("/srv", "a/b")).toThrow(/not a workspace id/);
    expect(() => commandArgs({ id: "a b", path: "/x" }, "true", 1)).toThrow();
  });
});

describe("checking a workspace folder", () => {
  const check = (folder: string, home: string) =>
    onHost(hostCommand(FOLDER_SCRIPT, [folder]), home).code;

  test("makes it private and leaves nothing in it", () => {
    const home = newHome();
    expect(check("~/work/agents", home)).toBe(0);
    expect(statSync(`${home}/work/agents`).mode & 0o777).toBe(0o700);
    expect(spawnSync("ls", ["-A", `${home}/work/agents`]).stdout.toString()).toBe("");
  });

  test("fails with 3 where the user cannot make it or write in it", () => {
    const home = newHome();
    mkdirSync(join(home, "locked"));
    chmodSync(join(home, "locked"), 0o500);
    const unwritable = process.getuid?.() === 0 ? [] : ["~/locked/agents", "~/locked"];
    for (const folder of [...unwritable, "agents", "~root/agents"]) {
      expect(check(folder, home), folder).toBe(3);
    }
  });
});

describe("running in a workspace", () => {
  // Ids of this run's own: what runs is found by its mark across the machine, where another run of
  // these tests may be under way.
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const own = (name: string) => `${name}${run}`;

  // A workspace's folder in a new home.
  function workspace(id = own("ws1")) {
    const home = newHome();
    const path = join(home, "agent-workspaces", id);
    mkdirSync(path, { recursive: true });
    return { home, at: { id, path } };
  }

  // Whether any process is marked as the workspace's.
  function marked(id: string) {
    const found = spawnSync("sh", [
      "-c",
      `grep -lzxF -- "${WORKSPACE_MARK}=${id}" /proc/[0-9]*/environ 2>/dev/null`,
    ]);
    return found.stdout.toString().trim() !== "";
  }

  test("starts in the folder, marked as the workspace's, under a login shell", () => {
    const { home, at } = workspace();
    const ran = onHost(
      hostCommand(
        RUN_SCRIPT,
        commandArgs(at, `pwd; echo "$${WORKSPACE_MARK}"; shopt -q login_shell && echo login`, 5),
      ),
      home,
    );
    expect(ran).toMatchObject({ code: 0, stdout: `${at.path}\n${at.id}\nlogin\n` });
  });

  test("passes a script's arguments as words, reading no profile", () => {
    const { home, at } = workspace();
    writeFileSync(join(home, ".bash_profile"), "echo profile");
    const args = ["it's", "a b", "", "-n"];
    const ran = onHost(
      hostCommand(RUN_SCRIPT, scriptArgs(at, `printf '%s\\0' "$PWD" "$@"`, args, 5)),
      home,
    );
    expect(ran.stdout.split("\0").slice(0, -1)).toEqual([at.path, ...args]);
  });

  test("ends when the command does, though a background job holds its output", () => {
    const { home, at } = workspace();
    const started = Date.now();
    const ran = onHost(hostCommand(RUN_SCRIPT, commandArgs(at, "sleep 30 & echo done", 20)), home);
    expect(ran).toMatchObject({ code: 0, stdout: "done\n" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(marked(own("ws1"))).toBe(false);
  });

  test("leaves nothing running that it started, a new session's included", () => {
    const { home, at } = workspace(own("ws2"));
    onHost(
      hostCommand(RUN_SCRIPT, commandArgs(at, "setsid sleep 30 >/dev/null 2>&1 < /dev/null &", 20)),
      home,
    );
    expect(marked(own("ws2"))).toBe(false);
  });

  test("is stopped at its timeout", () => {
    const { home, at } = workspace(own("ws3"));
    const ran = onHost(hostCommand(RUN_SCRIPT, commandArgs(at, "sleep 30", 1)), home);
    expect(ran.code).toBe(TIMED_OUT);
  });

  test("says so when the folder is gone", () => {
    const { home, at } = workspace(own("ws4"));
    rmSync(at.path, { recursive: true });
    const ran = onHost(hostCommand(RUN_SCRIPT, commandArgs(at, "echo ran", 5)), home);
    expect(ran.code).toBe(1);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toMatch(/folder is gone/);
  });

  test("deleting it ends what it runs and removes its folder, read-only parts too", () => {
    const { home, at } = workspace(own("ws5"));
    mkdirSync(join(at.path, "locked"));
    writeFileSync(join(at.path, "locked", "file"), "x");
    chmodSync(join(at.path, "locked"), 0o500);
    const left = spawnSync(
      "sh",
      [
        "-c",
        `${WORKSPACE_MARK}=${own("ws5")} setsid sleep 30 >/dev/null 2>&1 < /dev/null & echo $!`,
      ],
      { env: { PATH: process.env.PATH } },
    );
    expect(left.status).toBe(0);
    expect(marked(own("ws5"))).toBe(true);
    const destroy = () => onHost(hostCommand(DESTROY_SCRIPT, destroyArgs(at)), home);
    expect(destroy().code).toBe(0);
    expect(marked(own("ws5"))).toBe(false);
    expect(existsSync(at.path)).toBe(false);
    expect(destroy().code).toBe(0);
  });

  test("ends nothing of another workspace's", () => {
    const { home, at } = workspace(own("ws6"));
    spawnSync(
      "sh",
      ["-c", `${WORKSPACE_MARK}=${own("ws7")} sleep 30 >/dev/null 2>&1 < /dev/null &`],
      {
        env: { PATH: process.env.PATH },
      },
    );
    onHost(hostCommand(RUN_SCRIPT, commandArgs(at, "true", 5)), home);
    onHost(hostCommand(DESTROY_SCRIPT, destroyArgs(at)), home);
    expect(marked(own("ws7"))).toBe(true);
    onHost(hostCommand(DESTROY_SCRIPT, destroyArgs({ id: own("ws7"), path: null })), home);
    expect(marked(own("ws7"))).toBe(false);
  });
});

describe("installing a key", () => {
  const KEY = "ssh-ed25519 AAAAnew mage";

  // The key installed in the home as the host would get it.
  function install(home: string, key = KEY) {
    const ran = onHost(hostCommand(INSTALL_KEY_SCRIPT), home, { input: `${key}\n` });
    if (ran.code !== 0) throw new Error(`install failed: ${ran.code}`);
  }
  const at = (home: string) => join(home, ".ssh", "authorized_keys");
  const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

  test("makes a private directory and file holding the key", () => {
    const home = newHome();
    install(home);
    expect(mode(join(home, ".ssh"))).toBe("700");
    expect(mode(at(home))).toBe("600");
    expect(readFileSync(at(home), "utf8")).toBe(`${KEY}\n`);
  });

  test("adds it once, however often it runs", () => {
    const home = newHome();
    install(home);
    install(home);
    expect(readFileSync(at(home), "utf8")).toBe(`${KEY}\n`);
  });

  test("keeps the keys there, the new one on a line of its own", () => {
    const home = newHome();
    mkdirSync(join(home, ".ssh"));
    writeFileSync(at(home), "ssh-ed25519 AAAAone a\nssh-ed25519 AAAAtwo b");
    install(home);
    expect(readFileSync(at(home), "utf8")).toBe(
      `ssh-ed25519 AAAAone a\nssh-ed25519 AAAAtwo b\n${KEY}\n`,
    );
  });

  test("leaves the file alone when the key is there", () => {
    const home = newHome();
    mkdirSync(join(home, ".ssh"));
    const text = `ssh-ed25519 AAAAone a\n${KEY}\nssh-ed25519 AAAAtwo b`;
    writeFileSync(at(home), text);
    install(home);
    expect(readFileSync(at(home), "utf8")).toBe(text);
  });

  test("fails on no key", () => {
    const home = newHome();
    expect(() => install(home, "")).toThrow();
  });
});

describe("output", () => {
  test("is kept whole under the limit", () => {
    const buffer = outputBuffer(10);
    buffer.push("abc");
    buffer.push("def");
    expect(buffer.result()).toEqual({ output: "abcdef", cut: false });
  });

  test("keeps the start and the end over the limit", () => {
    const buffer = outputBuffer(10);
    for (const chunk of ["0123", "4567", "89ab", "cdef"]) buffer.push(chunk);
    expect(buffer.result()).toEqual({ output: "01234\n[output cut]\nbcdef", cut: true });
  });
});
