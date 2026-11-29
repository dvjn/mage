import { describe, expect, it } from "vite-plus/test";

import { createRunTraces } from "@/server/platform/kernel/tracing.ts";
import { replyFrom } from "@/server/capabilities/models/service.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { queries } from "@/server/app/testing/tracing.ts";
import { canUse } from "@/server/policy/rules/index.ts";
import { toolsShown } from "./registry.ts";

type Arranged = Awaited<ReturnType<typeof agentThread>>;
type Who = { userId: string; orgId: string; cookie: string };

// Hedy, from an org of her own, let into the thread as a guest who may post.
async function guest(t: Arranged) {
  const hedy = await t.signUp("Hedy Lamarr", "hedy@example.com");
  const res = await t.api("POST", `/threads/${t.thread.id}/invites`, t.ada.cookie, {
    accessFor: "1d",
    role: "message",
  });
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  const accepted = await t.api("POST", "/invites/accept", hedy.cookie, {
    token: url.split("/invite/")[1],
  });
  expect(accepted.status).toBe(200);
  return hedy;
}

// The scope the reader is given, and what its capabilities say against what the reads one at a
// time compute for them, with what loading the capabilities read.
async function compared(t: Arranged, who: Who) {
  const principal = { ...who, role: "member" as const };
  const scope = await t.access.require(principal, t.thread.id);
  const { result: capabilities, statements } = await queries(() => t.capabilities.of(scope));
  const space = scope.space!;
  const own = { model: scope.thread.model, effort: scope.thread.effort };
  const sameOrg = principal.orgId === space.orgId;
  return {
    capabilities: capabilities!,
    shown: toolsShown(capabilities!.tools, capabilities!.person, canUse),
    shownTo: await t.tools.shownTo(
      principal.userId,
      scope.thread,
      space,
      sameOrg ? scope.via : undefined,
    ),
    reply: replyFrom(space, own, scope.settings!, capabilities!.models),
    // The reply model the thread's detail picks, from the org's models read on their own.
    replyModel: (await t.views.thread.detail(scope)).model,
    statements,
  };
}

// Where each statement was asked from, as `name (feature/file.ts)`.
function askers(statements: Awaited<ReturnType<typeof compared>>["statements"]) {
  return statements.map((one) => {
    const frame = one.frames().find((at) => !/\((db|kernel|sync)\//.test(at)) ?? "unknown";
    return frame.replace(/:\d+\)$/, ")");
  });
}

describe("a scope's capabilities", () => {
  it("are what the space's tools and the org's models show a reader who can post", async () => {
    const t = await agentThread();
    const { capabilities, shown, shownTo, reply, replyModel } = await compared(t, t.ada);
    expect(shown).toEqual(shownTo);
    expect(reply).toEqual(replyModel);
    expect(reply?.used).toBeTruthy();
    expect(capabilities.person.canPost).toBe(true);
  });

  it("are what they show a reader who cannot post", async () => {
    const t = await agentThread();
    const { capabilities, shown, shownTo } = await compared(t, t.alan);
    expect(shown).toEqual(shownTo);
    expect(capabilities.person.canPost).toBe(false);
    expect(Object.values(shown.levels)).not.toContain("run");
  });

  it("judge a guest from another org by how they come to the thread in its space's org", async () => {
    const t = await agentThread();
    const hedy = await guest(t);
    const { capabilities, shown, shownTo, reply, replyModel } = await compared(t, hedy);
    expect(shown).toEqual(shownTo);
    expect(reply).toEqual(replyModel);
    expect(capabilities.person.canPost).toBe(true);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("loading a scope's capabilities", () => {
  it("reads each kind once, the org's settings not at all", async () => {
    const t = await agentThread({}, { traces: createRunTraces() });
    const { statements } = await compared(t, t.ada);
    const asked = askers(statements);
    // The org's settings come with the scope; its connections are listed once; the reader's groups
    // are read since they can post.
    expect(asked.filter((at) => at.includes("orgs/setting-store.ts"))).toEqual([]);
    expect(asked.filter((at) => at.includes("models/connection-store.ts"))).toHaveLength(1);
    expect(asked.filter((at) => at.startsWith("groupIdsOf "))).toHaveLength(1);
    // In no fixed order, as the three kinds are read at once.
    expect([...asked].sort()).toMatchInlineSnapshot(`
      [
        "builtinSwitchesAt (capabilities/skills/store.ts)",
        "groupIdsOf (tenancy/orgs/directory-store.ts)",
        "inOrg (policy/rules/policy-store.ts)",
        "list (capabilities/models/connection-store.ts)",
        "reachableFrom (capabilities/mcp/store.ts)",
        "readyIn (capabilities/environments/workspaces.ts)",
        "skillsAt (capabilities/skills/store.ts)",
        "sourcesAt (capabilities/skills/store.ts)",
        "sync (capabilities/models/choice-store.ts)",
        "sync (capabilities/models/choice-store.ts)",
        "toolsAt (capabilities/tools/setting-store.ts)",
        "toolsetsAt (capabilities/tools/setting-store.ts)",
      ]
    `);
  });

  it("reads no groups of a reader who cannot post", async () => {
    const t = await agentThread({}, { traces: createRunTraces() });
    const { statements } = await compared(t, t.alan);
    expect(askers(statements).filter((at) => at.startsWith("groupIdsOf "))).toEqual([]);
  });
});
