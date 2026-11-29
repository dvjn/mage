import { eq } from "drizzle-orm";
import type { Tasks } from "@/server/runtime/tasks/tasks.ts";
import type { Schedules } from "@/server/admission/schedules/index.ts";
import type { Webhooks } from "@/server/admission/webhooks/index.ts";
import { describe, expect, it } from "vite-plus/test";

import type { ToolPolicies } from "@/server/policy/rules/index.ts";
import type { ToolDecisions } from "@/server/capabilities/tools/registry.ts";
import { createApp } from "@/server/app/app.ts";
import { openStoreDatabase } from "@/server/app/testing/database.ts";
import type { Guests } from "@/server/tenancy/guests/service.ts";
import type { Instructions } from "@/server/capabilities/instructions/service.ts";
import { createLogger } from "@/server/platform/kernel/logger.ts";
import type { Environments } from "@/server/capabilities/environments/service.ts";
import type { McpServers } from "@/server/capabilities/mcp/service.ts";
import type { Connections } from "@/server/capabilities/models/connections.ts";
import type { Models } from "@/server/capabilities/models/service.ts";
import * as schema from "@/server/app/schema.ts";
import type { Memory } from "@/server/capabilities/memory/memory.ts";
import type { Skills } from "@/server/capabilities/skills/service.ts";
import type { Artifacts } from "@/server/views/artifacts/service.ts";
import type { Spaces } from "@/server/tenancy/spaces/service.ts";
import type { Threads } from "@/server/admission/threads/index.ts";

import { createAuth, createIdentity } from "./auth.ts";
import type { Groups } from "./groups.ts";
import type { Orgs } from "./service.ts";

// Never called by these tests.
const unusedConnections = {} as Connections;
const unusedModels = {} as Models;
const unusedSpaces = {} as Spaces;
const unusedThreads = {} as Threads;
const unusedGuests = {} as Guests;

const baseUrl = "http://localhost:4783";

function setup() {
  const db = openStoreDatabase();
  const logger = createLogger({ write() {} });
  const secret = "test-secret-that-is-long-enough-1234567890";
  const auth = createAuth({ db, logger, secret, baseUrl, trustedOrigins: [] });
  const app = createApp({
    handleAuth: auth.handler,
    identity: createIdentity(auth, db),
    connections: unusedConnections,
    models: unusedModels,
    spaces: unusedSpaces,
    threads: unusedThreads,
    guests: unusedGuests,
    orgs: {} as Orgs,
    groups: {} as Groups,
    tools: {} as ToolDecisions,
    toolPolicies: {} as ToolPolicies,
    mcp: {} as McpServers,
    environments: {} as Environments,
    instructions: {} as Instructions,
    skills: {} as Skills,
    memory: {} as Memory,
    artifacts: {} as Artifacts,
    logger,
    signInOptions: { oidc: null },
    tasks: {} as Tasks,
    schedules: {} as Schedules,
    webhooks: {} as Webhooks,
    pingDatabase: () => Promise.resolve(true),
  });

  function post(path: string, body: object, cookie = "") {
    return app.request(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: cookie },
      body: JSON.stringify(body),
    });
  }

  async function signUp(name: string, email: string) {
    const res = await post("/sign-up/email", { name, email, password: "correct horse battery" });
    expect(res.status).toBe(200);
    const { user } = (await res.json()) as { user: { id: string } };
    const cookie = res.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    return { userId: user.id, cookie };
  }

  return { db, auth, app, post, signUp };
}

describe("personal organization", () => {
  it("is created at sign-up with the user as owner and is the session's active org", async () => {
    const { db, signUp } = setup();
    const { userId } = await signUp("Ada Lovelace", "ada@example.com");

    const orgs = await db.select().from(schema.organization);
    expect(orgs).toEqual([expect.objectContaining({ name: "Ada Lovelace", kind: "personal" })]);
    expect(await db.select().from(schema.member)).toEqual([
      expect.objectContaining({ organizationId: orgs[0]?.id, userId, role: "owner" }),
    ]);
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual(
      [expect.objectContaining({ activeOrganizationId: orgs[0]?.id })],
    );
  });

  it("is the active org of later sign-ins", async () => {
    const { db, post, signUp } = setup();
    const { userId } = await signUp("Ada Lovelace", "ada@example.com");

    const res = await post("/sign-in/email", {
      email: "ada@example.com",
      password: "correct horse battery",
    });

    expect(res.status).toBe(200);
    const [org] = await db.select().from(schema.organization);
    const sessions = db.select().from(schema.session).where(eq(schema.session.userId, userId));
    expect((await sessions).map((session) => session.activeOrganizationId)).toEqual([
      org?.id,
      org?.id,
    ]);
  });

  it("has no invitations through the auth library's routes", async () => {
    const { post, signUp } = setup();
    const { cookie } = await signUp("Ada Lovelace", "ada@example.com");

    const res = await post(
      "/organization/invite-member",
      { email: "grace@example.com", role: "member" },
      cookie,
    );

    expect(res.status).toBe(404);
  });

  it("rejects adding a member", async () => {
    const { db, auth, signUp } = setup();
    await signUp("Ada Lovelace", "ada@example.com");
    const grace = await signUp("Grace Hopper", "grace@example.com");
    const ada = (
      await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.name, "Ada Lovelace"))
        .limit(1)
    )[0];

    await expect(
      auth.api.addMember({
        body: { userId: grace.userId, role: "member", organizationId: ada?.id ?? "" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("has no creating orgs through the auth library's routes", async () => {
    const { db, post, signUp } = setup();
    const { cookie } = await signUp("Ada Lovelace", "ada@example.com");

    const res = await post("/organization/create", { name: "Acme", slug: "acme" }, cookie);

    expect(res.status).toBe(404);
    expect(await db.select().from(schema.organization)).toHaveLength(1);
  });
});

describe("GET /api/v1/me", () => {
  it("is unauthorized when signed out", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/me");
    expect(res.status).toBe(401);
  });

  it("returns the user, their personal org and their role", async () => {
    const { app, db, signUp } = setup();
    const { userId, cookie } = await signUp("Ada Lovelace", "ada@example.com");
    const [org] = await db.select().from(schema.organization);

    const res = await app.request("/api/v1/me", { headers: { Cookie: cookie } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: { id: userId, name: "Ada Lovelace", email: "ada@example.com" },
      org: { id: org?.id, name: "Ada Lovelace", kind: "personal", ownerName: "Ada Lovelace" },
      role: "owner",
    });
  });
});
