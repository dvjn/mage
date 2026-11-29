import { describe, expect, it } from "vite-plus/test";

import {
  accessIn,
  allows,
  archivedIn,
  archivedKnowing,
  memberSpaceIn,
  type Space,
  standingIn,
  type Surroundings,
} from "./service.ts";

function space(changes: Partial<Space> = {}): Space {
  const at = new Date("2026-01-01T00:00:00Z");
  return {
    id: "s1",
    orgId: "o1",
    kind: "shared",
    name: "Design",
    primary: false,
    defaultModel: null,
    defaultEffort: null,
    agentName: null,
    everyoneRole: null,
    createdBy: "u1",
    archivedAt: null,
    trashedAt: null,
    trashedBy: null,
    createdAt: at,
    updatedAt: at,
    ...changes,
  };
}

const own = space({ kind: "personal", primary: true, name: "Your space" });
const team = { kind: "team" as const };

function around(changes: Partial<Surroundings> = {}): Surroundings {
  return {
    org: team,
    settings: { memberSpaces: true },
    names: new Map(),
    staying: new Set(["u1"]),
    ...changes,
  };
}

describe("memberSpaceIn", () => {
  it("is a personal space of a team org only", () => {
    expect(memberSpaceIn(own, team)).toBe(true);
    expect(memberSpaceIn(own, { kind: "personal" })).toBe(false);
    expect(memberSpaceIn(own, null)).toBe(false);
    expect(memberSpaceIn(space(), team)).toBe(false);
  });
});

describe("archivedKnowing", () => {
  it("leaves shared spaces and personal orgs' spaces alone", () => {
    expect(archivedKnowing(space(), team, { memberSpaces: false }, false)).toBe(false);
    expect(archivedKnowing(own, { kind: "personal" }, { memberSpaces: false }, false)).toBe(false);
  });

  it("archives a member's space while the org does not allow them", () => {
    expect(archivedKnowing(own, team, { memberSpaces: false }, true)).toBe(true);
  });

  it("archives it while its person is not in the org, or is gone", () => {
    expect(archivedKnowing(own, team, { memberSpaces: true }, true)).toBe(false);
    expect(archivedKnowing(own, team, { memberSpaces: true }, false)).toBe(true);
    expect(archivedKnowing({ ...own, createdBy: null }, team, { memberSpaces: true }, true)).toBe(
      true,
    );
  });
});

describe("archivedIn", () => {
  it("reads whether its person stays from those known to", () => {
    expect(archivedIn(own, around())).toBe(false);
    expect(archivedIn(own, around({ staying: new Set() }))).toBe(true);
    expect(archivedIn(own, around({ settings: { memberSpaces: false } }))).toBe(true);
  });

  it("is not archived when no settings were needed for it", () => {
    expect(archivedIn(space(), around({ org: null, settings: null }))).toBe(false);
  });
});

describe("standingIn and allows", () => {
  const member = { userId: "u1", orgId: "o1", role: "member" as const };
  const owner = { userId: "u2", orgId: "o1", role: "owner" as const };

  it("lets an archived space's person only read and clear it out", () => {
    const stands = standingIn(own, "owner", around({ staying: new Set() }));
    expect(stands).toEqual({ role: "owner", archived: true });
    expect(allows(member, own, stands, "read")).toBe(true);
    expect(allows(member, own, stands, "remove")).toBe(true);
    expect(allows(member, own, stands, "message")).toBe(false);
    expect(allows(member, own, stands, "manage")).toBe(false);
  });

  it("lets a team org's owners manage shared spaces without reading them", () => {
    const stands = standingIn(space(), null, around());
    expect(allows(owner, space(), stands, "manage")).toBe(true);
    expect(allows(owner, space(), stands, "read")).toBe(false);
    expect(allows(member, space(), stands, "manage")).toBe(false);
  });
});

describe("accessIn", () => {
  const stands = { role: "messager" as const, archived: false };

  it("names another's space for its person as known, or a former member", () => {
    const named = { names: new Map([["u1", "Ada"]]) };
    expect(accessIn({ userId: "u2", orgId: "o1" }, own, stands, named, true).name).toBe(
      "Ada's Space",
    );
    expect(
      accessIn({ userId: "u2", orgId: "o1" }, own, stands, { names: new Map() }, true).name,
    ).toBe("A former member's Space");
    expect(accessIn({ userId: "u1", orgId: "o1" }, own, stands, named, true).name).toBe(
      "Personal Space",
    );
  });

  it("tells what the role allows, attaching only where posting and files are allowed", () => {
    const shown = accessIn(
      { userId: "u2", orgId: "o1" },
      space(),
      stands,
      { names: new Map() },
      true,
    );
    expect(shown).toMatchObject({
      name: "Design",
      role: "messager",
      post: true,
      attach: true,
      manage: false,
      remove: false,
      hear: true,
      archived: false,
    });
    expect(
      accessIn({ userId: "u2", orgId: "o1" }, space(), stands, { names: new Map() }, false).attach,
    ).toBe(false);
  });
});
