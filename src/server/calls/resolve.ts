// Which tool a call made by name is, for calls no model step asks for directly: a job's and a
// script's. The name may be the tool's id, its model name or that name as providers spell it.
// What decides it is read once for every name resolved together.

import * as z from "zod";

import type { Space } from "@/server/tenancy/spaces/index.ts";
import type { Thread } from "@/server/journal/thread/index.ts";
import {
  type AnyToolSpec,
  type ModelNames,
  offIn,
  type SpaceTools,
  type Tools,
} from "@/server/tools/registry.ts";
import type { AgentTools } from "@/server/tools/scope.ts";
import { notOnYet } from "@/server/tools/search.ts";
import { wireToolName } from "@/shared/tools.ts";

// A call the tools refuse, with what the model is told and why: no tool by the name may be called,
// it is an MCP server's tool the thread has not turned on, or the caller refuses it.
export class ToolRefusal extends Error {
  readonly reason: "missing" | "notOn" | "refused";
  readonly toolId: string | undefined;

  constructor(message: string, reason: ToolRefusal["reason"] = "refused", toolId?: string) {
    super(message);
    this.reason = reason;
    this.toolId = toolId;
  }
}

// What names are resolved against: the space's tools now, those the thread's agent may call, their
// model names, and the MCP servers' tools the thread has not turned on.
export interface Callable {
  now: SpaceTools;
  offered: AnyToolSpec[];
  names: ModelNames;
  notOn: ReadonlySet<string>;
}

// Names are those the model was shown when given, so a name it saw reaches the tool it saw. With
// `anyServerTool`, as for a script, every MCP server's tool on in the space may be called, turned
// on in the thread or not. `read` is the space's tools and those offered, when already read.
export async function callableIn(
  tools: Pick<Tools, "toolsIn" | "offered" | "modelNames" | "fromServers" | "turnedOn">,
  thread: Thread,
  space: Pick<Space, "id" | "orgId">,
  shown?: ModelNames,
  anyServerTool = false,
  read?: AgentTools,
): Promise<Callable> {
  const now = read?.now ?? (await tools.toolsIn(space));
  const names = shown ?? (await tools.modelNames(space, now));
  const offered = read?.offered ?? (await tools.offered(space, thread, now));
  if (anyServerTool) return { now, offered, names, notOn: new Set() };
  const on = new Set((await tools.turnedOn(thread.id)).map((tool) => tool.id));
  const servers = await tools.fromServers(space, names, now);
  return {
    now,
    offered,
    names,
    notOn: new Set(servers.filter((tool) => !on.has(tool.id)).map((tool) => tool.id)),
  };
}

// The tool the agent may call by the name; refused when none is, or its server's tool is not on.
export function toolNamed(callable: Callable, name: string): AnyToolSpec {
  const { offered, names } = callable;
  const wanted =
    names.fromModel(name) ??
    offered.find((one) => one.name === name || wireToolName(names.toModel(one.name)) === name)
      ?.name ??
    name;
  const spec = offered.find((one) => one.name === wanted);
  if (!spec && offIn(callable.now, wanted)) {
    throw new ToolRefusal(`${name} is off here.`, "missing");
  }
  if (!spec) throw new ToolRefusal(`No tool is named ${name} here.`, "missing");
  if (callable.notOn.has(spec.name)) {
    throw new ToolRefusal(notOnYet(spec.name, names.toModel), "notOn", spec.name);
  }
  return spec;
}

// The input a call is recorded with and runs: as given, or what it names where its tool resolves
// it, which must fit the tool still; else why it cannot run.
export function inputToRun(
  spec: AnyToolSpec,
  input: unknown,
  now: SpaceTools,
): { input: unknown } | { error: string } {
  if (!spec.resolveInput) return { input };
  const resolved = spec.resolveInput(input, now);
  if ("error" in resolved) return resolved;
  const parsed = spec.input.safeParse(resolved.input);
  return parsed.success
    ? { input: parsed.data }
    : { error: `The input is not valid: ${z.prettifyError(parsed.error)}` };
}
