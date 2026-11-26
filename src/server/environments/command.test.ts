import { execFileSync } from "node:child_process";

import { describe, expect, test } from "vite-plus/test";

import {
  asUser,
  asUserScript,
  destroyUserScript,
  killUser,
  outputBuffer,
  shellQuote,
  usernameFor,
} from "./command.ts";

function throughShell(word: string): string {
  return execFileSync("sh", ["-c", `printf '%s' ${word}`]).toString();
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

describe("workspace user names", () => {
  test("are a valid Unix name that fits useradd", () => {
    const name = usernameFor("01KAZ8Y5T3X9V2QH7M4N6P8R0S");
    expect(name).toBe("ws-01kaz8y5t3x9v2qh7m4n6p8r0s");
    expect(name).toMatch(/^[a-z_][a-z0-9_-]*$/);
    expect(name.length).toBeLessThanOrEqual(32);
  });

  test("anything else is refused before it reaches a shell", () => {
    expect(() => asUser("root; id", "true", 1)).toThrow();
  });
});

describe("running as a user", () => {
  test("sudo runs the quoted command in the user's home under a timeout", () => {
    expect(asUser("ws-a", "echo 'hi'", 120)).toBe(
      "sudo -n -H -u ws-a -- timeout --signal=TERM --kill-after=5 120 " +
        `bash -c 'cd "$HOME" && exec bash -lc "$0"' 'echo '\\''hi'\\'''`,
    );
  });
});

describe("running a script as a user", () => {
  // The words the script is given, as bash would get them once sudo and timeout are past.
  function argsReaching(args: string[]): string[] {
    const command = asUserScript("ws-a", `printf '%s\\0' "$@"`, args, 30);
    const prefix = "sudo -n -H -u ws-a -- timeout --signal=TERM --kill-after=5 30 ";
    expect(command.startsWith(prefix)).toBe(true);
    const out = execFileSync("sh", ["-c", command.slice(prefix.length)]).toString();
    return out.split("\0").slice(0, -1);
  }

  test("passes each argument as one word, whatever it holds", () => {
    const args = ["it's", "a b", "$HOME `id`", "line\nbreak", "-n", "--", ""];
    expect(argsReaching(args)).toEqual(args);
  });

  test("reads no profile or rc file, and starts in the home", () => {
    expect(asUserScript("ws-a", "true", [], 1)).toContain(
      `bash --noprofile --norc -c 'cd "$HOME" || exit 1\ntrue' bash`,
    );
  });

  test("refuses a name that is not one", () => {
    expect(() => asUserScript("root; id", "true", [], 1)).toThrow();
  });
});

describe("deleting a user", () => {
  test("ends what it runs, clears its temp files, then deletes it and its home", () => {
    expect(destroyUserScript("ws-a").split("\n")).toEqual([
      "id -u ws-a >/dev/null 2>&1 || exit 0",
      "sudo -n pkill -KILL -u ws-a",
      "sudo -n find /tmp /var/tmp /dev/shm -xdev -user ws-a -delete 2>/dev/null",
      "sudo -n userdel --remove ws-a 2>/dev/null && exit 0",
      "sleep 1",
      "sudo -n pkill -KILL -u ws-a",
      "sudo -n userdel --remove ws-a || ! id -u ws-a >/dev/null 2>&1",
    ]);
  });

  test("is refused for any user that is not a workspace's", () => {
    expect(() => destroyUserScript("admin")).toThrow(/not a workspace user/);
    expect(() => killUser("admin")).toThrow(/not a workspace user/);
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
