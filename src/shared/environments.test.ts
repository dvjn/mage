import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { authorizeCommand } from "./environments.ts";

// Shells a person may paste the command into, those found here.
const shells = ["sh", "bash", "fish"].filter((shell) => {
  try {
    execFileSync(shell, ["-c", "true"]);
    return true;
  } catch {
    return false;
  }
});

describe("the command that authorizes a host's key", () => {
  it.each(shells)(
    "in %s, makes ~/.ssh private, adds the key once, and keeps a quote in it whole",
    (shell) => {
      const home = mkdtempSync(path.join(tmpdir(), "authorize-"));
      const key = "ssh-ed25519 AAAAC3Nza it's mage";
      const run = () =>
        execFileSync(shell, ["-c", authorizeCommand(key)], { env: { ...process.env, HOME: home } });
      run();
      run();
      const ssh = path.join(home, ".ssh");
      expect(readFileSync(path.join(ssh, "authorized_keys"), "utf8")).toBe(`${key}\n`);
      expect(statSync(ssh).mode & 0o777).toBe(0o700);
      expect(statSync(path.join(ssh, "authorized_keys")).mode & 0o777).toBe(0o600);
      expect(authorizeCommand(key)).not.toContain("\n");
    },
  );
});
