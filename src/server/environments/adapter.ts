// How the server works on a machine an org or a space added: checking it can log in, making a
// thread's Unix user, and running a command as that user. One adapter per kind of machine.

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
  // Idempotent: makes the user and its private home when missing.
  ensureUser(target: HostTarget, username: string): Promise<{ home: string }>;
  exec(
    target: HostTarget,
    as: string,
    command: string,
    opts: { timeoutMs: number; signal?: AbortSignal; onOutput?(text: string): void },
  ): Promise<ExecResult>;
}

// A machine the adapter could not work on, with a short reason to show.
export class HostError extends Error {}
