import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { createCipher } from "@/server/kernel/cipher.ts";
import * as schema from "@/server/schema.ts";
import { addHost, fakeHosts, HOST_KEY, host, keypairs, seedHost } from "@/server/testing/hosts.ts";
import { TEST_SSH_PRIVATE_KEY, TEST_SSH_PUBLIC_KEY, testHost } from "@/server/testing/ssh.ts";
import { setup } from "@/server/testing/workspace.ts";
import type {
  DraftAccess,
  EnvironmentHost,
  EnvironmentHostList,
  HostDraft,
} from "@/shared/environments.ts";

async function withHosts() {
  const fake = fakeHosts();
  const workspace = setup({}, { hosts: { adapter: fake.adapter, keypairs } });
  const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
  async function add(
    fields: ReturnType<typeof host> & { workspaceFolder?: string },
    who: { cookie: string } = ada,
    path = "/org/environment-hosts",
  ) {
    const res = await addHost(workspace.api, who.cookie, fields, path);
    return { status: res.status, body: (await res.json()) as EnvironmentHost & { error: string } };
  }
  async function check(id: string, who: { cookie: string } = ada) {
    const res = await workspace.api("POST", `/environment-hosts/${id}/check`, who.cookie);
    return { status: res.status, body: (await res.json()) as EnvironmentHost };
  }
  async function list(path: string, who: { cookie: string } = ada) {
    const res = await workspace.api("GET", path, who.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as EnvironmentHostList;
  }
  // A saved host never checked, of Ada's org or of a space of it.
  const seeded = (fields: ReturnType<typeof host>, spaceId?: string) =>
    seedHost(workspace.app, "ada@example.com", fields, spaceId);
  return { ...workspace, fake, ada, add, check, list, seeded };
}

async function withDrafts() {
  const hosts = await withHosts();
  async function start(body: object, who: { cookie: string } = hosts.ada, at = "/org") {
    const res = await hosts.api("POST", `${at}/environment-host-drafts`, who.cookie, body);
    return { status: res.status, body: (await res.json()) as HostDraft & { error: string } };
  }
  async function checkDraft(id: string, who: { cookie: string } = hosts.ada) {
    const res = await hosts.api("POST", `/environment-host-drafts/${id}/check`, who.cookie);
    return { status: res.status, body: (await res.json()) as DraftAccess };
  }
  async function commit(body: object, who: { cookie: string } = hosts.ada, at = "/org") {
    const res = await hosts.api("POST", `${at}/environment-hosts`, who.cookie, body);
    return { status: res.status, body: (await res.json()) as EnvironmentHost & { error: string } };
  }
  const where = { address: "box.internal", port: 22, login: "admin" };
  return { ...hosts, start, checkDraft, commit, where };
}

describe("an org's hosts", () => {
  it("are added by its owners once access works, with a key Mage made, sealed", async () => {
    const { add, list, ada, signUp, join, yourSpace, api, db } = await withHosts();
    const { status, body } = await add(host("build"));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      name: "build",
      description: "build box",
      spaceId: null,
      port: 22,
      login: "admin",
      status: "ready",
      canInstallKey: false,
      publicKey: expect.stringMatching(/^ssh-ed25519 public-/),
    });
    expect(JSON.stringify(body)).not.toContain("private-key");
    expect(await list("/org/environment-hosts")).toEqual({ org: [], own: [body], canManage: true });

    const [row] = await db.select().from(schema.environmentHost);
    const cipher = createCipher({ version: 1, key: Buffer.alloc(32, 7) });
    const sealed = { keyVersion: row!.keyVersion, data: row!.sealedKey };
    expect(row!.sealedKey.toString("latin1")).not.toContain("private-key");
    expect(row!.hostKey).toBe(HOST_KEY);
    expect(cipher.open(sealed, `environment_host:${body.id}`).toString()).toMatch(/^private-key-/);
    expect(() => cipher.open(sealed, "environment_host:other")).toThrow();
    expect(await db.select().from(schema.environmentHostDraft)).toEqual([]);

    const space = await yourSpace(ada.cookie);
    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      space.id,
      "messager",
    );
    expect((await add(host("mine"), grace)).status).toBe(403);
    expect((await api("DELETE", `/environment-hosts/${body.id}`, grace.cookie)).status).toBe(403);
    expect((await list("/org/environment-hosts", grace)).canManage).toBe(false);

    const stranger = await signUp("Alan Turing", "alan@example.com");
    expect((await api("POST", `/environment-hosts/${body.id}/check`, stranger.cookie)).status).toBe(
      404,
    );
  });

  it("refuse a name the org has already, whatever its case", async () => {
    const { add, ada, createSpace } = await withHosts();
    expect((await add(host("build"))).status).toBe(200);
    expect(await add(host("Build"))).toMatchObject({
      status: 409,
      body: { error: "A host named Build is already here", field: "name" },
    });
    const lab = await createSpace(ada.cookie, "Lab");
    expect((await add(host("BUILD"), ada, `/spaces/${lab.id}/environment-hosts`)).status).toBe(409);
    expect(await add({ ...host("x"), login: "Root!" })).toMatchObject({
      status: 400,
      body: { field: "login" },
    });
  });

  it("are checked once saved: ready with the host key pinned, failed with why", async () => {
    const { seeded, check, fake, db } = await withHosts();
    const good = await seeded(host("build"));
    expect((await check(good.id)).body).toMatchObject({ status: "ready", error: null });
    const pinned = async () =>
      (
        await db.select().from(schema.environmentHost).where(eq(schema.environmentHost.id, good.id))
      )[0]!.hostKey;
    expect(await pinned()).toBe(HOST_KEY);

    fake.state.hostKey = "ssh-ed25519 AAAAother";
    expect((await check(good.id)).body).toMatchObject({
      status: "failed",
      error: "The host key changed",
    });
    expect(await pinned()).toBe(HOST_KEY);

    const bare = await seeded(host("bare", "bare"));
    expect((await check(bare.id)).body).toMatchObject({
      status: "failed",
      error: "The host has no timeout",
    });
    const closed = await seeded(host("closed", "admin", 1));
    expect((await check(closed.id)).body).toMatchObject({
      status: "failed",
      error: "The host is unreachable",
      checkedAt: expect.any(String),
    });
  });

  it("are removed", async () => {
    const { add, list, api, ada } = await withHosts();
    const { body } = await add(host("build"));
    expect((await api("DELETE", `/environment-hosts/${body.id}`, ada.cookie)).status).toBe(200);
    expect((await list("/org/environment-hosts")).own).toEqual([]);
  });
});

describe("a host's workspace folder", () => {
  it("is ~/agent-workspaces unless given, and kept as given without a trailing slash", async () => {
    const { add, db } = await withHosts();
    expect((await add(host("build"))).body).toMatchObject({
      status: "ready",
      workspaceFolder: "~/agent-workspaces",
    });
    const custom = await add({ ...host("lab"), workspaceFolder: " /srv/agents/ " });
    expect(custom.body).toMatchObject({ status: "ready", workspaceFolder: "/srv/agents" });
    const rows = await db.select().from(schema.environmentHost);
    expect(rows.map((row) => row.workspaceFolder).sort()).toEqual([
      "/srv/agents",
      "~/agent-workspaces",
    ]);
  });

  it("refuses a path not from / or ~/, with .., or with characters a shell reads", async () => {
    const { start, where, api, ada, add } = await withDrafts();
    const { body: added } = await add(host("build"));
    for (const workspaceFolder of [
      "agents",
      "~agents",
      "~root/agents",
      "/",
      "~/",
      "/srv/../etc",
      "~/..",
      "/srv/a b",
      "/srv/$(id)",
      "/srv/a;rm",
      "/srv/`id`",
      "/srv/a\nb",
      "/srv/'a'",
      `/${"a".repeat(255)}`,
    ]) {
      expect(await start({ ...where, workspaceFolder }), workspaceFolder).toMatchObject({
        status: 400,
        body: { field: "workspaceFolder" },
      });
      const changed = await api("PATCH", `/environment-hosts/${added.id}`, ada.cookie, {
        workspaceFolder,
      });
      expect(changed.status, workspaceFolder).toBe(400);
    }
  });

  it("fails the access check by name when the login user cannot make or write it", async () => {
    const { start, checkDraft, where } = await withDrafts();
    const draft = (await start({ ...where, workspaceFolder: "/root/agents" })).body;
    expect((await checkDraft(draft.id)).body).toEqual({
      ok: false,
      error: "admin cannot create or write /root/agents",
    });
  });

  it("is changed by those who manage the host, which is checked there again", async () => {
    const { add, api, ada, signUp, join, yourSpace, list } = await withHosts();
    const { body } = await add(host("build"));
    const change = (workspaceFolder: string, who: { cookie: string } = ada) =>
      api("PATCH", `/environment-hosts/${body.id}`, who.cookie, { workspaceFolder });
    const failed = await change("/root/agents");
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({
      workspaceFolder: "/root/agents",
      status: "failed",
      error: "admin cannot create or write /root/agents",
    });
    const fixed = await change("~/work/agents");
    expect(await fixed.json()).toMatchObject({
      workspaceFolder: "~/work/agents",
      status: "ready",
      error: null,
    });
    expect((await list("/org/environment-hosts")).own[0]).toMatchObject({
      workspaceFolder: "~/work/agents",
    });

    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      (await yourSpace(ada.cookie)).id,
      "messager",
    );
    expect((await change("/srv/agents", grace)).status).toBe(403);
  });
});

describe("a host being added", () => {
  it("is reached for its host key, an address that does not answer refused at the address", async () => {
    const { start, where } = await withDrafts();
    expect(await start({ ...where, port: 1 })).toMatchObject({
      status: 502,
      body: { error: "The host is unreachable", field: "address" },
    });
    expect(await start(where)).toMatchObject({
      status: 200,
      body: {
        id: expect.any(String),
        hostKey: HOST_KEY,
        fingerprint: expect.stringMatching(/^SHA256:[A-Za-z0-9+/]+$/),
        publicKey: expect.stringMatching(/^ssh-ed25519 public-/),
        canInstallKey: true,
      },
    });
  });

  it("is added only once access works, at the host key it was reached with", async () => {
    const { start, checkDraft, commit, where, fake, db } = await withDrafts();
    const bare = (await start({ ...where, login: "bare" })).body;
    expect((await checkDraft(bare.id)).body).toEqual({
      ok: false,
      error: "The host has no timeout",
    });
    expect(await commit({ draftId: bare.id, name: "bare" })).toMatchObject({
      status: 409,
      body: { error: "Check access first" },
    });

    const draft = (await start(where)).body;
    fake.state.hostKey = "ssh-ed25519 AAAAother";
    expect((await checkDraft(draft.id)).body).toEqual({ ok: false, error: "The host key changed" });
    fake.state.hostKey = HOST_KEY;
    expect((await checkDraft(draft.id)).body).toEqual({ ok: true, error: null });
    const added = await commit({ draftId: draft.id, name: "build" });
    expect(added.body).toMatchObject({ status: "ready", publicKey: draft.publicKey });
    expect((await db.select().from(schema.environmentHost))[0]!.hostKey).toBe(HOST_KEY);
    expect((await commit({ draftId: draft.id, name: "again" })).status).toBe(404);
  });

  it("is held for the one adding it, where they add it, until it expires", async () => {
    const { start, checkDraft, commit, where, ada, signUp, createSpace, db } = await withDrafts();
    const draft = (await start(where)).body;
    const alan = await signUp("Alan Turing", "alan@example.com");
    expect((await checkDraft(draft.id, alan)).status).toBe(404);

    await checkDraft(draft.id);
    const lab = await createSpace(ada.cookie, "Lab");
    expect((await commit({ draftId: draft.id, name: "b" }, ada, `/spaces/${lab.id}`)).status).toBe(
      404,
    );

    await db.update(schema.environmentHostDraft).set({ expiresAt: new Date(0) });
    expect((await checkDraft(draft.id)).status).toBe(404);
    // Starting another clears the expired.
    await start(where);
    expect(await db.select().from(schema.environmentHostDraft)).toHaveLength(1);
  });

  it("has its key installed with the password, refused at the password, which is kept nowhere", async () => {
    const { start, checkDraft, commit, where, fake, api, ada, db } = await withDrafts();
    fake.state.keyInstalled = false;
    const draft = (await start(where)).body;
    expect((await checkDraft(draft.id)).body).toEqual({
      ok: false,
      error: "The host refused the key",
    });
    const install = (password: string) =>
      api("POST", `/environment-host-drafts/${draft.id}/install-key`, ada.cookie, { password });
    const refused = await install("wrong-password");
    expect(refused.status).toBe(502);
    expect(await refused.json()).toEqual({
      error: "The host refused the password",
      field: "password",
    });
    const installed = await install("right-password");
    expect(await installed.json()).toEqual({ ok: true, error: null });
    expect(fake.state.installs).toEqual([{ login: "admin", publicKey: draft.publicKey }]);
    expect(JSON.stringify(await db.select().from(schema.environmentHostDraft))).not.toContain(
      "right-password",
    );
    expect((await commit({ draftId: draft.id, name: "build" })).body.status).toBe("ready");
  });
});

describe("installing a saved host's key with a password", () => {
  async function withKeyless() {
    const hosts = await withHosts();
    hosts.fake.state.keyInstalled = false;
    async function install(id: string, body: object, who: { cookie: string } = hosts.ada) {
      const res = await hosts.api("POST", `/environment-hosts/${id}/install-key`, who.cookie, body);
      const text = await res.text();
      return { status: res.status, text, body: JSON.parse(text) as EnvironmentHost };
    }
    return { ...hosts, install };
  }
  const row = async (db: Awaited<ReturnType<typeof withHosts>>["db"]) =>
    (await db.select().from(schema.environmentHost))[0]!;

  it("installs the key, then checks with it, and the password is kept nowhere", async () => {
    const { seeded, check, install, fake, db, list } = await withKeyless();
    const { id } = await seeded(host("build"));
    const failed = (await check(id)).body;
    expect(failed).toMatchObject({ status: "failed", canInstallKey: true });

    const { status, text, body } = await install(id, { password: "right-password" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "ready", error: null, canInstallKey: false });
    const [listed] = (await list("/org/environment-hosts")).own;
    expect(fake.state.installs).toEqual([{ login: "admin", publicKey: listed!.publicKey }]);
    expect((await row(db)).hostKey).toBe(HOST_KEY);
    expect(text).not.toContain("right-password");
    expect(JSON.stringify(await row(db))).not.toContain("right-password");
    // Once it works, there is nothing to install.
    expect((await install(id, { password: "right-password" })).status).toBe(409);
  });

  it("a refused password leaves the host as it was", async () => {
    const { seeded, check, install, db } = await withKeyless();
    const { id } = await seeded(host("build"));
    await check(id);
    const before = await row(db);
    const { status, text } = await install(id, { password: "wrong-password" });
    expect(status).toBe(502);
    expect(JSON.parse(text)).toEqual({ error: "The host refused the password" });
    expect(text).not.toContain("wrong-password");
    expect(await row(db)).toEqual(before);
  });

  it("a key installed on a host without a tool the tools need fails the check that follows", async () => {
    const { seeded, install } = await withKeyless();
    const bare = await seeded(host("bare", "bare"));
    expect((await install(bare.id, { password: "right-password" })).body).toMatchObject({
      status: "failed",
      error: "The host has no timeout",
      canInstallKey: true,
    });
  });

  it("is for those who manage the host, with a password", async () => {
    const { seeded, install, ada, signUp, join, yourSpace, createSpace } = await withKeyless();
    const org = await seeded(host("build"));
    const space = await yourSpace(ada.cookie);
    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      space.id,
      "messager",
    );
    expect((await install(org.id, { password: "right-password" }, grace)).status).toBe(403);

    const lab = await createSpace(ada.cookie, "Lab");
    const own = await seeded(host("lab"), lab.id);
    const alan = await join(await signUp("Alan Turing", "alan@example.com"), lab.id, "messager");
    expect((await install(own.id, { password: "right-password" }, alan)).status).toBe(403);

    const stranger = await signUp("Edsger Dijkstra", "edsger@example.com");
    expect((await install(org.id, { password: "right-password" }, stranger)).status).toBe(404);

    expect((await install(org.id, { password: "" })).status).toBe(400);
    expect((await install(org.id, {})).status).toBe(400);
  });
});

describe("a space's hosts", () => {
  it("are added by its managers and listed after the org's, which they cannot change", async () => {
    const { add, list, check, ada, signUp, join, createSpace } = await withHosts();
    const org = (await add(host("shared"))).body;
    const lab = await createSpace(ada.cookie, "Lab");
    const grace = await join(await signUp("Grace Hopper", "grace@example.com"), lab.id, "owner");
    const alan = await join(await signUp("Alan Turing", "alan@example.com"), lab.id, "messager");
    const path = `/spaces/${lab.id}/environment-hosts`;

    expect((await add(host("lab"), alan, path)).status).toBe(403);
    const { status, body } = await add(host("lab"), grace, path);
    expect(status).toBe(200);
    expect(body).toMatchObject({ spaceId: lab.id, status: "ready" });
    expect((await check(body.id, grace)).body.status).toBe("ready");
    expect((await check(org.id, grace)).status).toBe(403);

    expect(await list(path, grace)).toEqual({
      org: [org],
      own: [{ ...body, checkedAt: expect.any(String) }],
      canManage: true,
    });
    expect((await list(path, alan)).canManage).toBe(false);
  });
});

describe.skipIf(!process.env.TEST_SSH_URL)("a host on a real sshd", () => {
  it("is added ready with the key Mage made for it", async () => {
    const target = testHost();
    const workspace = setup(
      {},
      {
        hosts: {
          keypairs: () => ({ privateKey: TEST_SSH_PRIVATE_KEY, publicKey: TEST_SSH_PUBLIC_KEY }),
        },
      },
    );
    const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
    const added = await addHost(workspace.api, ada.cookie, {
      name: "sshd",
      description: "",
      address: target.address,
      port: target.port,
      login: target.login,
    });
    expect(await added.json()).toMatchObject({ status: "ready", error: null });
  });
});
