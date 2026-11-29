import { z } from "zod";
import { describe, expect, it } from "vite-plus/test";

import type { Access, ThreadAction, ThreadScope } from "@/server/policy/access/index.ts";
import type { Model } from "@/server/capabilities/models/service.ts";
import { personOf } from "@/server/policy/rules/index.ts";
import type { AnyToolSpec, SpaceTools, Toolset } from "@/server/capabilities/tools/registry.ts";
import type { Capabilities, Scope } from "@/server/capabilities/tools/scope.ts";
import type { Thread } from "@/server/journal/thread/index.ts";
import { DEFAULT_AGENT_NAME } from "@/shared/orgs.ts";
import type { SubagentSummary } from "@/shared/subagents.ts";
import { UNTITLED } from "@/shared/threads/thread.ts";

import { canIn, headOf, type HeadFacts } from "./thread.ts";

const at = new Date("2026-11-29T10:00:00Z");

const thread: Thread = {
  id: "t1",
  spaceId: "s1",
  title: "Plans",
  titleSource: "person",
  model: null,
  effort: null,
  createdBy: "u1",
  parentThreadId: null,
  rootThreadId: null,
  currentBranchId: "b1",
  lastEventSeq: 4,
  createdAt: at,
  updatedAt: at,
};

const member: Access = { via: "space", role: "messager" };

// A scope that allows the actions given, as only access builds one.
function scopeOf(
  fields: {
    thread?: Thread;
    allowed?: ThreadAction[];
    archived?: boolean;
    space?: null;
    agentName?: string | null;
  } = {},
): ThreadScope & { via: Access } {
  const allowed = new Set(fields.allowed ?? ["read", "post", "arrange", "share", "move"]);
  const space =
    fields.space === null
      ? null
      : {
          id: "s1",
          orgId: "o1",
          name: "Ops",
          defaultModel: null,
          defaultEffort: null,
          agentName: fields.agentName ?? null,
          role: "messager",
          archived: !!fields.archived,
        };
  return {
    principal: { userId: "u1", orgId: "o1" },
    thread: fields.thread ?? thread,
    space,
    org: null,
    settings: space && { defaultModel: "c1/fast", defaultEffort: "low", agentName: "Mage" },
    via: member,
    ended: false,
    can: (action: ThreadAction) => allowed.has(action),
    canInSpace: () => true,
  } as unknown as ThreadScope & { via: Access };
}

function model(ref: string, images: boolean): Model {
  return { ref, name: ref, images, connectionId: "c1" } as unknown as Model;
}

function tool(name: string): AnyToolSpec {
  return { name, description: `Does ${name}`, input: z.object({}) } as unknown as AnyToolSpec;
}

// What the agent can use: the models listed, one toolset whose `deploy` nobody may run directly,
// and the reader.
function capabilitiesOf(models: Model[], canPost = true): Capabilities {
  const set = { id: "ops", title: "Ops", tools: [tool("search"), tool("deploy")] } as Toolset;
  const tools = {
    sets: [set],
    rules: (toolId: string) => ({
      off: false,
      rule: {
        use: toolId === "deploy" ? "none" : "everyone",
        users: [],
        approvers: [],
        independent: false,
      },
    }),
    every: set.tools,
  } as unknown as SpaceTools;
  return {
    tools,
    models: {
      connections: [{ id: "c1", authKind: "key", host: "openai" }],
      list: { models, turnedOff: [], errors: [] },
    } as unknown as Capabilities["models"],
    person: personOf("u1", canPost, []),
  };
}

const facts: HeadFacts & { attaching: boolean } = {
  subagent: null,
  following: false,
  retired: false,
  attaching: true,
};

function scoped(scope: ThreadScope & { via: Access }, capabilities: Capabilities | null) {
  return { ...scope, capabilities } as Scope & { via: Access };
}

describe("what a reader may do in a thread", () => {
  it("follows what the scope allows", () => {
    expect(canIn(scopeOf(), { retired: false, attaching: true })).toEqual({
      post: true,
      attach: true,
      arrange: true,
      share: true,
      move: true,
      delete: false,
      follow: true,
      unfollow: true,
    });
  });

  it("posts nowhere in a retired subagent's thread, and attaches nothing there", () => {
    const can = canIn(scopeOf(), { retired: true, attaching: true });
    expect(can.post).toBe(false);
    expect(can.attach).toBe(false);
    expect(can).not.toHaveProperty("attachOff");
  });

  it("attaches only where files can be stored and the model takes images", () => {
    expect(canIn(scopeOf(), { retired: false, attaching: false }).attach).toBe(false);
    const off = canIn(scopeOf(), { retired: false, attaching: true, images: false });
    expect(off.attach).toBe(false);
    expect(off.attachOff).toBe("model");
    expect(canIn(scopeOf(), { retired: false, attaching: true, images: true }).attach).toBe(true);
  });

  it("follows no subagent's thread nor one in an archived space", () => {
    const sub = scopeOf({ thread: { ...thread, parentThreadId: "t0", rootThreadId: "t0" } });
    expect(canIn(sub, { retired: false, attaching: true })).toMatchObject({
      follow: false,
      unfollow: false,
    });
    const archived = canIn(scopeOf({ archived: true }), { retired: false, attaching: true });
    expect(archived).toMatchObject({ follow: false, unfollow: true });
  });
});

describe("a thread's head", () => {
  it("names the default it follows and the model that replies, with its effort", () => {
    const head = headOf(scoped(scopeOf(), capabilitiesOf([model("c1/fast", true)])), facts);
    expect(head.defaults).toMatchObject({ model: "c1/fast", effort: "low" });
    expect(head.defaults.used).toMatchObject({ ref: "c1/fast", status: "ok", effort: "low" });
    expect(head.model).toMatchObject({ chosen: { ref: "c1/fast" }, used: { ref: "c1/fast" } });
    expect(head.agentName).toBe("Mage");
    expect(head.access).toEqual(member);
    expect(head.thread).toMatchObject({ id: "t1", title: "Plans", lastEventSeq: 4 });
  });

  it("replies with the default while the thread's own model is gone, and attaches as it does", () => {
    const own = { ...thread, model: "c1/gone" };
    const head = headOf(
      scoped(scopeOf({ thread: own }), capabilitiesOf([model("c1/fast", false)])),
      facts,
    );
    expect(head.model).toMatchObject({
      chosen: { ref: "c1/gone", status: "unavailable" },
      used: { ref: "c1/fast" },
    });
    expect(head.can).toMatchObject({ attach: false, attachOff: "model" });
  });

  it("shows each tool with the reader's level for it", () => {
    const head = headOf(scoped(scopeOf(), capabilitiesOf([])), facts);
    expect(head.levels).toEqual({ search: "run", deploy: "approve" });
    expect(head.tools.map((one) => [one.name, one.toolset])).toEqual([
      ["search", "Ops"],
      ["deploy", "Ops"],
    ]);
    const reader = headOf(scoped(scopeOf(), capabilitiesOf([], false)), facts);
    expect(reader.levels).toEqual({ search: "approve", deploy: "approve" });
  });

  it("shows no models nor tools once the space is gone", () => {
    const head = headOf(scoped(scopeOf({ space: null }), null), facts);
    expect(head).toMatchObject({
      model: null,
      defaults: { model: null, effort: null, used: null },
      levels: {},
      tools: [],
      archived: false,
    });
    expect(head.agentName).toBe(DEFAULT_AGENT_NAME);
  });

  it("carries what was read for it: following, and the subagent with its starter", () => {
    const sub = { ...thread, id: "t2", parentThreadId: "t1", rootThreadId: "t1" };
    const summary = { state: "archived" } as unknown as SubagentSummary;
    const head = headOf(scoped(scopeOf({ thread: sub }), capabilitiesOf([])), {
      ...facts,
      following: true,
      subagent: { summary, parentTitle: null },
    });
    expect(head.following).toBe(true);
    expect(head.subagent).toMatchObject({
      state: "archived",
      parent: { id: "t1", title: UNTITLED },
      canUnarchive: true,
    });
    const reader = headOf(scoped(scopeOf({ thread: sub, allowed: ["read"] }), capabilitiesOf([])), {
      ...facts,
      subagent: { summary, parentTitle: "Plans" },
    });
    expect(reader.subagent).toMatchObject({ parent: { title: "Plans" }, canUnarchive: false });
  });

  it("posts nowhere in a retired subagent's thread", () => {
    const head = headOf(scoped(scopeOf(), capabilitiesOf([])), { ...facts, retired: true });
    expect(head.can.post).toBe(false);
  });
});
