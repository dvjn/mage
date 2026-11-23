// How the server works on a machine an org or a space added: checking it can log in, making a
// thread's Unix user and deleting it, and running a command or one of the server's own scripts as
// that user. One adapter per kind of machine.

export interface HostTarget {
  address: string;
  port: number;
  login: string;
  // OpenSSH private key text.
  privateKey: string;
  // `<type> <base64>`; null until the first connection pins it.
  hostKey: string | null;
}

export interface ExecResult {
  // Null when the command ended without one: stopped, or the connection dropped.
  exitCode: number | null;
  output: string;
  // Part of the output was dropped from the middle.
  cut: boolean;
  timedOut: boolean;
}

export type CheckResult =
  | { ok: true; hostKey: string }
  | { ok: false; error: string; hostKey?: string };

export interface EnvironmentAdapter {
  check(target: HostTarget): Promise<CheckResult>;
  // Logs in once with the login user's password and adds the public key to what it authorizes
  // when not there already. The password is used for that login alone.
  installKey(target: HostTarget, publicKey: string, password: string): Promise<CheckResult>;
  // Idempotent: makes the user and its private home when missing.
  ensureUser(target: HostTarget, username: string): Promise<{ home: string }>;
  exec(
    target: HostTarget,
    as: string,
    command: string,
    opts: { timeoutMs: number; signal?: AbortSignal; onOutput?(text: string): void },
  ): Promise<ExecResult>;
  // Idempotent: ends what the user runs, removes what it left in shared temp directories, then
  // the user and its home. A user that is not there is done.
  destroyUser(target: HostTarget, username: string): Promise<void>;
  // The server's own fixed script as the user, in its home: no login shell, nothing ended around
  // it, its arguments passed as words, stdout kept apart from stderr up to a limit.
  script(
    target: HostTarget,
    as: string,
    script: string,
    opts: {
      args?: readonly string[];
      stdin?: Buffer;
      maxStdout: number;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<ScriptResult>;
}

export interface ScriptResult {
  exitCode: number | null;
  stdout: Buffer;
  // Its start, enough for a message.
  stderr: string;
  // Stdout went past the limit; what came after it was dropped.
  over: boolean;
  timedOut: boolean;
}

// A machine the adapter could not work on, with a short reason to show.
export class HostError extends Error {}
