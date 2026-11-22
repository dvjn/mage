// Stand-ins for hosts in tests: an adapter that answers as machines would, keypairs, and a new
// host's fields.

import {
  type EnvironmentAdapter,
  type ExecResult,
  HostError,
} from "@/server/environments/adapter.ts";

export const HOST_KEY = "ssh-ed25519 AAAAhost";

// A stand-in for the machines: `plain` has no sudo, port 1 answers nothing, users are not made
// while `failUsers` is set, and every command echoes what ran it.
export function fakeHosts() {
  const state = {
    hostKey: HOST_KEY,
    users: new Set<string>(),
    made: 0,
    failUsers: false,
    ran: [] as { as: string; command: string }[],
  };
  const adapter: EnvironmentAdapter = {
    check(target) {
      if (target.port === 1)
        return Promise.resolve({ ok: false, error: "The host is unreachable" });
      if (target.hostKey && target.hostKey !== state.hostKey) {
        return Promise.resolve({ ok: false, error: "The host key changed" });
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
    ensureUser(_target, username) {
      if (state.failUsers) return Promise.reject(new HostError("The user could not be made"));
      if (!state.users.has(username)) state.made += 1;
      state.users.add(username);
      return Promise.resolve({ home: `/home/${username}` });
    },
    exec(_target, as, command, opts): Promise<ExecResult> {
      state.ran.push({ as, command });
      opts.onOutput?.(`${as}\n`);
      return Promise.resolve({ exitCode: 3, output: `${as}\n`, cut: false, timedOut: false });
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
