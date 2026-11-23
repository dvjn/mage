// The adapter for machines reached over SSH: key login as the host's user, its host key pinned,
// and every command for a workspace run through sudo as the workspace's user. A connection is
// made per call. Installing the key logs in once with the user's password instead, offered only
// once the host key is known to be the pinned one.

import { StringDecoder } from "node:string_decoder";

import ssh2, { type Client } from "ssh2";

// A CommonJS module: its parts are read off its default export.
const { Client: SshClient, utils } = ssh2;

import type { EnvironmentAdapter, ExecResult, HostTarget } from "./adapter.ts";
import { HostError } from "./adapter.ts";
import {
  OUTPUT_LIMIT,
  TIMED_OUT,
  asUser,
  asUserScript,
  destroyUserScript,
  ensureUserScript,
  installKeyScript,
  killUser,
  outputBuffer,
} from "./command.ts";

const READY_TIMEOUT_MS = 10_000;
// How long past the command's own timeout the server waits before giving up on the host.
const GRACE_MS = 15_000;
// How long ending a user's processes is waited for.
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
        reject(new HostError(reason(error, changed, password !== undefined), { cause: error }));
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

function reason(
  error: Error & { level?: string },
  hostKeyChanged: boolean,
  withPassword: boolean,
): string {
  if (hostKeyChanged) return "The host key changed";
  if (error.level === "client-authentication") {
    return withPassword ? "The host refused the password" : "The host refused the key";
  }
  if (error.level === "client-timeout") return "The host did not answer";
  return `The host is unreachable: ${error.message}`;
}

interface Run {
  timeoutMs: number;
  signal?: AbortSignal;
  onOutput?(text: string): void;
  // Written to the command before its input ends.
  stdin?: Buffer;
  // Bytes of stdout kept; what comes after is read and dropped.
  maxStdout?: number;
  // Called when the command has exited, though what it left running may still hold its output.
  onExit?(): void;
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
      stream.once("exit", () => opts.onExit?.());
      stream.on("close", (code: number | null | undefined) => finish(code ?? null));
      // Nothing more is written, so a command that reads its input ends rather than waits.
      stream.end(opts.stdin);
      // Stopped while the channel opened.
      if (opts.signal?.aborted) return stop();
      opts.signal?.addEventListener("abort", stop, { once: true });
    });
  });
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
    async check(target) {
      let hostKey: string | undefined;
      try {
        return await withConnection(target, async (connection) => {
          hostKey = connection.hostKey;
          const sudo = await run(connection.client, "sudo -n true", { timeoutMs: 10_000 });
          if (sudo.exitCode !== 0) {
            return { ok: false, error: "The user has no passwordless sudo", hostKey };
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
            const added = await run(connection.client, installKeyScript(), {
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

    async ensureUser(target, username) {
      return withConnection(target, async ({ client }) => {
        const made = await run(client, ensureUserScript(username), { timeoutMs: 30_000 });
        // Sudo may warn on stderr; the home is what the script prints.
        const home = made.stdout.toString();
        if (made.exitCode !== 0 || !home.startsWith("/")) {
          throw new HostError(`The user could not be made: ${made.output.trim()}`);
        }
        return { home };
      });
    },

    async destroyUser(target, username) {
      const script = destroyUserScript(username);
      await withConnection(target, async ({ client }) => {
        const removed = await run(client, script, { timeoutMs: 30_000 });
        if (removed.exitCode !== 0) {
          throw new HostError(`The user could not be deleted: ${removed.output.trim()}`);
        }
      });
    },

    // Ends whatever the user still runs before the command, which a server that died may have
    // left, and after it, so nothing it started outlives it. That is done as soon as the command
    // exits, too: a background job still holds its output open, and the call would otherwise wait
    // on it.
    async exec(target, as, command, opts) {
      return withConnection(target, async ({ client }) => {
        await quietly(client, killUser(as));
        try {
          const { exitCode, output, cut, timedOut } = await run(
            client,
            asUser(as, command, opts.timeoutMs / 1000),
            { ...opts, onExit: () => void quietly(client, killUser(as)) },
          );
          return { exitCode, output, cut, timedOut };
        } finally {
          await quietly(client, killUser(as));
        }
      });
    },

    async script(target, as, script, opts) {
      return withConnection(target, async ({ client }) => {
        const { exitCode, stdout, stderr, over, timedOut } = await run(
          client,
          asUserScript(as, script, opts.args ?? [], opts.timeoutMs / 1000),
          opts,
        );
        return { exitCode, stdout, stderr, over, timedOut };
      });
    },
  };
}
