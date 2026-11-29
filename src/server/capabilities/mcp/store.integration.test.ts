import { describe, expect, it } from "vite-plus/test";

import { agentThread } from "@/server/app/testing/agent-thread.ts";

import { createMcpServerStore } from "./store.ts";

describe("the MCP servers a space reaches", () => {
  it("are the org's, the space's own and its settings for the org's, read apart from another org's", async () => {
    const { db, signUp, yourSpace, ada, space } = await agentThread();
    const servers = createMcpServerStore(db);
    const add = (orgId: string, spaceId: string | null, name: string, createdBy: string) =>
      servers.create({
        orgId,
        spaceId,
        name,
        slug: name.toLowerCase(),
        url: `https://${name.toLowerCase()}.example/mcp`,
        authKind: "none",
        credentials: "shared",
        settings: {},
        createdBy,
      });
    const at = { orgId: ada.orgId, spaceId: space.id };
    const ids = async () => {
      const { org, own, inSpace } = await servers.reachableFrom(at);
      const names = (list: { name: string }[]) => list.map((one) => one.name).toSorted();
      return { org: names(org), own: names(own), inSpace };
    };
    expect(await ids()).toEqual({ org: [], own: [], inSpace: new Map() });

    // Another org's servers and settings, for itself and its space, are not read.
    const bob = await signUp("Bob Kahn", "bob@example.com");
    const elsewhere = await yourSpace(bob.cookie);
    const theirs = await add(bob.orgId, null, "Theirs", bob.userId);
    await add(bob.orgId, elsewhere.id, "Their own", bob.userId);
    await servers.setInSpace(elsewhere.id, theirs.id, false);
    expect(await ids()).toEqual({ org: [], own: [], inSpace: new Map() });

    // The space's own alone.
    const own = await add(ada.orgId, space.id, "Own", ada.userId);
    expect(await ids()).toEqual({ org: [], own: ["Own"], inSpace: new Map() });
    expect((await servers.reachableFrom(at)).own).toEqual([await servers.find(own.id)]);

    // The org's alone, for another of its spaces than the one that has its own.
    const notes = await add(ada.orgId, null, "Notes", ada.userId);
    const mail = await add(ada.orgId, null, "Mail", ada.userId);
    expect(await servers.reachableFrom({ orgId: ada.orgId, spaceId: "another" })).toEqual({
      // In the order of their ids, as the org's alone are read.
      org: await servers.inOrg(ada.orgId),
      own: [],
      inSpace: new Map(),
    });

    // Both, each apart; nor is another org's space read as the org's.
    expect(await ids()).toEqual({ org: ["Mail", "Notes"], own: ["Own"], inSpace: new Map() });
    expect(await servers.reachableFrom({ orgId: ada.orgId, spaceId: elsewhere.id })).toMatchObject({
      own: [],
      inSpace: new Map(),
    });

    // The space turns one of the org's off, and sets another on.
    await servers.setInSpace(space.id, notes.id, false);
    expect(await ids()).toEqual({
      org: ["Mail", "Notes"],
      own: ["Own"],
      inSpace: new Map([[notes.id, false]]),
    });
    await servers.setInSpace(space.id, mail.id, true);
    expect((await ids()).inSpace).toEqual(
      new Map([
        [notes.id, false],
        [mail.id, true],
      ]),
    );
  });
});
