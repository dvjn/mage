// The adapter for machines reached over SSH: key login as the host's user, its host key pinned,
// and every command for a workspace run as that user in the workspace's folder. A connection is
// made per call. Installing the key logs in once with the user's password instead, offered only
// once the host key is known to be the pinned one.

import { StringDecoder } from "node:string_decoder";

import ssh2, { type Client } from "ssh2";

// A CommonJS module: its parts are read off its default export.
const { Client: SshClient, utils } = ssh2;

import type { EnvironmentAdapter, ExecResult, HostTarget } from "./adapter.ts";
import { HostError, HostKeyChanged } from "./adapter.ts";
import {
  CHECK_COMMAND,
  DESTROY_SCRIPT,
  FOLDER_SCRIPT,
  INSTALL_KEY_SCRIPT,
  OPEN_SCRIPT,
  OUTPUT_LIMIT,
  RUN_SCRIPT,
  STOP_SCRIPT,
  TIMED_OUT,
  commandArgs,
  destroyArgs,
  hostCommand,
  openArgs,
  outputBuffer,
  scriptArgs,
  workspaceName,
} from "./command.ts";

const READY_TIMEOUT_MS = 10_000;
// How long past the command's own timeout the server waits before giving up on the host.
const GRACE_MS = 15_000;
// How long ending a workspace's processes is waited for.
const KILL_WAIT_MS = 5_000;

// A new keypair for a host: the private key in OpenSSH form, the public key as one line.
export function generateKeypair(comment = "mage"): { privateKey: string; publicKey: string } {
  const pair = utils.generateKeyPairSync("ed25519", { comment });
  return { privateKey: pair.private, publicKey: pair.public };
}

// `<type> <base64>` of a host key as the server sent it; its type is the blob's first string.
function hostKeyText(key: Buffer): string {
  const length = key.readUInt32BE(0);
  return `${key.subarray(4, 4 + length).toString()} ${key.toString("base64")}`;
}

interface Connection {
  client: Client;
  hostKey: string;
}

// Logs in with the target's key, or with the password when given, sent for password and
// keyboard-interactive login alike.
function connect(target: HostTarget, password?: string): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const client = new SshClient();
    let seen: string | null = null;
    let changed = false;
    client
      .on("ready", () => resolve({ client, hostKey: seen! }))
      .on("error", (error: Error & { level?: string; code?: string }) => {
        client.end();
        reject(
          changed
            ? new HostKeyChanged({ cause: error })
            : new HostError(reason(error, password !== undefined), { cause: error }),
        );
      });
    if (password !== undefined) {
      client.on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) =>
        finish(prompts.map(() => password)),
      );
    }
    try {
      client.connect({
        host: target.address,
        port: target.port,
        username: target.login,
        ...(password === undefined
          ? { privateKey: target.privateKey }
          : { password, tryKeyboard: true }),
        readyTimeout: READY_TIMEOUT_MS,
        hostVerifier: (key: Buffer) => {
          seen = hostKeyText(key);
          changed = target.hostKey !== null && target.hostKey !== seen;
          return !changed;
        },
      });
    } catch (error) {
      reject(new HostError("The key could not be read", { cause: error }));
    }
  });
}

function reason(error: Error & { level?: string; code?: string }, withPassword: boolean): string {
  if (error.level === "client-authentication") {
    return withPassword ? "The host refused the password" : "The host refused the key";
  }
  if (error.level === "client-timeout") return "The host did not answer";
  // A name with several addresses fails with every attempt's error and no message of its own.
  return `The host is unreachable: ${error.message || error.code || "no answer"}`;
}

interface Run {
  timeoutMs: number;
  signal?: AbortSignal;
  onOutput?(text: string): void;
  // Written to the command before its input ends.
  stdin?: Buffer;
  // Bytes of stdout kept; what comes after is read and dropped.
  maxStdout?: number;
}

// Runs a command on its own channel and waits for it to end, at most so long; what it prints and
// whether it worked are not wanted.
function quietly(client: Client, command: string, waitMs = KILL_WAIT_MS): Promise<void> {
  return new Promise((resolve) => {
    const done = setTimeout(resolve, waitMs);
    client.exec(command, (error, stream) => {
      if (error) {
        clearTimeout(done);
        return resolve();
      }
      stream.on("close", () => {
        clearTimeout(done);
        resolve();
      });
      stream.resume();
      stream.stderr.resume();
    });
  });
}

interface Ran extends ExecResult {
  stdout: Buffer;
  // Stdout went past its limit.
  over: boolean;
  stderr: string;
}

// How much of stderr is kept apart from the merged output.
const STDERR_LIMIT = 4 * 1024;

// Runs one command on an open connection, stdout and stderr merged as they arrive. Its stdout is
// kept apart too, as bytes up to a limit, for the server's own commands that print what they
// found, and the start of its stderr, for why they failed.
function run(client: Client, command: string, opts: Run): Promise<Ran> {
  const maxStdout = opts.maxStdout ?? OUTPUT_LIMIT;
  const stopped = {
    exitCode: null,
    output: "",
    cut: false,
    timedOut: false,
    stdout: Buffer.alloc(0),
    over: false,
    stderr: "",
  };
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return resolve(stopped);
    client.exec(command, (error, stream) => {
      if (error) {
        reject(new HostError(`The host refused the command: ${error.message}`, { cause: error }));
        return;
      }
      const buffer = outputBuffer();
      const stdout: Buffer[] = [];
      let kept = 0;
      let over = false;
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const merge = (text: string) => {
        if (!text) return;
        buffer.push(text);
        opts.onOutput?.(text);
      };
      const outText = new StringDecoder("utf8");
      const errText = new StringDecoder("utf8");
      stream.on("data", (chunk: Buffer) => {
        const room = maxStdout - kept;
        if (chunk.length > room) over = true;
        if (room > 0) {
          const part = chunk.subarray(0, room);
          stdout.push(part);
          kept += part.length;
        }
        merge(outText.write(chunk));
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        const text = errText.write(chunk);
        if (stderr.length < STDERR_LIMIT) stderr += text.slice(0, STDERR_LIMIT - stderr.length);
        merge(text);
      });
      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        opts.signal?.removeEventListener("abort", stop);
        resolve({
          exitCode,
          ...buffer.result(),
          timedOut: timedOut || exitCode === TIMED_OUT,
          stdout: Buffer.concat(stdout),
          over,
          stderr,
        });
      };
      // Closes the channel; what it left running is the caller's to end.
      function stop() {
        finish(null);
        stream.close();
      }
      const guard = setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs + GRACE_MS);
      stream.on("close", (code: number | null | undefined) => finish(code ?? null));
      // Nothing more is written, so a command that reads its input ends rather than waits.
      stream.end(opts.stdin);
      // Stopped while the channel opened.
      if (opts.signal?.aborted) return stop();
      opts.signal?.addEventListener("abort", stop, { once: true });
    });
  });
}

// Runs a workspace's call; one cut off before it ended, as by being stopped, has what it left
// running ended, which the call ends itself when it runs to its end.
async function ran(client: Client, id: string, command: string, opts: Run): Promise<Ran> {
  const result = await run(client, command, opts);
  if (result.exitCode === null) {
    await quietly(client, hostCommand(STOP_SCRIPT, [workspaceName(id)]));
  }
  return result;
}

async function withConnection<T>(
  target: HostTarget,
  work: (c: Connection) => Promise<T>,
  password?: string,
) {
  const connection = await connect(target, password);
  try {
    return await work(connection);
  } finally {
    connection.client.end();
  }
}

export function createSshAdapter(): EnvironmentAdapter {
  return {
    // Refusing the host key ends the handshake once it is read, before any login is tried.
    reach(address, port) {
      return new Promise((resolve) => {
        const client = new SshClient();
        let seen: string | null = null;
        client.on("error", (error: Error & { level?: string; code?: string }) => {
          client.end();
          resolve(seen ? { ok: true, hostKey: seen } : { ok: false, error: reason(error, false) });
        });
        try {
          client.connect({
            host: address,
            port,
            username: "mage",
            readyTimeout: READY_TIMEOUT_MS,
            hostVerifier: (key: Buffer) => {
              seen = hostKeyText(key);
              return false;
            },
          });
        } catch (error) {
          resolve({ ok: false, error: `The host is unreachable: ${(error as Error).message}` });
        }
      });
    },

    async check(target) {
      let hostKey: string | undefined;
      try {
        return await withConnection(target, async (connection) => {
          hostKey = connection.hostKey;
          const ran = await run(connection.client, CHECK_COMMAND, { timeoutMs: 10_000 });
          const missing = ran.stdout.toString().trim().split(" ").filter(Boolean);
          if (missing.length > 0) {
            return { ok: false, error: `The host has no ${missing.join(", ")}`, hostKey };
          }
          if (ran.exitCode !== 0) {
            return { ok: false, error: "The host could not run a command", hostKey };
          }
          const folder = await run(
            connection.client,
            hostCommand(FOLDER_SCRIPT, [target.workspaceFolder]),
            { timeoutMs: 10_000 },
          );
          if (folder.exitCode !== 0) {
            return {
              ok: false,
              error: `${target.login} cannot create or write ${target.workspaceFolder}`,
              hostKey,
            };
          }
          return { ok: true, hostKey: connection.hostKey };
        });
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        return { ok: false, error: error.message, ...(hostKey ? { hostKey } : {}) };
      }
    },

    async installKey(target, publicKey, password) {
      let hostKey: string | undefined;
      try {
        return await withConnection(
          target,
          async (connection) => {
            hostKey = connection.hostKey;
            const added = await run(connection.client, hostCommand(INSTALL_KEY_SCRIPT), {
              stdin: Buffer.from(`${publicKey}\n`),
              timeoutMs: 10_000,
            });
            if (added.exitCode !== 0) {
              return { ok: false, error: "The key could not be installed", hostKey };
            }
            return { ok: true, hostKey: connection.hostKey };
          },
          password,
        );
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        return { ok: false, error: error.message, ...(hostKey ? { hostKey } : {}) };
      }
    },

    async ensureWorkspace(target, workspace) {
      return withConnection(target, async ({ client }) => {
        const made = await run(client, hostCommand(OPEN_SCRIPT, openArgs(workspace)), {
          timeoutMs: 30_000,
        });
        const path = made.stdout.toString();
        if (made.exitCode !== 0 || !path.startsWith("/")) {
          throw new HostError(`The workspace could not be made: ${made.output.trim()}`);
        }
        return { path };
      });
    },

    async destroyWorkspace(target, workspace) {
      const command = hostCommand(DESTROY_SCRIPT, destroyArgs(workspace));
      await withConnection(target, async ({ client }) => {
        const removed = await run(client, command, { timeoutMs: 30_000 });
        if (removed.exitCode !== 0) {
          throw new HostError(`The workspace could not be deleted: ${removed.output.trim()}`);
        }
      });
    },

    async exec(target, workspace, command, opts) {
      return withConnection(target, async ({ client }) => {
        const { exitCode, output, cut, timedOut } = await ran(
          client,
          workspace.id,
          hostCommand(RUN_SCRIPT, commandArgs(workspace, command, opts.timeoutMs / 1000)),
          opts,
        );
        return { exitCode, output, cut, timedOut };
      });
    },

    async script(target, workspace, script, opts) {
      return withConnection(target, async ({ client }) => {
        const { exitCode, stdout, stderr, over, timedOut } = await ran(
          client,
          workspace.id,
          hostCommand(
            RUN_SCRIPT,
            scriptArgs(workspace, script, opts.args ?? [], opts.timeoutMs / 1000),
          ),
          opts,
        );
        return { exitCode, stdout, stderr, over, timedOut };
      });
    },
  };
}
