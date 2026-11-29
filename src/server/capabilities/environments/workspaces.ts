// The agent's tools for working on a host: listing the hosts its space may use, opening the
// thread's workspace on one (a private folder of the thread's own under the host's workspace
// folder), running a command there as that user, and reading, writing, editing and searching
// files. The agent is told to work in the folder; nothing stops it going further, as it works with
// the login user's own tools, repos and keys. A thread has one workspace, on one host, until it is
// cleaned up. Commands, writes, edits and cleaning up ask for approval until the org sets a
// policy; listing, opening, reading and searching do not. What a call does on the host waits for
// the workspace's calls before it, since a call ends whatever the workspace still runs.

import { ulid } from "ulid";
import * as z from "zod";

import type { Serial } from "@/server/platform/kernel/async.ts";
import type {
  ToolContext,
  Toolset,
  ToolSpec,
  UseTest,
} from "@/server/capabilities/tools/registry.ts";

import {
  type EnvironmentAdapter,
  HostError,
  HostKeyChanged,
  type HostTarget,
  type WorkspaceAt,
} from "./adapter.ts";
import type { Closer } from "./closing.ts";
import { workspacePath } from "./command.ts";
import {
  FILE_LIMIT,
  READ_LINES,
  READ_SCRIPT,
  READ_STDOUT,
  SEARCH_SCRIPT,
  WHOLE_SCRIPT,
  WRITE_SCRIPT,
  failureOf,
  fieldsOf,
  listedOf,
  readResultOf,
  replaced,
  searchArgs,
} from "./files.ts";
import type { EnvironmentStore, HostRow, WorkspaceRow } from "./store.ts";

export const WORKSPACE_TOOLSET = "workspace";
export const LIST_HOSTS = "workspace.list_hosts";
export const OPEN_WORKSPACE = "workspace.open";
export const SHELL = "workspace.shell";
export const READ_FILE = "workspace.read";
export const SEARCH_FILES = "workspace.search";
export const WRITE_FILE = "workspace.write";
export const EDIT_FILE = "workspace.edit";
export const CLEAN_UP = "workspace.clean_up";

const DEFAULT_TIMEOUT_SECS = 120;
const MAX_TIMEOUT_SECS = 600;
// How long the file tools wait on the host.
const FILE_TIMEOUT_MS = 30_000;
const SEARCH_TIMEOUT_MS = 60_000;
const DEFAULT_MATCHES = 100;
const MAX_MATCHES = 1000;

const CLOSED_WHILE_RUNNING = "The workspace was closed while this ran.";

interface At {
  workspace: WorkspaceRow & WorkspaceAt;
  target: HostTarget;
}

// A call the tool refuses, with what the model is told.
class ToolRefusal extends Error {}

async function refusing(work: () => Promise<unknown>) {
  try {
    return { ok: true as const, value: await work() };
  } catch (err) {
    if (err instanceof ToolRefusal) return { ok: false as const, error: err.message };
    if (err instanceof HostError) return { ok: false as const, error: err.message };
    throw err;
  }
}

export function workspaceToolset(options: {
  store: EnvironmentStore;
  adapter: EnvironmentAdapter;
  serial: Serial;
  closer: Closer;
  now: () => Date;
  // Marks a host failed on the host key it presented, as a check that met it would.
  failed: (hostId: string, error: HostKeyChanged) => Promise<void>;
}): Toolset {
  const { store, adapter, serial, closer, now, failed } = options;

  // Work on a host; one that answers with another host key is marked failed at once, without
  // waiting for a check.
  async function onHost<T>(hostId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof HostKeyChanged) await failed(hostId, err);
      throw err;
    }
  }

  async function readyIn(orgId: string, spaceId: string): Promise<HostRow[]> {
    return (await store.usable(orgId, spaceId)).filter((host) => host.status === "ready");
  }

  const usefulIn: UseTest = (_space, { loaded }) => (loaded as HostRow[]).length > 0;

  const noWorkspace = (ctx: ToolContext) =>
    new ToolRefusal(
      `This thread has no workspace open; open one first with ${ctx.named(OPEN_WORKSPACE)}.`,
    );

  // The thread's open workspace and how to reach its host, which must be ready.
  async function working(ctx: ToolContext): Promise<At> {
    const workspace = (await store.workspacesOf(ctx.threadId)).find(
      (candidate) => candidate.status === "open",
    );
    if (!workspace) throw noWorkspace(ctx);
    if (workspace.hostStatus !== "ready") {
      throw new ToolRefusal(`${workspace.hostName} is not ready; its last check failed.`);
    }
    return {
      workspace: { ...workspace, path: workspace.path! },
      target: (await store.targetOf(workspace.hostId))!,
    };
  }

  // The work on the thread's open workspace, once the workspace's calls before it are done. Work
  // that failed or was cut off because the workspace was closed meanwhile says so.
  function inWorkspace(ctx: ToolContext, work: (at: At) => Promise<unknown>) {
    return refusing(async () => {
      const at = await working(ctx);
      return serial(at.workspace.id, async () => {
        try {
          return await onHost(at.workspace.hostId, () => work(at));
        } catch (err) {
          if (!(err instanceof ToolRefusal || err instanceof HostError)) throw err;
          if (!(await store.isOpen(at.workspace.id))) throw new ToolRefusal(CLOSED_WHILE_RUNNING);
          throw err;
        }
      });
    });
  }

  // One of the file scripts in the workspace; one the host stopped for its time is refused.
  async function scripted(
    { workspace, target }: At,
    ctx: ToolContext,
    script: string,
    opts: { args: string[]; stdin?: Buffer; maxStdout: number; timeoutMs: number },
  ) {
    const result = await adapter.script(target, workspace, script, {
      ...opts,
      ...(ctx.signal && { signal: ctx.signal }),
    });
    if (result.timedOut) {
      throw new ToolRefusal(`It took over ${opts.timeoutMs / 1000} seconds and was stopped.`);
    }
    return result;
  }

  // The bytes written to the file, as write and edit write them.
  async function written(at: At, ctx: ToolContext, path: string, bytes: Buffer) {
    const result = await scripted(at, ctx, WRITE_SCRIPT, {
      args: [path],
      stdin: bytes,
      maxStdout: 8192,
      timeoutMs: FILE_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw new ToolRefusal(failureOf(result.exitCode, path, result.stderr));
    }
    const {
      fields: [made],
      rest,
    } = fieldsOf(result.stdout, 1);
    return { path: rest.toString(), created: made === "1" };
  }

  const listHosts: ToolSpec<Record<string, never>> = {
    name: LIST_HOSTS,
    title: "List environments",
    annotations: { readOnlyHint: true },
    description:
      "List the hosts this space can open a workspace on, with what each is for. Returns their names and descriptions.",
    input: z.object({}),
    risk: () => "normal",
    async run(_input, ctx) {
      const hosts = await readyIn(ctx.orgId, ctx.spaceId);
      return {
        ok: true,
        value: { hosts: hosts.map(({ name, description }) => ({ name, description })) },
      };
    },
  };

  const open: ToolSpec<{ host: string }> = {
    name: OPEN_WORKSPACE,
    title: "Open workspace",
    annotations: { readOnlyHint: false, idempotentHint: true },
    description:
      "Open this thread's workspace on a host: a private folder of the thread's own in the host's workspace folder. Commands and file tools run as the host's login user and start in the folder; work inside it. Opening it again gives the same one. A thread has one workspace. Returns the host and the folder's path.",
    input: z.object({
      host: z.string().trim().min(1).meta({ title: "Host", description: "The host's name" }),
    }),
    risk: () => "normal",
    summary: (input) => Promise.resolve(input.host),
    run(input, ctx) {
      return refusing(async () => {
        const host = (await readyIn(ctx.orgId, ctx.spaceId)).find(
          (candidate) => candidate.name.toLowerCase() === input.host.toLowerCase(),
        );
        if (!host) {
          throw new ToolRefusal(
            `No ready host is named ${input.host}; see ${ctx.named(LIST_HOSTS)}.`,
          );
        }
        const theirs = await store.workspacesOf(ctx.threadId);
        const elsewhere = theirs.find(
          (workspace) => workspace.hostId !== host.id && workspace.status !== "closing",
        );
        if (elsewhere) {
          throw new ToolRefusal(
            `This thread's workspace is on ${elsewhere.hostName}; a thread has one workspace.`,
          );
        }
        // One cleaned up here is finished first; a workspace is never opened again once closing.
        const closing = theirs.find(
          (workspace) => workspace.hostId === host.id && workspace.status === "closing",
        );
        const closed = closing && (await closer.close(closing));
        if (closed && closed !== "closed") {
          throw new ToolRefusal(
            `This thread's last workspace on ${host.name} is not yet cleaned up: ${closed.pending}`,
          );
        }
        const id = ulid();
        // One left opening is made where it was first meant to be.
        const workspace = await store.openingOn({
          id,
          threadId: ctx.threadId,
          hostId: host.id,
          path: workspacePath(host.workspaceFolder, id),
        });
        const removed = () =>
          new ToolRefusal(`${host.name} was removed; see ${ctx.named(LIST_HOSTS)}.`);
        if (!workspace) throw removed();
        let path = workspace.path;
        if (workspace.status !== "open" || !path) {
          // A host removed since took the workspace with it.
          const target = await store.targetOf(host.id);
          if (!target) throw removed();
          const at = {
            id: workspace.id,
            path: path ?? workspacePath(host.workspaceFolder, workspace.id),
          };
          try {
            path = (await onHost(host.id, () => adapter.ensureWorkspace(target, at))).path;
          } catch (err) {
            await store.abandon(workspace.id);
            throw err;
          }
          // One closed, or whose host was removed, while its folder was made has it deleted again.
          if (!(await store.opened(workspace.id, path, now()))) {
            await onHost(host.id, () =>
              adapter.destroyWorkspace(target, { id: workspace.id, path }),
            );
            throw new ToolRefusal(CLOSED_WHILE_RUNNING);
          }
        }
        return { host: host.name, path };
      });
    },
  };

  const shell: ToolSpec<{ command: string; timeout_seconds?: number }> = {
    name: SHELL,
    title: "Run command",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description: `Run a bash command in this thread's workspace, as the host's login user, under a login shell, starting in the workspace's folder. Work inside that folder. Open the workspace first. Output is stdout and stderr together; long output keeps its start and end. Nothing it started is left running after the command ends. Returns the exit code, the output, whether it was cut, and whether it timed out.`,
    input: z.object({
      command: z.string().min(1).meta({ title: "Command" }),
      timeout_seconds: z
        .number()
        .int()
        .min(1)
        .max(MAX_TIMEOUT_SECS)
        .optional()
        .meta({
          title: "Timeout",
          description: `Seconds before it is stopped; ${DEFAULT_TIMEOUT_SECS} when not given`,
        }),
    }),
    risk: () => "normal",
    byDefault: "ask",
    movable: false,
    summary: (input) => Promise.resolve(input.command.split("\n")[0]!.slice(0, 200)),
    run(input, ctx) {
      return inWorkspace(ctx, async ({ workspace, target }) => {
        const result = await adapter.exec(target, workspace, input.command, {
          timeoutMs: (input.timeout_seconds ?? DEFAULT_TIMEOUT_SECS) * 1000,
          ...(ctx.signal && { signal: ctx.signal }),
          ...(ctx.live && { onOutput: (text: string) => ctx.live!.output(text) }),
        });
        // Its processes were ended, or it was cut off, as its workspace was closed.
        if (!(await store.isOpen(workspace.id))) {
          throw new ToolRefusal(CLOSED_WHILE_RUNNING);
        }
        return {
          exit_code: result.exitCode,
          output: result.output,
          cut: result.cut,
          timed_out: result.timedOut,
        };
      });
    },
  };

  const pathInput = z.string().min(1).meta({
    title: "Path",
    description: "From the workspace's folder when relative; ~ and absolute paths work too",
  });

  const read: ToolSpec<{ path: string; offset?: number; limit?: number }> = {
    name: READ_FILE,
    title: "Read file",
    annotations: { readOnlyHint: true },
    description: `Read a text file in this thread's workspace. Returns its lines numbered from first_line, its total_lines, and whether lines after these are left (truncated). At most ${READ_LINES} lines or 50 KB come back at once, each line cut at 2000 characters; pass offset to read on. Binary files are refused.`,
    input: z.object({
      path: pathInput,
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .meta({ title: "First line", description: "1-based; 1 when not given" }),
      limit: z
        .number()
        .int()
        .min(1)
        .max(READ_LINES)
        .optional()
        .meta({ title: "Lines", description: `${READ_LINES} when not given` }),
    }),
    risk: () => "normal",
    movable: false,
    summary: (input) => Promise.resolve(input.path),
    run(input, ctx) {
      return inWorkspace(ctx, async (at) => {
        const offset = input.offset ?? 1;
        const result = await scripted(at, ctx, READ_SCRIPT, {
          args: [input.path, String(offset), String(input.limit ?? READ_LINES)],
          maxStdout: READ_STDOUT,
          timeoutMs: FILE_TIMEOUT_MS,
        });
        if (result.exitCode !== 0) {
          throw new ToolRefusal(failureOf(result.exitCode, input.path, result.stderr));
        }
        const lines = readResultOf(result.stdout, { offset, over: result.over });
        if ("binary" in lines) throw new ToolRefusal(`${lines.binary} is a binary file.`);
        if ("past" in lines) {
          throw new ToolRefusal(
            `${lines.path} has ${lines.past} lines; offset ${offset} is past its end.`,
          );
        }
        return lines;
      });
    },
  };

  const search: ToolSpec<{
    pattern?: string;
    path?: string;
    glob?: string;
    case_insensitive?: boolean;
    limit?: number;
  }> = {
    name: SEARCH_FILES,
    title: "Search files",
    annotations: { readOnlyHint: true },
    description: `Search files in this thread's workspace. With a pattern (an extended regular expression), returns the matching lines as path:line:text; with only a glob, the files it matches, newest first. Searches the workspace's folder when no path is given, and skips .git. Returns at most ${MAX_MATCHES}, ${DEFAULT_MATCHES} when no limit is given, each cut at 500 characters.`,
    input: z
      .object({
        pattern: z.string().min(1).optional().meta({ title: "Pattern" }),
        path: pathInput.optional().meta({
          title: "Path",
          description: "A file or directory to search; the workspace's folder when not given",
        }),
        glob: z
          .string()
          .min(1)
          .optional()
          .meta({ title: "Glob", description: "Only files whose names match it, as *.ts" }),
        case_insensitive: z.boolean().optional().meta({ title: "Ignore case" }),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_MATCHES)
          .optional()
          .meta({ title: "Limit", description: `${DEFAULT_MATCHES} when not given` }),
      })
      .refine((value) => value.pattern || value.glob, {
        message: "Give a pattern, a glob, or both",
      }),
    risk: () => "normal",
    movable: false,
    summary: (input) => Promise.resolve(input.pattern ?? input.glob ?? ""),
    run(input, ctx) {
      return inWorkspace(ctx, async (at) => {
        const limit = input.limit ?? DEFAULT_MATCHES;
        const result = await scripted(at, ctx, SEARCH_SCRIPT, {
          args: searchArgs({
            pattern: input.pattern,
            path: input.path,
            glob: input.glob,
            caseInsensitive: input.case_insensitive,
            limit,
          }),
          maxStdout: (limit + 1) * 2048,
          timeoutMs: SEARCH_TIMEOUT_MS,
        });
        // grep ends with 1 for no match, and with 2 when some file could not be read, which
        // leaves what it found in the others.
        const found = result.stdout.length > 0;
        const none = !!input.pattern && result.exitCode === 1;
        if (result.exitCode !== 0 && !found && !none) {
          throw new ToolRefusal(failureOf(result.exitCode, input.path ?? "~", result.stderr));
        }
        const { items, truncated } = listedOf(result.stdout, limit);
        return input.pattern
          ? { matches: items, count: items.length, truncated }
          : { files: items, count: items.length, truncated };
      });
    },
  };

  const write: ToolSpec<{ path: string; content: string }> = {
    name: WRITE_FILE,
    title: "Write file",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    description:
      "Write a file in this thread's workspace, making its parent directories. An existing file is replaced and keeps its mode. Takes at most 1 MB. Returns the path, the bytes written and whether the file was made.",
    input: z.object({
      path: pathInput,
      content: z
        .string()
        .refine((text) => Buffer.byteLength(text) <= FILE_LIMIT, "At most 1 MB")
        .meta({ title: "Content" }),
    }),
    risk: () => "normal",
    byDefault: "ask",
    movable: false,
    summary: (input) => Promise.resolve(input.path),
    run(input, ctx) {
      return inWorkspace(ctx, async (at) => {
        const bytes = Buffer.from(input.content);
        const { path, created } = await written(at, ctx, input.path, bytes);
        return { path, bytes: bytes.length, created };
      });
    },
  };

  const edit: ToolSpec<{
    path: string;
    old_string: string;
    new_string: string;
    replace_all?: boolean;
  }> = {
    name: EDIT_FILE,
    title: "Edit file",
    annotations: { readOnlyHint: false, destructiveHint: true },
    description:
      "Replace text in a file in this thread's workspace. old_string must be found exactly once, so include enough of the lines around it, unless replace_all is set. Works on text files up to 1 MB. Returns the path and how many times it replaced.",
    input: z.object({
      path: pathInput,
      old_string: z.string().min(1).meta({ title: "Old text" }),
      new_string: z.string().meta({ title: "New text" }),
      replace_all: z
        .boolean()
        .optional()
        .meta({ title: "Replace all", description: "Every time it is found" }),
    }),
    risk: () => "normal",
    byDefault: "ask",
    movable: false,
    summary: (input) => Promise.resolve(input.path),
    run(input, ctx) {
      return inWorkspace(ctx, async (at) => {
        const whole = await scripted(at, ctx, WHOLE_SCRIPT, {
          args: [input.path],
          maxStdout: FILE_LIMIT + 8192,
          timeoutMs: FILE_TIMEOUT_MS,
        });
        if (whole.exitCode !== 0) {
          throw new ToolRefusal(failureOf(whole.exitCode, input.path, whole.stderr));
        }
        const {
          fields: [path],
          rest,
        } = fieldsOf(whole.stdout, 1);
        if (whole.over || rest.length > FILE_LIMIT) {
          throw new ToolRefusal(`${path} is too large to edit here; use the shell.`);
        }
        let text: string;
        try {
          if (rest.includes(0)) throw new Error("binary");
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rest);
        } catch {
          throw new ToolRefusal(`${path} is not a UTF-8 text file.`);
        }
        const done = replaced(text, input.old_string, input.new_string, !!input.replace_all);
        if ("error" in done) {
          throw new ToolRefusal(
            done.error === "same"
              ? "old_string and new_string are the same."
              : done.error === "missing"
                ? `old_string was not found in ${path}.`
                : `old_string was found ${done.count} times in ${path}; add surrounding lines or set replace_all.`,
          );
        }
        await written(at, ctx, path!, Buffer.from(done.text));
        return { path, replacements: done.count };
      });
    },
  };

  const cleanUp: ToolSpec<Record<string, never>> = {
    name: CLEAN_UP,
    title: "Clean up workspace",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    description:
      "Delete this thread's workspace: its folder, everything in it, and whatever it runs. Open one again for a new, empty one. Returns the host and the folder's path.",
    input: z.object({}),
    risk: () => "normal",
    byDefault: "ask",
    movable: false,
    run(_input, ctx) {
      return refusing(async () => {
        const workspace = (await store.workspacesOf(ctx.threadId)).find(
          (candidate) => candidate.status !== "closing",
        );
        if (!workspace) throw noWorkspace(ctx);
        const closed = await closer.close(workspace);
        if (closed !== "closed") {
          throw new ToolRefusal(`${closed.pending}; it will be cleaned up when the host answers.`);
        }
        return { host: workspace.hostName, path: workspace.path };
      });
    },
  };

  return {
    id: WORKSPACE_TOOLSET,
    title: "Workspace",
    source: "builtin",
    description: "Hosts the agent opens a workspace on, runs commands in and works on files in",
    guidance: (named) =>
      `This space has hosts to work on. ${named(OPEN_WORKSPACE)} gives this thread a folder of its own on one, as the host's login user; work inside it. ${named(SHELL)} runs commands there, and ${named(READ_FILE)}, ${named(SEARCH_FILES)}, ${named(WRITE_FILE)} and ${named(EDIT_FILE)} work on its files; ${named(CLEAN_UP)} deletes the folder and ends what it runs.`,
    tools: [listHosts, open, shell, read, search, write, edit, cleanUp],
    load: async (space) => readyIn(space.orgId, space.id),
    usefulIn,
  };
}
