// The local sshd's fixed login key and where the tests reach it. The key is a test fixture: the
// container authorizes it for its users, and it opens nothing else.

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
