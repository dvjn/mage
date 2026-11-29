import { describe, expect, it } from "vite-plus/test";

import type { Tasks } from "@/server/runtime/tasks/tasks.ts";
import type { Schedules } from "@/server/admission/schedules/index.ts";
import type { Webhooks } from "@/server/admission/webhooks/index.ts";
import type { ToolPolicies } from "@/server/policy/rules/index.ts";
import type { ToolDecisions } from "@/server/capabilities/tools/registry.ts";
import type { Guests } from "@/server/tenancy/guests/service.ts";
import type { Instructions } from "@/server/capabilities/instructions/service.ts";
import { createLogger } from "@/server/platform/kernel/logger.ts";
import { createTraceRelay } from "@/server/platform/kernel/trace-relay.ts";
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

import { type AppOptions, createApp } from "./app.ts";

const signedIn: Identity = {
  resolve: () => Promise.resolve({ userId: "u1", email: "ada@example.com", principal: null }),
  profile: () => Promise.reject(new Error("unused")),
};
const signedOut: Identity = {
  resolve: () => Promise.resolve(null),
  profile: () => Promise.reject(new Error("signed out")),
};

function app(identity: Identity, traceRelay?: AppOptions["traceRelay"]) {
  return createApp({
    handleAuth: () => Promise.resolve(new Response(null, { status: 404 })),
    identity,
    connections: {} as Connections,
    models: {} as Models,
    spaces: {} as Spaces,
    threads: {} as Threads,
    guests: {} as Guests,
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
    logger: createLogger({ write() {} }),
    signInOptions: { oidc: null },
    tasks: {} as Tasks,
    schedules: {} as Schedules,
    webhooks: {} as Webhooks,
    pingDatabase: () => Promise.resolve(true),
    ...(traceRelay && { traceRelay }),
  });
}

// A collector that records what reached it.
function collector() {
  const received: { url: string; type: string | null; body: string; auth: string | null }[] = [];
  const notice = createTraceRelay({
    url: "http://collector:4318/v1/traces",
    headers: { authorization: "Bearer collector-token" },
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      received.push({
        url: url as string,
        type: headers.get("content-type"),
        auth: headers.get("authorization"),
        body: new TextDecoder().decode(init?.body as ArrayBuffer),
      });
      return Response.json({ partialSuccess: {} });
    },
  });
  return { notice, received };
}

function spans(type = "application/json") {
  return {
    method: "POST",
    headers: { "content-type": type },
    body: JSON.stringify({ resourceSpans: [] }),
  };
}

describe("POST /api/web/traces", () => {
  it("passes a signed-in person's spans on to the collector", async () => {
    const { notice, received } = collector();
    const res = await app(signedIn, notice).request("/api/web/traces", spans());
    expect(res.status).toBe(200);
    expect(received).toEqual([
      {
        url: "http://collector:4318/v1/traces",
        type: "application/json",
        auth: "Bearer collector-token",
        body: '{"resourceSpans":[]}',
      },
    ]);
  });

  it("refuses someone signed out", async () => {
    const { notice, received } = collector();
    const res = await app(signedOut, notice).request("/api/web/traces", spans());
    expect(res.status).toBe(401);
    expect(received).toEqual([]);
  });

  it("refuses what is not OTLP", async () => {
    const { notice, received } = collector();
    const res = await app(signedIn, notice).request("/api/web/traces", spans("text/plain"));
    expect(res.status).toBe(415);
    expect(received).toEqual([]);
  });

  it("is not found while tracing is off", async () => {
    const res = await app(signedIn).request("/api/web/traces", spans());
    expect(res.status).toBe(404);
  });
});
