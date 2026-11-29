import { describe, expect, it } from "vite-plus/test";

import type { Tasks } from "@/server/runtime/tasks/tasks.ts";
import type { Schedules } from "@/server/admission/schedules/index.ts";
import type { Webhooks } from "@/server/admission/webhooks/index.ts";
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
import type { Memory } from "@/server/capabilities/memory/memory.ts";
import type { Skills } from "@/server/capabilities/skills/service.ts";
import type { Artifacts } from "@/server/views/artifacts/service.ts";
import type { Spaces } from "@/server/tenancy/spaces/service.ts";
import type { Threads } from "@/server/admission/threads/index.ts";
import type { SignInOptions } from "@/shared/sign-in.ts";

import { type AuthOptions, createAuth, createIdentity, OIDC_PROVIDER } from "./auth.ts";
import type { Groups } from "./groups.ts";
import type { Orgs } from "./service.ts";

// Never called by these tests.
const unusedConnections = {} as Connections;
const unusedModels = {} as Models;
const unusedSpaces = {} as Spaces;
const unusedThreads = {} as Threads;
const unusedGuests = {} as Guests;

const baseUrl = "http://localhost:4783";

const oidc = { issuer: "https://id.example.com", clientId: "mage", clientSecret: "s3cret" };

function setup(options: Pick<AuthOptions, "oidc"> = {}, db = openStoreDatabase()) {
  const logger = createLogger({ write() {} });
  const secret = "test-secret-that-is-long-enough-1234567890";
  const auth = createAuth({ db, logger, secret, baseUrl, trustedOrigins: [], ...options });
  const signInOptions: SignInOptions = { oidc: options.oidc ? { name: "SSO" } : null };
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
    signInOptions,
    tasks: {} as Tasks,
    schedules: {} as Schedules,
    webhooks: {} as Webhooks,
    pingDatabase: () => Promise.resolve(true),
  });

  function post(path: string, body: object) {
    return app.request(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify(body),
    });
  }
  return {
    app,
    auth,
    signUp: (email: string) =>
      post("/sign-up/email", { name: "Ada Lovelace", email, password: "correct horse battery" }),
    signIn: (email: string, password = "correct horse battery") =>
      post("/sign-in/email", { email, password }),
  };
}

describe("/api/auth", () => {
  it("is mounted and issues a mage session cookie", async () => {
    const { signUp } = setup();

    const res = await signUp("ada@example.com");

    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join()).toMatch(/^mage\.session_token=/);
  });
});

describe("with an identity provider", () => {
  it("refuses password sign-in, to accounts made before it too, and password sign-up", async () => {
    const db = openStoreDatabase();
    expect((await setup({}, db).signUp("ada@example.com")).status).toBe(200);
    const { signIn, signUp } = setup({ oidc }, db);
    expect((await signIn("ada@example.com")).status).toBe(400);
    expect((await signUp("grace@example.com")).status).toBe(400);
  });

  it("trusts the provider's email to join the account that has it", () => {
    const { auth } = setup({ oidc });
    expect(auth.options.account?.accountLinking).toMatchObject({
      trustedProviders: [OIDC_PROVIDER],
      requireLocalEmailVerified: false,
    });
  });
});

describe("GET /api/sign-in-options", () => {
  it("names the identity provider, signed out", async () => {
    const { app } = setup({ oidc });
    const res = await app.request("/api/sign-in-options");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ oidc: { name: "SSO" } });
  });
});
