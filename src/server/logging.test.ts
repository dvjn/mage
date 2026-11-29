import { describe, expect, it } from "vite-plus/test";

import type { Tasks } from "@/server/tasks/tasks.ts";
import type { Schedules } from "@/server/schedules/schedules.ts";
import type { Webhooks } from "@/server/webhooks/webhooks.ts";
import type { ToolPolicies } from "@/server/tools/policies.ts";
import type { ToolDecisions } from "@/server/tools/registry.ts";
import type { Guests } from "@/server/tenancy/guests/service.ts";
import type { Instructions } from "@/server/instructions/service.ts";
import { createLogger } from "@/server/platform/kernel/logger.ts";
import type { Environments } from "@/server/environments/service.ts";
import type { McpServers } from "@/server/mcp/service.ts";
import type { Connections } from "@/server/models/connections.ts";
import type { Models } from "@/server/models/service.ts";
import type { Groups } from "@/server/tenancy/orgs/groups.ts";
import type { Identity } from "@/server/platform/identity.ts";
import type { Orgs } from "@/server/tenancy/orgs/service.ts";
import type { Memory } from "@/server/memory/memory.ts";
import type { Skills } from "@/server/skills/service.ts";
import type { Artifacts } from "@/server/artifacts/service.ts";
import type { Spaces } from "@/server/tenancy/spaces/service.ts";
import type { Threads } from "@/server/threads/threads.ts";

import { createApp } from "./app.ts";

// Never called by these tests.
const unusedConnections = {} as Connections;
const unusedModels = {} as Models;
const unusedSpaces = {} as Spaces;
const unusedThreads = {} as Threads;
const unusedGuests = {} as Guests;

const handleAuth = () => Promise.resolve(new Response(null, { status: 404 }));
const identity: Identity = {
  resolve: () => Promise.resolve(null),
  profile: () => Promise.reject(new Error("signed out")),
};

describe("request logging", () => {
  it("logs each request with its request id", async () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });
    const app = createApp({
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
      pingDatabase: () => Promise.resolve(true),
    });

    const res = await app.request("/api/health");

    const reqId = res.headers.get("X-Request-Id");
    expect(reqId).toBeTruthy();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({
        msg: "request",
        reqId,
        method: "GET",
        path: "/api/health",
        status: 200,
      }),
    ]);
  });
});
