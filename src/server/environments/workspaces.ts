// The agent's tools for working on a host: listing the hosts its space may use, opening the
// thread's workspace on one (a Unix user of the thread's own and its private home), and running a
// command there as that user. A thread has one workspace, on one host. Commands ask for approval
// until the org sets a policy; listing and opening do not.

import { ulid } from "ulid";
import * as z from "zod";

import type { Toolset, ToolSpec, UseTest } from "@/server/tools/registry.ts";

import { type EnvironmentAdapter, HostError } from "./adapter.ts";
import { usernameFor } from "./command.ts";
import type { EnvironmentStore, HostRow } from "./store.ts";

export const WORKSPACE_TOOLSET = "workspace";
export const LIST_HOSTS = "workspace.list_hosts";
export const OPEN_WORKSPACE = "workspace.open";
export const SHELL = "workspace.shell";

const DEFAULT_TIMEOUT_SECS = 120;
const MAX_TIMEOUT_SECS = 600;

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
  now: () => Date;
}): Toolset {
  const { store, adapter, now } = options;

  async function readyIn(orgId: string, spaceId: string): Promise<HostRow[]> {
    return (await store.usable(orgId, spaceId)).filter((host) => host.status === "ready");
  }

  const usefulIn: UseTest = (_space, { loaded }) => (loaded as HostRow[]).length > 0;

  const listHosts: ToolSpec<Record<string, never>> = {
    name: LIST_HOSTS,
    title: "List hosts",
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
      "Open this thread's workspace on a host: a Unix user of the thread's own with a private home, which commands run as. Opening it again gives the same one. A thread has one workspace. Returns the host, the user and the home.",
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
        const elsewhere = (await store.workspacesOf(ctx.threadId)).find(
          (workspace) => workspace.hostId !== host.id,
        );
        if (elsewhere) {
          throw new ToolRefusal(
            `This thread's workspace is on ${elsewhere.hostName}; a thread has one workspace.`,
          );
        }
        const id = ulid();
        const workspace = await store.openingOn({
          id,
          threadId: ctx.threadId,
          hostId: host.id,
          username: usernameFor(id),
        });
        let home = workspace.home;
        if (workspace.status !== "open" || !home) {
          const target = (await store.targetOf(host.id))!;
          try {
            home = (await adapter.ensureUser(target, workspace.username)).home;
          } catch (err) {
            await store.abandon(workspace.id);
            throw err;
          }
          await store.opened(workspace.id, home, now());
        }
        return { host: host.name, user: workspace.username, home };
      });
    },
  };

  const shell: ToolSpec<{ command: string; timeout_seconds?: number }> = {
    name: SHELL,
    title: "Run command",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description: `Run a bash command in this thread's workspace, as its user, in its home, under a login shell. Open the workspace first. Output is stdout and stderr together; long output keeps its start and end. Nothing is left running after the command ends. Returns the exit code, the output, whether it was cut, and whether it timed out.`,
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
      return refusing(async () => {
        const workspace = (await store.workspacesOf(ctx.threadId)).find(
          (candidate) => candidate.status === "open",
        );
        if (!workspace) {
          throw new ToolRefusal(
            `This thread has no workspace open; open one first with ${ctx.named(OPEN_WORKSPACE)}.`,
          );
        }
        if (workspace.hostStatus !== "ready") {
          throw new ToolRefusal(`${workspace.hostName} is not ready; its last check failed.`);
        }
        const target = (await store.targetOf(workspace.hostId))!;
        const result = await adapter.exec(target, workspace.username, input.command, {
          timeoutMs: (input.timeout_seconds ?? DEFAULT_TIMEOUT_SECS) * 1000,
          ...(ctx.signal && { signal: ctx.signal }),
          ...(ctx.live && { onOutput: (text: string) => ctx.live!.output(text) }),
        });
        return {
          exit_code: result.exitCode,
          output: result.output,
          cut: result.cut,
          timed_out: result.timedOut,
        };
      });
    },
  };

  return {
    id: WORKSPACE_TOOLSET,
    title: "Workspace",
    source: "builtin",
    description: "Hosts the agent opens a workspace on and runs commands in",
    guidance: (named) =>
      `This space has hosts to work on. ${named(OPEN_WORKSPACE)} gives this thread its own Unix user and home on one; ${named(SHELL)} runs commands there.`,
    tools: [listHosts, open, shell],
    load: async (space) => readyIn(space.orgId, space.id),
    usefulIn,
  };
}
