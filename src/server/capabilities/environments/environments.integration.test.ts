import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { createCipher } from "@/server/platform/kernel/cipher.ts";
import * as schema from "@/server/app/schema.ts";
import {
  addHost,
  fakeHosts,
  HOST_KEY,
  host,
  keypairs,
  seedHost,
} from "@/server/app/testing/hosts.ts";
import { TEST_SSH_PRIVATE_KEY, TEST_SSH_PUBLIC_KEY, testHost } from "@/server/app/testing/ssh.ts";
import { setup } from "@/server/app/testing/workspace.ts";
import type { EnvironmentHost, EnvironmentHostList, HostDraft } from "@/shared/environments.ts";

import { createEnvironmentStore } from "./store.ts";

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
  async function start(who: { cookie: string } = hosts.ada, at = "/org") {
    const res = await hosts.api("POST", `${at}/environment-host-drafts`, who.cookie);
    return { status: res.status, body: (await res.json()) as HostDraft & { error: string } };
  }
  async function commit(body: object, who: { cookie: string } = hosts.ada, at = "/org") {
    const res = await hosts.api("POST", `${at}/environment-hosts`, who.cookie, body);
    return { status: res.status, body: (await res.json()) as EnvironmentHost & { error: string } };
  }
  return { ...hosts, start, commit };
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
    expect((await api("DELETE", `/environment-hosts/${body.id}`, grace.cookie, {})).status).toBe(
      403,
    );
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
      body: { error: "An environment named Build is already here", field: "name" },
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

    const closed = await seeded(host("closed", "admin", 1));
    expect((await check(closed.id)).body).toMatchObject({
      status: "failed",
      error: "The host is unreachable",
      checkedAt: expect.any(String),
    });
  });

  it("are renamed and redescribed by those who manage them, under the rules of adding one", async () => {
    const { add, api, ada, signUp, join, yourSpace, createSpace } = await withHosts();
    const { body } = await add(host("build"));
    const lab = await createSpace(ada.cookie, "Lab");
    const { body: labHost } = await add(host("lab"), ada, `/spaces/${lab.id}/environment-hosts`);
    const change = async (json: object, who: { cookie: string } = ada) => {
      const res = await api("PATCH", `/environment-hosts/${body.id}`, who.cookie, json);
      return {
        status: res.status,
        body: (await res.json()) as EnvironmentHost & { field: string },
      };
    };

    const description = "Docker and Node.\n\nUse for tests.".padEnd(2000, ".");
    expect(await change({ name: " Builder ", description })).toMatchObject({
      status: 200,
      body: { name: "Builder", description, workspaceFolder: "~/agent-workspaces" },
    });
    // Its own name in another case is no clash; a space's host's is.
    expect((await change({ name: "builder" })).body).toMatchObject({
      name: "builder",
      description,
    });
    expect(await change({ name: "LAB" })).toMatchObject({ status: 409, body: { field: "name" } });
    expect(await change({ name: "no spaces" })).toMatchObject({
      status: 400,
      body: { field: "name" },
    });
    expect(await change({ description: `${description}.` })).toMatchObject({
      status: 400,
      body: { field: "description" },
    });
    expect((await change({ description: "" })).body).toMatchObject({
      name: "builder",
      description: "",
    });
    // Not checked again: only a new workspace folder is.
    expect((await change({})).body.checkedAt).toBe(body.checkedAt);
    // Of two renames to one name at once, one wins.
    const racing = await Promise.all(
      [body.id, labHost.id].map((id) =>
        api("PATCH", `/environment-hosts/${id}`, ada.cookie, { name: "shared" }),
      ),
    );
    expect(racing.map((res) => res.status).toSorted((a, b) => a - b)).toEqual([200, 409]);

    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      (await yourSpace(ada.cookie)).id,
      "messager",
    );
    expect((await change({ name: "mine" }, grace)).status).toBe(403);
  });

  it("are removed", async () => {
    const { add, list, api, ada } = await withHosts();
    const { body } = await add(host("build"));
    expect((await api("DELETE", `/environment-hosts/${body.id}`, ada.cookie, {})).status).toBe(200);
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
    const { api, ada, add } = await withHosts();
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
      expect(await add({ ...host("lab"), workspaceFolder }), workspaceFolder).toMatchObject({
        status: 400,
        body: { field: "workspaceFolder" },
      });
      const changed = await api("PATCH", `/environment-hosts/${added.id}`, ada.cookie, {
        workspaceFolder,
      });
      expect(changed.status, workspaceFolder).toBe(400);
    }
  });

  it("keeps the host from being added, at the folder, when the login user cannot make or write it", async () => {
    const { add, db } = await withHosts();
    expect(await add({ ...host("build"), workspaceFolder: "/root/agents" })).toMatchObject({
      status: 502,
      body: { error: "admin cannot create or write /root/agents", field: "workspaceFolder" },
    });
    expect(await db.select().from(schema.environmentHost)).toEqual([]);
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
  it("is not added when the machine does not answer, refused at where it is", async () => {
    const { add, db } = await withDrafts();
    expect(await add(host("build", "admin", 1))).toMatchObject({
      status: 502,
      body: { error: "No answer from box.internal on port 1", field: "connection" },
    });
    expect(await db.select().from(schema.environmentHost)).toEqual([]);
  });

  it("is added with its key once the machine takes it, at the host key it answered with", async () => {
    const { start, commit, fake, db } = await withDrafts();
    fake.state.keyInstalled = false;
    const draft = (await start()).body;
    expect(draft).toEqual({
      id: expect.any(String),
      publicKey: expect.stringMatching(/^ssh-ed25519 public-/),
      canInstallKey: true,
    });
    expect(await commit({ ...host("build"), draftId: draft.id })).toMatchObject({
      status: 502,
      body: { error: "box.internal refused this key for admin", field: "key" },
    });
    expect(await db.select().from(schema.environmentHost)).toEqual([]);

    fake.state.keyInstalled = true;
    const added = await commit({ ...host("build"), draftId: draft.id });
    expect(added.body).toMatchObject({ status: "ready", publicKey: draft.publicKey });
    expect((await db.select().from(schema.environmentHost))[0]!.hostKey).toBe(HOST_KEY);
    expect(await commit({ ...host("again"), draftId: draft.id })).toMatchObject({
      status: 404,
      body: { field: "key" },
    });
  });

  it("keeps one key for the one adding it, where they add it, until it expires", async () => {
    const { start, commit, ada, signUp, createSpace, db } = await withDrafts();
    const draft = (await start()).body;
    expect((await start()).body).toEqual(draft);
    const lab = await createSpace(ada.cookie, "Lab");
    expect((await start(ada, `/spaces/${lab.id}`)).body.id).not.toBe(draft.id);
    expect(
      (await commit({ ...host("b"), draftId: draft.id }, ada, `/spaces/${lab.id}`)).status,
    ).toBe(404);

    const alan = await signUp("Alan Turing", "alan@example.com");
    expect((await commit({ ...host("b"), draftId: draft.id }, alan)).status).toBe(404);

    await db.update(schema.environmentHostDraft).set({ expiresAt: new Date(0) });
    expect((await commit({ ...host("b"), draftId: draft.id })).status).toBe(404);
    // Taking another clears the expired.
    expect((await start()).body.id).not.toBe(draft.id);
    expect(await db.select().from(schema.environmentHostDraft)).toHaveLength(1);
  });

  it("has its key installed with a password, kept nowhere, then is added with the key", async () => {
    const { start, commit, api, ada, signUp, fake, db } = await withDrafts();
    fake.state.keyInstalled = false;
    const draft = (await start()).body;
    const where = { address: "box.internal", port: 22, login: "admin" };
    const install = async (body: object, who: { cookie: string } = ada, id = draft.id) => {
      const res = await api("POST", `/environment-host-drafts/${id}/install-key`, who.cookie, body);
      return { status: res.status, text: await res.text() };
    };

    const refused = await install({ ...where, password: "wrong-password" });
    expect(refused.status).toBe(502);
    expect(JSON.parse(refused.text)).toEqual({
      error: "The host refused the password",
      field: "password",
    });
    expect(fake.state.installs).toEqual([]);

    const alan = await signUp("Alan Turing", "alan@example.com");
    expect((await install({ ...where, password: "right-password" }, alan)).status).toBe(404);
    expect((await install({ ...where, password: "" })).status).toBe(400);
    expect((await install({ password: "right-password" })).status).toBe(400);

    const installed = await install({ ...where, password: "right-password" });
    expect(installed.status).toBe(200);
    expect(installed.text).not.toContain("right-password");
    expect(fake.state.installs).toEqual([{ login: "admin", publicKey: draft.publicKey }]);
    const added = await commit({ ...host("build"), draftId: draft.id });
    expect(added.body).toMatchObject({ status: "ready", publicKey: draft.publicKey });
    const [row] = await db.select().from(schema.environmentHost);
    expect(JSON.stringify(row)).not.toContain("right-password");
  });

  it("is added there only at the host key presented when its key was installed", async () => {
    const { start, commit, api, ada, fake, db } = await withDrafts();
    fake.state.keyInstalled = false;
    const draft = (await start()).body;
    const where = { address: "box.internal", port: 22, login: "admin", password: "right-password" };
    const path = `/environment-host-drafts/${draft.id}/install-key`;
    expect((await api("POST", path, ada.cookie, where)).status).toBe(200);

    fake.state.hostKey = "ssh-ed25519 AAAAother";
    expect(await commit({ ...host("build"), draftId: draft.id })).toMatchObject({
      status: 502,
      body: { error: "The host key changed", field: "connection" },
    });
    expect(await db.select().from(schema.environmentHost)).toEqual([]);

    // Elsewhere, the host key is taken on first contact as before.
    const added = await commit({ ...host("build", "admin", 2222), draftId: draft.id });
    expect(added.body).toMatchObject({ status: "ready" });
    const [row] = await db.select().from(schema.environmentHost);
    expect(row!.hostKey).toBe("ssh-ed25519 AAAAother");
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

describe("accepting a host's new host key", () => {
  async function withRekeyed() {
    const hosts = await withHosts();
    const { body: added } = await hosts.add(host("build"));
    hosts.fake.state.hostKey = "ssh-ed25519 AAAAnew";
    const failed = (await hosts.check(added.id)).body;
    async function accept(fingerprint: string, who: { cookie: string } = hosts.ada) {
      const res = await hosts.api(
        "POST",
        `/environment-hosts/${added.id}/accept-host-key`,
        who.cookie,
        { fingerprint },
      );
      return {
        status: res.status,
        body: (await res.json()) as EnvironmentHost & { error: string },
      };
    }
    return { ...hosts, failed, accept };
  }

  it("is offered for a changed host key, and pins the one compared, then checks", async () => {
    const { failed, accept, db } = await withRekeyed();
    expect(failed).toMatchObject({
      status: "failed",
      canAcceptHostKey: true,
      hostKeyChange: {
        old: { type: "ED25519", fingerprint: expect.stringMatching(/^SHA256:[^=]+$/) },
        new: { type: "ED25519", fingerprint: expect.stringMatching(/^SHA256:/) },
      },
    });
    const { status, body } = await accept(failed.hostKeyChange!.new.fingerprint);
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "ready", canAcceptHostKey: false, hostKeyChange: null });
    const [row] = await db.select().from(schema.environmentHost);
    expect(row).toMatchObject({ hostKey: "ssh-ed25519 AAAAnew", presentedHostKey: null });
    expect((await accept(failed.hostKeyChange!.new.fingerprint)).status).toBe(409);
  });

  it("is not undone by a use that met the old pin and failed after it", async () => {
    const { failed, accept, db } = await withRekeyed();
    await accept(failed.hostKeyChange!.new.fingerprint);
    const store = createEnvironmentStore(
      db,
      createCipher({ version: 1, key: Buffer.alloc(32, 7) }),
    );
    await store.checked(
      failed.id,
      { status: "failed", error: "The host key changed", presentedKey: "ssh-ed25519 AAAAnew" },
      new Date(),
    );
    const [row] = await db.select().from(schema.environmentHost);
    expect(row).toMatchObject({ status: "ready", presentedHostKey: null });
  });

  it("refuses a fingerprint other than the one presented now", async () => {
    const { failed, accept, check, fake } = await withRekeyed();
    fake.state.hostKey = "ssh-ed25519 AAAAagain";
    expect((await check(failed.id)).body.hostKeyChange!.new).not.toEqual(failed.hostKeyChange!.new);
    expect(await accept(failed.hostKeyChange!.new.fingerprint)).toEqual({
      status: 409,
      body: { error: "The host key changed again. Compare the new one." },
    });
  });

  it("is not offered for other failures, and is for those who manage the host", async () => {
    const { failed, accept, check, fake, ada, signUp, join, yourSpace } = await withRekeyed();
    const space = await yourSpace(ada.cookie);
    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      space.id,
      "messager",
    );
    expect((await accept(failed.hostKeyChange!.new.fingerprint, grace)).status).toBe(403);

    fake.state.hostKey = HOST_KEY;
    fake.state.keyInstalled = false;
    expect((await check(failed.id)).body).toMatchObject({
      status: "failed",
      canAcceptHostKey: false,
      hostKeyChange: null,
    });
    expect((await accept(failed.hostKeyChange!.new.fingerprint)).status).toBe(409);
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

  it("accepts the host key it presents in place of a stale one, and is ready again", async () => {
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
    const added = (await (
      await addHost(workspace.api, ada.cookie, {
        name: "sshd",
        description: "",
        address: target.address,
        port: target.port,
        login: target.login,
      })
    ).json()) as EnvironmentHost;
    const [row] = await workspace.db.select().from(schema.environmentHost);
    // The machine as it was before it was rebuilt.
    await workspace.db
      .update(schema.environmentHost)
      .set({ hostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStale" })
      .where(eq(schema.environmentHost.id, added.id));
    const checked = await workspace.api("POST", `/environment-hosts/${added.id}/check`, ada.cookie);
    const failed = (await checked.json()) as EnvironmentHost;
    expect(failed).toMatchObject({ status: "failed", canAcceptHostKey: true });

    const accepted = await workspace.api(
      "POST",
      `/environment-hosts/${added.id}/accept-host-key`,
      ada.cookie,
      { fingerprint: failed.hostKeyChange!.new.fingerprint },
    );
    expect(await accepted.json()).toMatchObject({ status: "ready", error: null });
    const [after] = await workspace.db.select().from(schema.environmentHost);
    expect(after!.hostKey).toBe(row!.hostKey);
  });
});
