// Stand-ins for hosts in tests: an adapter that answers as machines would, keypairs, and a new
// host's fields.

import {
  type EnvironmentAdapter,
  type ExecResult,
  HostError,
  type ScriptResult,
} from "@/server/environments/adapter.ts";

export const HOST_KEY = "ssh-ed25519 AAAAhost";

// A stand-in for the machines: `plain` has no sudo, port 1 answers nothing, Mage's key is refused
// until installed with `password` while `keyInstalled` is unset, users are not made while
// `failUsers` is set, users are not deleted while `down` is set, every command echoes what ran it
// once `commandsWait` lets it, and the server's scripts are answered by `onScript`, or end well
// having printed nothing.
export function fakeHosts() {
  const state = {
    hostKey: HOST_KEY,
    keyInstalled: true,
    password: "right-password",
    installs: [] as { login: string; publicKey: string }[],
    users: new Set<string>(),
    made: 0,
    failUsers: false,
    down: false,
    destroyed: 0,
    // Deletes asked for, and what they wait on before they answer.
    deleting: 0,
    deletesWait: null as Promise<void> | null,
    ran: [] as { as: string; command: string }[],
    // What commands wait on before they answer.
    commandsWait: null as Promise<void> | null,
    scripts: [] as { as: string; args: readonly string[]; stdin?: string }[],
    onScript: null as
      | ((
          as: string,
          script: string,
          args: readonly string[],
          stdin: Buffer | undefined,
        ) => Partial<ScriptResult>)
      | null,
  };
  const adapter: EnvironmentAdapter = {
    check(target) {
      if (target.port === 1)
        return Promise.resolve({ ok: false, error: "The host is unreachable" });
      if (target.hostKey && target.hostKey !== state.hostKey) {
        return Promise.resolve({ ok: false, error: "The host key changed" });
      }
      if (!state.keyInstalled) {
        return Promise.resolve({ ok: false, error: "The host refused the key" });
      }
      if (target.login === "plain") {
        return Promise.resolve({
          ok: false,
          error: "The user has no passwordless sudo",
          hostKey: state.hostKey,
        });
      }
      return Promise.resolve({ ok: true, hostKey: state.hostKey });
    },
    installKey(target, publicKey, password) {
      if (target.port === 1)
        return Promise.resolve({ ok: false, error: "The host is unreachable" });
      if (target.hostKey && target.hostKey !== state.hostKey) {
        return Promise.resolve({ ok: false, error: "The host key changed" });
      }
      if (password !== state.password) {
        return Promise.resolve({ ok: false, error: "The host refused the password" });
      }
      state.installs.push({ login: target.login, publicKey });
      state.keyInstalled = true;
      return Promise.resolve({ ok: true, hostKey: state.hostKey });
    },
    ensureUser(_target, username) {
      if (state.failUsers) return Promise.reject(new HostError("The user could not be made"));
      if (!state.users.has(username)) state.made += 1;
      state.users.add(username);
      return Promise.resolve({ home: `/home/${username}` });
    },
    async destroyUser(_target, username) {
      state.deleting += 1;
      await state.deletesWait;
      if (state.down) throw new HostError("The host did not answer");
      if (state.users.delete(username)) state.destroyed += 1;
    },
    async exec(_target, as, command, opts): Promise<ExecResult> {
      state.ran.push({ as, command });
      await state.commandsWait;
      opts.onOutput?.(`${as}\n`);
      return { exitCode: 3, output: `${as}\n`, cut: false, timedOut: false };
    },
    script(_target, as, script, opts) {
      const args = opts.args ?? [];
      state.scripts.push({ as, args, ...(opts.stdin && { stdin: opts.stdin.toString() }) });
      return Promise.resolve({
        exitCode: 0,
        stdout: Buffer.alloc(0),
        stderr: "",
        over: false,
        timedOut: false,
        ...state.onScript?.(as, script, args, opts.stdin),
      });
    },
  };
  return { adapter, state };
}

// Keypairs that say which they are.
let keys = 0;
export const keypairs = () => {
  keys += 1;
  return { privateKey: `private-key-${keys}`, publicKey: `ssh-ed25519 public-${keys}` };
};

// A new host's fields.
export const host = (name: string, login = "admin", port = 22) => ({
  name,
  description: `${name} box`,
  address: "box.internal",
  port,
  login,
});
