// How the server works on a machine an org or a space added: checking it can log in and write
// its workspace folder, making a thread's workspace folder and deleting it with what it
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

// What a failed check was about, when known: the machine did not answer, it refused the login,
// or the login user cannot make or write the workspace folder.
export type CheckFailure = "unreachable" | "refused" | "folder";

export type CheckResult =
  | { ok: true; hostKey: string }
  | {
      ok: false;
      error: string;
      hostKey?: string;
      failure?: CheckFailure;
      // The host key it answered with in place of the pinned one.
      presentedKey?: string;
    };

export interface EnvironmentAdapter {
  // Logs in with the target's key, pinning the host key it answers with when none is pinned yet.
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

// A machine the adapter could not work on, with a short reason to show and what it was about.
export class HostError extends Error {
  readonly failure?: CheckFailure;

  constructor(message: string, options?: ErrorOptions & { failure?: CheckFailure }) {
    super(message, options);
    if (options?.failure) this.failure = options.failure;
  }
}

// A machine that answered with a host key other than the one pinned for it: the one it presented.
export class HostKeyChanged extends HostError {
  readonly presented: string;

  constructor(presented: string, options?: ErrorOptions) {
    super("The host key changed", options);
    this.presented = presented;
  }
}
