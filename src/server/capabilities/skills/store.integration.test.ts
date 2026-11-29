import { describe, expect, it } from "vite-plus/test";

import { agentThread } from "@/server/app/testing/agent-thread.ts";

import type { Skill, SkillSource } from "./service.ts";

const names = (rows: readonly Skill[]) => rows.map((row) => row.name);
const ids = (rows: readonly SkillSource[]) => rows.map((row) => row.id);

describe("a space's skills read with its org's", () => {
  it("come in one read each, the org's apart from the space's, with the space's switches", async () => {
    const { skillStore, signUp, yourSpace, ada, space, thread } = await agentThread();
    const orgId = ada.orgId;
    const at = { orgId, spaceId: space.id };
    const none = { org: [], space: [], switches: new Map() };
    expect(await skillStore.sourcesAt(at)).toEqual(none);
    expect(await skillStore.skillsAt(at)).toEqual(none);
    expect(await skillStore.builtinSwitchesAt(at)).toEqual({ org: new Map(), space: new Map() });

    const source = (scope: { orgId: string; spaceId: string | null }, label: string) =>
      skillStore.createSource({
        ...scope,
        label,
        url: `http://git.test/${label}.git`,
        ref: null,
        resolvedRef: null,
        subpath: null,
        commit: "abc",
        createdBy: ada.userId,
      });
    const written = (scope: { orgId: string; spaceId: string | null }, name: string) =>
      skillStore.create({
        ...scope,
        sourceId: null,
        path: null,
        name,
        description: name,
        body: name,
        files: [],
        enabled: true,
        createdBy: ada.userId,
      });

    // Another org's, for itself and its space, are not read.
    const bob = await signUp("Bob Kahn", "bob@example.com");
    const elsewhere = await yourSpace(bob.cookie);
    await source({ orgId: bob.orgId, spaceId: null }, "bob-org");
    await source({ orgId: bob.orgId, spaceId: elsewhere.id }, "bob-space");
    await written({ orgId: bob.orgId, spaceId: null }, "bob-org");
    await written({ orgId: bob.orgId, spaceId: elsewhere.id }, "bob-space");
    await skillStore.setOrgBuiltin(bob.orgId, "charts", false);
    await skillStore.setSpaceBuiltin(elsewhere.id, "charts", false);
    expect(await skillStore.sourcesAt(at)).toEqual(none);
    expect(await skillStore.skillsAt(at)).toEqual(none);
    expect(await skillStore.builtinSwitchesAt(at)).toEqual({ org: new Map(), space: new Map() });

    // The space's alone, learned ones with the others.
    const ownSource = await source(at, "own");
    await written(at, "zeta");
    await skillStore.createLearned({
      spaceId: space.id,
      name: "learned",
      description: "learned",
      body: "learned",
      files: [],
      threadId: thread.id,
      callId: "call-1",
      influence: [],
      approvedBy: ada.userId,
      supersedesId: null,
      enabled: true,
    });
    await skillStore.setSpaceBuiltin(space.id, "diagrams", false);
    const ownOnly = await skillStore.skillsAt(at);
    expect(ownOnly.org).toEqual([]);
    expect(names(ownOnly.space)).toEqual(["learned", "zeta"]);
    expect(ownOnly.space[0]!.learned).toEqual({
      threadId: thread.id,
      threadTitle: null,
      approvedBy: "Ada Lovelace",
    });
    expect(ownOnly.space[1]!.learned).toBeNull();
    expect(ownOnly.switches).toEqual(new Map());
    expect(await skillStore.sourcesAt(at)).toEqual({ ...none, space: [ownSource] });
    expect(await skillStore.builtinSwitchesAt(at)).toEqual({
      org: new Map(),
      space: new Map([["diagrams", false]]),
    });
    // Nor is another org's space read as the org's.
    expect(await skillStore.skillsAt({ orgId, spaceId: elsewhere.id })).toEqual(none);
    expect(await skillStore.sourcesAt({ orgId, spaceId: elsewhere.id })).toEqual(none);

    // Both, each apart, with what the space set on the org's.
    const orgSource = await source({ orgId, spaceId: null }, "org");
    const shared = await written({ orgId, spaceId: null }, "alpha");
    const kept = await written({ orgId, spaceId: null }, "beta");
    await skillStore.setSpaceSource(space.id, orgSource.id, false);
    await skillStore.setSpaceSkill(space.id, shared.id, false);
    await skillStore.setSpaceSkill(elsewhere.id, kept.id, false);
    await skillStore.setOrgBuiltin(orgId, "charts", false);
    const sources = await skillStore.sourcesAt(at);
    expect(ids(sources.org)).toEqual([orgSource.id]);
    expect(ids(sources.space)).toEqual([ownSource.id]);
    expect(sources.switches).toEqual(new Map([[orgSource.id, false]]));
    const both = await skillStore.skillsAt(at);
    expect(names(both.org)).toEqual(["alpha", "beta"]);
    expect(names(both.space)).toEqual(["learned", "zeta"]);
    expect(both.switches).toEqual(new Map([[shared.id, false]]));
    expect(both.org).toEqual(await skillStore.inScope({ orgId, spaceId: null }));
    expect(both.space).toEqual(await skillStore.inScope(at));
    expect(await skillStore.builtinSwitchesAt(at)).toEqual({
      org: new Map([["charts", false]]),
      space: new Map([["diagrams", false]]),
    });
  });
});
