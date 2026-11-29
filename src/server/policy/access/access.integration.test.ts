import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vite-plus/test";

import * as schema from "@/server/app/schema.ts";
import type { Thread } from "@/server/journal/thread/index.ts";
import { setup } from "@/server/app/testing/workspace.ts";

type Workspace = ReturnType<typeof setup>;
type Person = { userId: string; orgId: string; cookie: string; role?: "owner" | "member" };

// Ada's space with a thread; Alan its messager and Grace its viewer; Hedy and Joan from orgs of
// their own, let in as guests by link; Dee in no relation to it at all.
async function arranged() {
  const t = setup();
  const ada = await t.signUp("Ada Lovelace", "ada@example.com");
  const space = await t.yourSpace(ada.cookie);
  const thread = await t.createThread(ada.cookie, space.id, "// Engines");
  const alan = await t.join(
    await t.signUp("Alan Turing", "alan@example.com"),
    space.id,
    "messager",
  );
  const grace = await t.join(
    await t.signUp("Grace Hopper", "grace@example.com"),
    space.id,
    "viewer",
  );
  const hedy = await t.signUp("Hedy Lamarr", "hedy@example.com");
  const joan = await t.signUp("Joan Clarke", "joan@example.com");
  const dee = await t.signUp("Dee Dee", "dee@example.com");
  await letIn(t, ada, thread.id, hedy, "message");
  await letIn(t, ada, thread.id, joan, "view");
  const found = (await t.threadStore.find(thread.id))!;
  return { ...t, ada, alan, grace, hedy, joan, dee, space, thread: found };
}

async function letIn(t: Workspace, by: Person, threadId: string, guest: Person, role: string) {
  const res = await t.api("POST", `/threads/${threadId}/invites`, by.cookie, {
    accessFor: "1d",
    role,
  });
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  const accepted = await t.api("POST", "/invites/accept", guest.cookie, {
    token: url.split("/invite/")[1],
  });
  expect(accepted.status).toBe(200);
}

const ACTIONS = ["read", "post", "arrange", "share", "rewrite", "delete", "move"] as const;

// What the reader may do, and what requiring each action answers.
async function answers(t: Awaited<ReturnType<typeof arranged>>, who: Person) {
  const principal = { ...who, role: who.role ?? "member" } as never;
  const reader = await t.access.reader(principal, t.thread);
  const statuses: Record<string, number> = {};
  for (const action of ACTIONS) {
    try {
      await t.access.require(principal, t.thread.id, action);
      statuses[action] = 200;
    } catch (err) {
      statuses[action] = (err as { status: number }).status;
    }
  }
  return {
    via: reader.via?.via ?? null,
    can: ACTIONS.filter((action) => reader.can(action)),
    statuses,
  };
}

describe("a reader", () => {
  it("of a member acts as their role in the space allows", async () => {
    const t = await arranged();
    expect(await answers(t, { ...t.ada, role: "owner" })).toEqual({
      via: "space",
      can: [...ACTIONS],
      statuses: {
        read: 200,
        post: 200,
        arrange: 200,
        share: 200,
        rewrite: 200,
        delete: 200,
        move: 200,
      },
    });
    expect(await answers(t, t.alan)).toEqual({
      via: "space",
      can: ["read", "post", "arrange", "share"],
      statuses: {
        read: 200,
        post: 200,
        arrange: 200,
        share: 200,
        rewrite: 403,
        delete: 403,
        move: 403,
      },
    });
    expect(await answers(t, t.grace)).toEqual({
      via: "space",
      can: ["read"],
      statuses: {
        read: 200,
        post: 403,
        arrange: 403,
        share: 403,
        rewrite: 403,
        delete: 403,
        move: 403,
      },
    });
  });

  it("of a guest reads, and posts only with a role to message", async () => {
    const t = await arranged();
    expect(await answers(t, t.hedy)).toEqual({
      via: "guest",
      can: ["read", "post"],
      statuses: {
        read: 200,
        post: 200,
        arrange: 403,
        share: 403,
        rewrite: 403,
        delete: 403,
        move: 403,
      },
    });
    expect(await answers(t, t.joan)).toEqual({
      via: "guest",
      can: ["read"],
      statuses: {
        read: 200,
        post: 403,
        arrange: 403,
        share: 403,
        rewrite: 403,
        delete: 403,
        move: 403,
      },
    });
  });

  it("of a guest whose access ended is told so, and a stranger finds nothing", async () => {
    const t = await arranged();
    await t.db.execute(
      sql`update thread_guest set access_until = ${new Date(Date.now() - 1000)} where user_id = ${t.hedy.userId}`,
    );
    const ended = await answers(t, t.hedy);
    expect(ended).toMatchObject({ via: null, can: [] });
    expect(Object.values(ended.statuses)).toEqual(ACTIONS.map(() => 410));
    expect((await t.access.reader(t.hedy as never, t.thread)).ended).toBe(true);
    const stranger = await answers(t, t.dee);
    expect(stranger).toMatchObject({ via: null, can: [] });
    expect(Object.values(stranger.statuses)).toEqual(ACTIONS.map(() => 404));
  });

  it("of anyone but a member finds nothing in a space in trash", async () => {
    const t = await arranged();
    await t.spaceStore.trash(t.space.id, t.ada.userId, new Date());
    for (const who of [t.alan, t.hedy]) {
      const gone = await answers(t, who);
      expect(gone).toMatchObject({ via: null, can: [] });
      expect(Object.values(gone.statuses)).toEqual(ACTIONS.map(() => 404));
    }
  });

  it("of an org member reads a thread shared with the org at the role it is shared with", async () => {
    const t = await arranged();
    await t.db.execute(sql`update thread set org_access = 'view' where id = ${t.thread.id}`);
    const member = await t.join(
      await t.signUp("Mary Sue", "mary@example.com"),
      t.space.id,
      "viewer",
    );
    await t.db.execute(
      sql`delete from space_member where space_id = ${t.space.id} and subject_id = ${member.userId}`,
    );
    expect(await answers(t, member)).toMatchObject({ via: "guest", can: ["read"] });
  });
});

// Someone made a member of Ada's org, with no role in her space.
async function orgMember(t: Workspace, ada: Person, name: string, email: string) {
  const user = await t.signUp(name, email);
  await t.db.insert(schema.member).values({
    id: ulid(),
    organizationId: ada.orgId,
    userId: user.userId,
    role: "member",
    directRole: "member",
    createdAt: new Date(),
  });
  return { ...user, orgId: ada.orgId };
}

// A directory group linked to the org, with these people active in it.
async function groupOf(t: Workspace, orgId: string, name: string, people: Person[]) {
  const ids: string[] = [];
  for (const person of people) {
    const found = (await t.directory.user(person.userId))!;
    ids.push(await t.scim.createUser({ name: found.name, email: found.email }));
  }
  const groupId = await t.scim.createGroup(name, ids);
  await t.db.insert(schema.orgGroup).values({ organizationId: orgId, groupId, role: "member" });
  return groupId;
}

// Who of the people may take each action, as `allowedAmong` answers from the scope of the one
// reading, checked against asking `can` of each of them in the thread's org.
async function among(
  t: Workspace,
  reading: Person,
  thread: Thread,
  people: Record<string, Person>,
) {
  const scope = await t.access.reader({ ...reading, role: reading.role ?? "member" }, thread);
  const orgId = scope.space!.orgId;
  const names = new Map(Object.entries(people).map(([name, who]) => [who.userId, name]));
  const ids = [...names.keys()];
  const answered: Record<string, string[]> = {};
  for (const action of ACTIONS) {
    const allowed = await t.access.allowedAmong(scope, ids, action);
    const each = [];
    for (const userId of ids) {
      if (await t.access.can({ userId, orgId }, thread, action)) each.push(userId);
    }
    expect([...allowed].sort()).toEqual(each.sort());
    answered[action] = each.map((id) => names.get(id)!).sort();
  }
  return answered;
}

describe("those allowed among people", () => {
  it("are whom asking each of them would allow: members, guests, the org and strangers", async () => {
    const t = await arranged();
    const kay = await t.signUp("Kay Ellis", "kay@example.com");
    await letIn(t, t.ada, t.thread.id, kay, "message");
    await t.db.execute(
      sql`update thread_guest set access_until = ${new Date(Date.now() - 1000)} where user_id = ${kay.userId}`,
    );
    const edsger = await orgMember(t, t.ada, "Edsger Dijkstra", "e@example.com");
    const looms = await groupOf(t, t.ada.orgId, "Looms", [edsger]);
    const given = await t.api("POST", `/threads/${t.thread.id}/group-guests`, t.ada.cookie, {
      groupId: looms,
      accessFor: "1d",
      role: "message",
    });
    expect(given.status).toBe(200);
    const donald = await orgMember(t, t.ada, "Donald Knuth", "d@example.com");
    const cards = await groupOf(t, t.ada.orgId, "Cards", [donald]);
    await t.db.insert(schema.spaceMember).values({
      spaceId: t.space.id,
      subjectKind: "group",
      subjectId: cards,
      role: "messager",
      source: "direct",
    });
    const mary = await orgMember(t, t.ada, "Mary Sue", "mary@example.com");
    await t.db.execute(sql`update thread set org_access = 'view' where id = ${t.thread.id}`);
    const thread = (await t.threadStore.find(t.thread.id))!;
    const all = {
      ada: t.ada,
      alan: t.alan,
      grace: t.grace,
      hedy: t.hedy,
      joan: t.joan,
      dee: t.dee,
      kay,
      edsger,
      donald,
      mary,
    };

    const answered = await among(t, t.ada, thread, all);
    expect(answered).toEqual({
      read: ["ada", "alan", "donald", "edsger", "grace", "hedy", "joan", "mary"],
      post: ["ada", "alan", "donald", "edsger", "hedy"],
      arrange: ["ada", "alan", "donald"],
      share: ["ada", "alan", "donald"],
      rewrite: ["ada"],
      delete: ["ada"],
      move: ["ada"],
    });
    // The scope of anyone before the thread answers alike.
    expect(await among(t, t.hedy, thread, all)).toEqual(answered);
    expect(
      [...(await t.directory.users([t.ada.userId, kay.userId, "nobody"])).keys()].sort(),
    ).toEqual([t.ada.userId, kay.userId].sort());
    expect(await t.access.allowedAmong(await t.access.reader(t.ada, thread), [], "read")).toEqual(
      new Set(),
    );

    // Taking the thread back from the org leaves Mary out.
    await t.db.execute(sql`update thread set org_access = 'none' where id = ${t.thread.id}`);
    const unshared = (await t.threadStore.find(t.thread.id))!;
    expect((await among(t, t.ada, unshared, all)).read).not.toContain("mary");
  });

  it("are whom asking each would allow in a team's shared space, an archived one and one in trash", async () => {
    const t = await arranged();
    const team = await t.api("POST", "/orgs", t.ada.cookie, { name: "Analytical Engines" });
    const { orgId } = (await team.json()) as { orgId: string };
    const owner = { ...t.ada, orgId, role: "owner" as const };
    const as = (who: Person, method: string, path: string, body?: object) =>
      t.api(method, path, who.cookie, body, orgId);
    const invited = await as(owner, "POST", "/org/invites", {
      email: "grace@example.com",
      role: "member",
    });
    const { url } = (await invited.json()) as { url: string };
    const joined = await t.api("POST", "/org-invites/accept", t.grace.cookie, {
      token: url.split("/join/")[1],
    });
    expect(joined.status).toBe(200);
    const grace = { ...t.grace, orgId };
    const allow = async (memberSpaces: boolean) =>
      expect((await as(owner, "PATCH", "/org/settings", { memberSpaces })).status).toBe(200);
    await allow(true);

    // Ada's shared space, open to everyone in the org to read.
    const shared = (await (await as(owner, "POST", "/spaces", { name: "Engines" })).json()) as {
      id: string;
    };
    await t.db.execute(sql`update space set everyone_role = 'viewer' where id = ${shared.id}`);
    const sharedThread = (await (
      await as(owner, "POST", `/spaces/${shared.id}/threads`, {})
    ).json()) as { id: string };
    const people = { ada: owner, grace, hedy: t.hedy, dee: t.dee };
    expect(await among(t, owner, (await t.threadStore.find(sharedThread.id))!, people)).toEqual({
      read: ["ada", "grace"],
      post: ["ada"],
      arrange: ["ada"],
      share: ["ada"],
      rewrite: ["ada"],
      delete: ["ada"],
      move: ["ada"],
    });

    // Grace's own space, with Hedy her guest, archived once members' own spaces are turned off.
    const mine = (await (await as(grace, "POST", "/spaces/mine")).json()) as { id: string };
    const made = (await (await as(grace, "POST", `/spaces/${mine.id}/threads`, {})).json()) as {
      id: string;
    };
    const link = await as(grace, "POST", `/threads/${made.id}/invites`, {
      accessFor: "1d",
      role: "message",
    });
    const token = ((await link.json()) as { url: string }).url.split("/invite/")[1];
    expect((await t.api("POST", "/invites/accept", t.hedy.cookie, { token })).status).toBe(200);
    const stored = async () => (await t.threadStore.find(made.id))!;
    expect((await among(t, grace, await stored(), people)).post).toEqual(["grace", "hedy"]);
    await allow(false);
    expect(await among(t, grace, await stored(), people)).toEqual({
      read: ["grace", "hedy"],
      post: [],
      arrange: [],
      share: [],
      rewrite: [],
      delete: ["grace"],
      move: ["grace"],
    });

    await t.spaceStore.trash(mine.id, grace.userId, new Date());
    expect((await among(t, owner, await stored(), people)).read).toEqual([]);
  });
});

describe("what the agent's run stands on", () => {
  it("is the thread's space, org and settings, archived as the space's standing says, and nothing once the space is gone", async () => {
    const t = await arranged();
    const team = await t.api("POST", "/orgs", t.ada.cookie, { name: "Analytical Engines" });
    const { orgId } = (await team.json()) as { orgId: string };
    const owner = { ...t.ada, orgId, role: "owner" as const };
    const as = (method: string, path: string, body?: object) =>
      t.api(method, path, owner.cookie, body, orgId);
    const allow = async (memberSpaces: boolean) =>
      expect((await as("PATCH", "/org/settings", { memberSpaces })).status).toBe(200);
    await allow(true);
    const mine = (await (await as("POST", "/spaces/mine")).json()) as { id: string };
    const made = (await (await as("POST", `/spaces/${mine.id}/threads`, {})).json()) as {
      id: string;
    };
    const thread = (await t.threadStore.find(made.id))!;
    const scope = async () => (await t.access.agentScope(thread))!;
    // Where the agent may run, as the spaces' own rule has it.
    const runs = async () => {
      const read = await scope();
      const ruled = await t.spaces.runsIn((await t.spaceStore.find(mine.id))!);
      expect(!read.space.trashedAt && !read.archived).toBe(ruled);
      return ruled;
    };

    expect(await scope()).toMatchObject({
      thread: { id: thread.id },
      space: { id: mine.id, orgId },
      org: { id: orgId },
      settings: { memberSpaces: true },
      archived: false,
    });
    expect(await runs()).toBe(true);
    await allow(false);
    expect((await scope()).archived).toBe(true);
    expect(await runs()).toBe(false);
    await allow(true);
    await t.spaceStore.trash(mine.id, owner.userId, new Date());
    expect(await runs()).toBe(false);
    await t.spaceStore.delete(mine.id);
    expect(await t.access.agentScope(thread)).toBeNull();
  });
});
