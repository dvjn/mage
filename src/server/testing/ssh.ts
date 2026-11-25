// The local sshd's fixed login key, where the tests reach it, and an adapter that deletes the
// workspaces the tests made there. The key is a test fixture: the container authorizes it for its
// users, and it opens nothing else.

import type { HostTarget } from "@/server/environments/adapter.ts";
import { createSshAdapter } from "@/server/environments/ssh.ts";

export const TEST_SSH_PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHYpXANE2FER5LizpEI0awBrvVGhuFmeQKhP3SnKEyPl mage-test";

export const TEST_SSH_PRIVATE_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtz
c2gtZWQyNTUxOQAAACB2KVwDRNhREeS4s6RCNGsAa71RobhZnkCoT90pyhMj5QAA
AJDGkpZ2xpKWdgAAAAtzc2gtZWQyNTUxOQAAACB2KVwDRNhREeS4s6RCNGsAa71R
obhZnkCoT90pyhMj5QAAAEAW7o9OkGbop8y8FC+MFBkDhjnRZW7h/cLUWqEzV/Ix
U3YpXANE2FER5LizpEI0awBrvVGhuFmeQKhP3SnKEyPlAAAACW1hZ2UtdGVzdAEC
AwQ=
-----END OPENSSH PRIVATE KEY-----
`;

// The local sshd's user that authorizes no key and logs in with this fixed test password.
export const TEST_SSH_PASSWORD_LOGIN = "keyless";
export const TEST_SSH_PASSWORD = "mage-test-password";

// The host the tests use, from TEST_SSH_URL (ssh://user@host:port), logging in as `login` when
// given, else as the URL's user.
export function testHost(login?: string) {
  const url = new URL(process.env.TEST_SSH_URL ?? "ssh://admin@localhost:4822");
  return {
    address: url.hostname,
    port: Number(url.port || 22),
    login: login ?? decodeURIComponent(url.username),
    privateKey: TEST_SSH_PRIVATE_KEY,
    hostKey: null as string | null,
  };
}

// The SSH adapter for tests on the local sshd, keeping the workspaces it makes and where, so a
// test file can delete them when done.
export function testSshAdapter() {
  const adapter = createSshAdapter();
  const made = new Map<string, HostTarget>();
  const ensureWorkspace = adapter.ensureWorkspace.bind(adapter);
  adapter.ensureWorkspace = async (target, id) => {
    made.set(id, target);
    return ensureWorkspace(target, id);
  };
  return Object.assign(adapter, {
    async removeMade() {
      for (const [id, target] of made) await adapter.destroyWorkspace(target, id);
      made.clear();
    },
  });
}
