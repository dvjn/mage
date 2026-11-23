import { describe, expect, it } from "vite-plus/test";

import { createCipher } from "@/server/kernel/cipher.ts";
import * as schema from "@/server/schema.ts";
import { fakeHosts, HOST_KEY, host, keypairs } from "@/server/testing/hosts.ts";
import { TEST_SSH_PRIVATE_KEY, TEST_SSH_PUBLIC_KEY, testHost } from "@/server/testing/ssh.ts";
import { setup } from "@/server/testing/workspace.ts";
import type { EnvironmentHost, EnvironmentHostList } from "@/shared/environments.ts";

async function withHosts() {
  const fake = fakeHosts();
  const workspace = setup({}, { hosts: { adapter: fake.adapter, keypairs } });
  const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
  async function add(body: object, who: { cookie: string } = ada, path = "/org/environment-hosts") {
    const res = await workspace.api("POST", path, who.cookie, body);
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
  return { ...workspace, fake, ada, add, check, list };
}

describe("an org's hosts", () => {
  it("are added by its owners with a key Mage made, whose private half stays sealed", async () => {
    const { add, list, ada, signUp, join, yourSpace, api, db } = await withHosts();
    const { status, body } = await add(host("build"));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      name: "build",
      spaceId: null,
      port: 22,
      login: "admin",
      status: "pending",
      publicKey: expect.stringMatching(/^ssh-ed25519 public-/),
    });
    expect(JSON.stringify(body)).not.toContain("private-key");
    expect(await list("/org/environment-hosts")).toEqual({ org: [], own: [body], canManage: true });

    const [row] = await db.select().from(schema.environmentHost);
    const cipher = createCipher({ version: 1, key: Buffer.alloc(32, 7) });
    const sealed = { keyVersion: row!.keyVersion, data: row!.sealedKey };
    expect(row!.sealedKey.toString("latin1")).not.toContain("private-key");
    expect(cipher.open(sealed, `environment_host:${body.id}`).toString()).toMatch(/^private-key-/);
    expect(() => cipher.open(sealed, "environment_host:other")).toThrow();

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
      body: { error: "A host named Build is already here" },
    });
    const lab = await createSpace(ada.cookie, "Lab");
    expect((await add(host("BUILD"), ada, `/spaces/${lab.id}/environment-hosts`)).status).toBe(409);
    expect((await add({ ...host("x"), login: "Root!" })).status).toBe(400);
  });

  it("are checked: ready with the host key pinned once, failed with why", async () => {
    const { add, check, fake, db } = await withHosts();
    const good = (await add(host("build"))).body;
    expect((await check(good.id)).body).toMatchObject({ status: "ready", error: null });
    const pinned = async () => (await db.select().from(schema.environmentHost))[0]!.hostKey;
    expect(await pinned()).toBe(HOST_KEY);

    fake.state.hostKey = "ssh-ed25519 AAAAother";
    expect((await check(good.id)).body).toMatchObject({
      status: "failed",
      error: "The host key changed",
    });
    expect(await pinned()).toBe(HOST_KEY);

    const plain = (await add(host("plain", "plain"))).body;
    expect((await check(plain.id)).body).toMatchObject({
      status: "failed",
      error: "The user has no passwordless sudo",
    });
    const closed = (await add(host("closed", "admin", 1))).body;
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

describe("installing a host's key with a password", () => {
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
    const { add, check, install, fake, db } = await withKeyless();
    const added = (await add(host("build"))).body;
    expect(added.canInstallKey).toBe(true);
    const failed = (await check(added.id)).body;
    expect(failed).toMatchObject({ status: "failed", canInstallKey: true });

    const { status, text, body } = await install(added.id, { password: "right-password" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "ready", error: null, canInstallKey: false });
    expect(fake.state.installs).toEqual([{ login: "admin", publicKey: added.publicKey }]);
    expect((await row(db)).hostKey).toBe(HOST_KEY);
    expect(text).not.toContain("right-password");
    expect(JSON.stringify(await row(db))).not.toContain("right-password");
    // Once it works, there is nothing to install.
    expect((await install(id, { password: "right-password" })).status).toBe(409);
  });

  it("a refused password leaves the host as it was", async () => {
    const { add, check, install, db } = await withKeyless();
    const added = (await add(host("build"))).body;
    await check(added.id);
    const before = await row(db);
    const { status, text } = await install(added.id, { password: "wrong-password" });
    expect(status).toBe(502);
    expect(JSON.parse(text)).toEqual({ error: "The host refused the password" });
    expect(text).not.toContain("wrong-password");
    expect(await row(db)).toEqual(before);
  });

  it("a key installed for a user without sudo fails the check that follows", async () => {
    const { add, install } = await withKeyless();
    const plain = (await add(host("plain", "plain"))).body;
    expect((await install(plain.id, { password: "right-password" })).body).toMatchObject({
      status: "failed",
      error: "The user has no passwordless sudo",
      canInstallKey: true,
    });
  });

  it("is for those who manage the host, with a password", async () => {
    const { add, install, ada, signUp, join, yourSpace, createSpace } = await withKeyless();
    const org = (await add(host("build"))).body;
    const space = await yourSpace(ada.cookie);
    const grace = await join(
      await signUp("Grace Hopper", "grace@example.com"),
      space.id,
      "messager",
    );
    expect((await install(org.id, { password: "right-password" }, grace)).status).toBe(403);

    const lab = await createSpace(ada.cookie, "Lab");
    const own = (await add(host("lab"), ada, `/spaces/${lab.id}/environment-hosts`)).body;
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
    expect(body.spaceId).toBe(lab.id);
    expect((await check(body.id, grace)).body.status).toBe("ready");
    expect((await check(org.id, grace)).status).toBe(403);

    expect(await list(path, grace)).toEqual({
      org: [org],
      own: [{ ...body, status: "ready", checkedAt: expect.any(String), canInstallKey: false }],
      canManage: true,
    });
    expect((await list(path, alan)).canManage).toBe(false);
  });
});

describe.skipIf(!process.env.TEST_SSH_URL)("a host on a real sshd", () => {
  it("is checked ready with the key Mage made for it", async () => {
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
    const added = await workspace.api("POST", "/org/environment-hosts", ada.cookie, {
      name: "sshd",
      address: target.address,
      port: target.port,
      login: target.login,
    });
    const { id } = (await added.json()) as EnvironmentHost;
    const checked = await workspace.api("POST", `/environment-hosts/${id}/check`, ada.cookie);
    expect(await checked.json()).toMatchObject({ status: "ready", error: null });
  });
});
