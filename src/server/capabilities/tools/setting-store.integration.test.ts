import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import * as schema from "@/server/app/schema.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { EDITORS, TOOL_OFF } from "@/shared/tools.ts";

describe("tool settings", () => {
  it("are kept for an org and for a space apart, one row for each tool in each", async () => {
    const { toolSettings, db, ada, space } = await agentThread();
    const orgId = ada.orgId;

    await toolSettings.setInOrg(orgId, ["thread.rename", "thread.info"], TOOL_OFF);
    await toolSettings.setInSpace(space.id, ["thread.rename"], TOOL_OFF);
    await toolSettings.setToolsetInOrg(orgId, "thread", false);
    await toolSettings.setToolsetInOrg(orgId, "thread", true);
    await toolSettings.setToolsetInSpace(space.id, "thread", true);
    await toolSettings.setToolsetInSpace(space.id, "thread", false);
    await toolSettings.setOptionInOrg(orgId, "subagents", "choose_models", false);
    await toolSettings.setOptionInOrg(orgId, "subagents", "choose_models", true);
    await toolSettings.setOptionInSpace(space.id, "subagents", "choose_models", false);

    expect(await toolSettings.inOrg(orgId)).toEqual(
      new Map([
        ["thread.rename", TOOL_OFF],
        ["thread.info", TOOL_OFF],
      ]),
    );
    const at = { orgId, spaceId: space.id };
    expect((await toolSettings.toolsAt(at)).space).toEqual(new Map([["thread.rename", TOOL_OFF]]));
    expect(await toolSettings.toolsetsInOrg(orgId)).toEqual(new Map([["thread", true]]));
    expect((await toolSettings.toolsetsAt(at)).space).toEqual(new Map([["thread", false]]));
    expect((await toolSettings.optionsInOrg(orgId)).get("subagents")).toEqual(
      new Map([["choose_models", true]]),
    );
    expect((await toolSettings.optionsAt(at)).space.get("subagents")).toEqual(
      new Map([["choose_models", false]]),
    );
    // A space's row names its org too.
    expect(await db.select().from(schema.toolsetSetting)).toEqual([
      { organizationId: orgId, spaceId: null, toolsetId: "thread", enabled: true },
      { organizationId: orgId, spaceId: space.id, toolsetId: "thread", enabled: false },
    ]);

    // Taking a setting back leaves the other scope's.
    await toolSettings.setInOrg(orgId, ["thread.rename"], null);
    expect([...(await toolSettings.inOrg(orgId)).keys()]).toEqual(["thread.info"]);
    expect([...(await toolSettings.toolsAt(at)).space.keys()]).toEqual(["thread.rename"]);
  });

  it("are read for a space with its org's in one read, apart from another org's", async () => {
    const { toolSettings, signUp, yourSpace, ada, space } = await agentThread();
    const orgId = ada.orgId;
    const at = { orgId, spaceId: space.id };
    const none = { org: new Map(), space: new Map() };
    expect(await toolSettings.toolsAt(at)).toEqual(none);
    expect(await toolSettings.toolsetsAt(at)).toEqual(none);
    expect(await toolSettings.optionsAt(at)).toEqual(none);

    // Another org's settings, for itself and its space, are not read.
    const bob = await signUp("Bob Kahn", "bob@example.com");
    const elsewhere = await yourSpace(bob.cookie);
    await toolSettings.setInOrg(bob.orgId, ["thread.rename"], TOOL_OFF);
    await toolSettings.setInSpace(elsewhere.id, ["thread.info"], TOOL_OFF);
    await toolSettings.setToolsetInOrg(bob.orgId, "thread", false);
    await toolSettings.setToolsetInSpace(elsewhere.id, "thread", false);
    await toolSettings.setOptionInOrg(bob.orgId, "subagents", "choose_models", true);
    await toolSettings.setOptionInSpace(elsewhere.id, "subagents", "choose_models", false);
    expect(await toolSettings.toolsAt(at)).toEqual(none);
    expect(await toolSettings.toolsetsAt(at)).toEqual(none);
    expect(await toolSettings.optionsAt(at)).toEqual(none);

    // The space's alone.
    await toolSettings.setInSpace(space.id, ["thread.info"], TOOL_OFF);
    await toolSettings.setToolsetInSpace(space.id, "thread", true);
    await toolSettings.setOptionInSpace(space.id, "subagents", "choose_models", false);
    expect(await toolSettings.toolsAt(at)).toEqual({
      org: new Map(),
      space: new Map([["thread.info", TOOL_OFF]]),
    });
    expect(await toolSettings.toolsetsAt(at)).toEqual({
      org: new Map(),
      space: new Map([["thread", true]]),
    });
    expect(await toolSettings.optionsAt(at)).toEqual({
      org: new Map(),
      space: new Map([["subagents", new Map([["choose_models", false]])]]),
    });
    // Nor is another org's space read as the org's.
    expect(await toolSettings.toolsAt({ orgId, spaceId: elsewhere.id })).toEqual(none);

    // Both, each apart.
    await toolSettings.setInOrg(orgId, ["thread.rename"], TOOL_OFF);
    await toolSettings.setToolsetInOrg(orgId, "thread", false);
    await toolSettings.setOptionInOrg(orgId, "subagents", "choose_models", true);
    expect(await toolSettings.toolsAt(at)).toEqual({
      org: new Map([["thread.rename", TOOL_OFF]]),
      space: new Map([["thread.info", TOOL_OFF]]),
    });
    expect(await toolSettings.toolsetsAt(at)).toEqual({
      org: new Map([["thread", false]]),
      space: new Map([["thread", true]]),
    });
    expect(await toolSettings.optionsAt(at)).toEqual({
      org: new Map([["subagents", new Map([["choose_models", true]])]]),
      space: new Map([["subagents", new Map([["choose_models", false]])]]),
    });
  });

  it("go with the policy they name, and a space's with the space", async () => {
    const { toolSettings, toolPolicyStore, db, ada, space } = await agentThread();
    const orgId = ada.orgId;
    const policy = await toolPolicyStore.create({
      orgId,
      spaceId: null,
      name: "Sign-off",
      color: "orange",
      use: "none",
      users: [],
      approvers: [EDITORS],
      independent: false,
    });
    await toolSettings.setInOrg(orgId, ["thread.rename"], policy.id);
    await toolSettings.setInOrg(orgId, ["thread.info"], TOOL_OFF);
    await toolSettings.setInSpace(space.id, ["thread.rename"], policy.id);
    await toolSettings.setInSpace(space.id, ["thread.info"], TOOL_OFF);
    expect(await toolSettings.policyUses(orgId)).toEqual([
      { spaceId: null, toolId: "thread.rename", policyId: policy.id },
      { spaceId: space.id, toolId: "thread.rename", policyId: policy.id },
    ]);

    await toolPolicyStore.delete(policy.id);
    expect(await toolSettings.policyUses(orgId)).toEqual([]);
    expect([...(await toolSettings.inOrg(orgId)).keys()]).toEqual(["thread.info"]);
    expect([...(await toolSettings.toolsAt({ orgId, spaceId: space.id })).space.keys()]).toEqual([
      "thread.info",
    ]);

    await db.delete(schema.space).where(eq(schema.space.id, space.id));
    expect(await db.select().from(schema.toolSetting)).toEqual([
      { organizationId: orgId, spaceId: null, toolId: "thread.info", policyId: null },
    ]);
  });
});
