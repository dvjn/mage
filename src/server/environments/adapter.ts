// How the server works on a machine an org or a space added: reaching it, checking it can log
// in and run what the tools need, making a thread's workspace folder and deleting it with what it
// runs, and running a command or one of the server's own scripts there, as the login user. One
// adapter per kind of machine.

export interface HostTarget {
  address: string;
  port: number;
  login: string;
  // OpenSSH private key text.
  privateKey: string;
  // `<type> <base64>`; null until the first connection pins it.
  hostKey: string | null;
  // Where new workspaces are made, which a check makes sure the login user can write.
  workspaceFolder: string;
}

// A thread's workspace on a host: its id marks what it runs, and its folder is where it works.
export interface WorkspaceAt {
  id: string;
  path: string;
}

// A workspace being deleted: its folder as kept, null for one never kept.
export interface WorkspaceGone {
  id: string;
  path: string | null;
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

// The host key a machine answered with, before any login.
export type ReachResult = { ok: true; hostKey: string } | { ok: false; error: string };

export interface EnvironmentAdapter {
  // Reaches the machine and reads its host key without logging in.
  reach(address: string, port: number): Promise<ReachResult>;
  check(target: HostTarget): Promise<CheckResult>;
  // Logs in once with the login user's password and adds the public key to what it authorizes
  // when not there already. The password is used for that login alone.
  installKey(target: HostTarget, publicKey: string, password: string): Promise<CheckResult>;
  // Idempotent: makes the workspace's private folder at its path when missing, and answers that
  // path made absolute.
  ensureWorkspace(target: HostTarget, workspace: WorkspaceAt): Promise<{ path: string }>;
  exec(
    target: HostTarget,
    workspace: WorkspaceAt,
    command: string,
    opts: { timeoutMs: number; signal?: AbortSignal; onOutput?(text: string): void },
  ): Promise<ExecResult>;
  // Idempotent: ends what the workspace runs, then deletes its folder. One whose folder is not
  // there is done.
  destroyWorkspace(target: HostTarget, workspace: WorkspaceGone): Promise<void>;
  // The server's own fixed script in the workspace's folder: no login shell, its arguments passed
  // as words, stdout kept apart from stderr up to a limit.
  script(
    target: HostTarget,
    workspace: WorkspaceAt,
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

// A machine that answered with a host key other than the one pinned for it.
export class HostKeyChanged extends HostError {
  constructor(options?: ErrorOptions) {
    super("The host key changed", options);
  }
}
