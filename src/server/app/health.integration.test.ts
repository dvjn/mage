import { describe, expect, it } from "vite-plus/test";

import type { Tasks } from "@/server/runtime/tasks/tasks.ts";
import type { Schedules } from "@/server/admission/schedules/index.ts";
import type { Webhooks } from "@/server/admission/webhooks/index.ts";
import type { ToolPolicies } from "@/server/policy/rules/index.ts";
import type { ToolDecisions } from "@/server/capabilities/tools/registry.ts";
import { pingDatabase } from "@/server/platform/db/db.ts";
import { openStoreDatabase } from "@/server/app/testing/database.ts";
import type { Guests } from "@/server/tenancy/guests/service.ts";
import type { Instructions } from "@/server/capabilities/instructions/service.ts";
import { createLogger } from "@/server/platform/kernel/logger.ts";
import type { Environments } from "@/server/capabilities/environments/service.ts";
import type { McpServers } from "@/server/capabilities/mcp/service.ts";
import type { Connections } from "@/server/capabilities/models/connections.ts";
import type { Models } from "@/server/capabilities/models/service.ts";
import type { Groups } from "@/server/tenancy/orgs/groups.ts";
import type { Identity } from "@/server/platform/identity.ts";
import type { Orgs } from "@/server/tenancy/orgs/service.ts";
import type { Memory } from "@/server/capabilities/memory/memory.ts";
import type { Skills } from "@/server/capabilities/skills/service.ts";
import type { Artifacts } from "@/server/views/artifacts/service.ts";
import type { Spaces } from "@/server/tenancy/spaces/service.ts";
import type { Threads } from "@/server/admission/threads/index.ts";

import { createApp } from "./app.ts";

// Never called by these tests.
const unusedConnections = {} as Connections;
const unusedModels = {} as Models;
const unusedSpaces = {} as Spaces;
const unusedThreads = {} as Threads;
const unusedGuests = {} as Guests;

const handleAuth = () => Promise.resolve(new Response(null, { status: 404 }));
const logger = createLogger({ write() {} });
const identity: Identity = {
  resolve: () => Promise.resolve(null),
  profile: () => Promise.reject(new Error("signed out")),
};

describe("GET /api/health", () => {
  it("reports ok when the database answers", async () => {
    const db = openStoreDatabase();
    const res = await createApp({
      handleAuth,
      identity,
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
      pingDatabase: () => pingDatabase(db),
    }).request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, database: true });
  });

  it("reports unavailable when the database does not answer", async () => {
    const res = await createApp({
      handleAuth,
      identity,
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
      pingDatabase: () => Promise.resolve(false),
    }).request("/api/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, database: false });
  });
});
